import { coordinator } from './coordinator.js';
import { isClassroomUrl, isListUrl, isCourseHomeUrl, isLearningLauncherUrl, isTrackedClassroom, postLessonKind, pendingLearningTabs, describeLearningTabs } from './matcher.js';
import { mustWait, observeHandoff, waitMessage } from './handoff.js';
import { labels, released, queueRetry, holdTask, reconcileHolds } from './holds.js';
import { inspectCourseHome, inspectPortalScreen, readHomeFlow } from './courseHome.js';
import { inspectListDocument } from './listPage.js';
import { detectTabEffect } from './popupEffect.js';
import { readPopupPolicy, syncPopupPolicy } from './sitePolicy.js';
import { eligibleCourses, koreaDate, courseTitleMatches } from './coursePolicy.js';
import { createQuotaWatcher, isSessionSurvey } from './quotaWatch.js';

const ALARM_NAME = 'gg-classroom-monitor';
const HEALTH_ALARM='gg-monitor-health';
const COMPLETION_ALARM = 'gg-classroom-completion-check';
const LEGACY_ALARM_NAME = 'gg-check-every-ten-minutes';
const LAUNCH_GRACE_MS = 30 * 1000;
const CLASSROOM_GAP_GRACE_MS = 20 * 1000;
const INTERVALS = [0.5, 3, 5, 10];
const validInterval = value => INTERVALS.includes(Number(value)) ? Number(value) : 10;
const intervalLabel = value => value === 0.5 ? '30초' : `${value}분`;
const RESUME_POLICY_VERSION = 1;
const INITIAL_SETTINGS = { enabled: false, intervalMinutes: 10, resumeIncomplete: true, resumePolicyVersion: RESUME_POLICY_VERSION, autoContinue: true };
const INITIAL_STATE = {
  stage: 'OFF',
  detail: '자동 감시가 꺼져 있습니다. 감시 주기를 선택해 주세요.',
  checkedAt: null,
  lastAutomaticCheckedAt: null,
  lastManualCheckedAt: null,
  lastClassroomSeenAt: null,
  classroomTabIds: [],
  pendingPlayerTabIds: [],
  activeCourse: null,
  lastCourses: [],
  lastActionAt: null,
  lastListReloadAt: null,
  lastClickDiagnostic: null,
  lastScanResult: null,
  dailyExclusions: [],
  lastQuotaNoticeAt: null,
  completedCourses: [],
  deferredCourses: [],
  surveyPending: [],
  lastSurveyNotice: null,
  lastNoticeError: null,
  retryQueue: [],
  requiredTasks: [],
  lastRecoveredPause: null,
  paused: false
};

// Guard multiple messages/alarms within one worker instance.
let busy = false;
let scanningState = null;
const now = () => Date.now();
const redact = (err) => String(err?.message || err || '알 수 없는 오류').replace(/https?:\/\/\S+/g, '[URL 생략]').slice(0, 180);
const quotaClosing = new Set();
const control=coordinator(chrome);
let sessionEpoch=0;
let stopEpoch=0;
async function followUp() {
  const {settings}=await getData();
  if (settings.enabled && !await chrome.alarms.get(COMPLETION_ALARM))
    await chrome.alarms.create(COMPLETION_ALARM,{delayInMinutes:0.5});
}
async function watchSurvey(tab) {
  if (!isSessionSurvey(tab.pendingUrl||tab.url) || !Number.isInteger(tab.openerTabId)) return;
  try {
    const parent=await chrome.tabs.get(tab.openerTabId);
    if (isCourseHomeUrl(parent.url) || isLearningLauncherUrl(parent.url))
      await quotaWatcher.watch(tab,{kind:'survey_form',parent:parent.id});
  } catch { /* Opener may already have closed. */ }
}
async function sessionNotice({tabId,binding,accept}) {
  const {settings,state}=await getData();
  if (!settings.enabled) return;
  const tab=await chrome.tabs.get(tabId);
  if (tab.openerTabId!==binding.parent || !isSessionSurvey(tab.pendingUrl||tab.url)) return;
  sessionEpoch++;
  const current=scanningState||state;
  current.lastSessionNoticeAt=now();
  await chrome.storage.local.set({verifySession:true});
  await setStatus(current,'LOGIN_REQUIRED','설문창에 중복 로그인 안내가 표시되어 학습목록에서 로그인 상태를 다시 확인합니다.');
  try { await accept(); } finally { await followUp(); }
}
const quotaWatcher = createQuotaWatcher({ allowNext:control.allowNext, afterNext:control.afterNext, onSession:sessionNotice, onLimit: handleDailyLimit, onSurvey: handleSurveyNotice, onError: quotaError });
const SURVEY_HOME = {kind:'course_home'};

async function quotaError(error) {
  const state = scanningState || (await getData()).state;
  state.lastNoticeError = {at:now(),detail:redact(error)};
  await saveState(state);
}

async function syncQuotaWatch(settings) {
  const watch = settings.enabled && (settings.resumeIncomplete || settings.autoContinue);
  await quotaWatcher.configure(watch);
  if (!watch) return;
  const state = scanningState || (await getData()).state;
  await watchOpenCourses(settings, state, await chrome.tabs.query({}));
}

function matchOpenCourse(player, tabs, courses) {
  const home = tabs.find(tab => tab.id === player.openerTabId && isCourseHomeUrl(tab.url));
  const title = player.title?.trim() || home?.title;
  const matches = courses.filter(course => courseTitleMatches(title, course.name));
  if (matches.length !== 1) return null;
  const [match] = matches;
  const conflictingHome = courses.some(course => course.name !== match.name && courseTitleMatches(home?.title, course.name));
  return conflictingHome ? null : match;
}

async function watchOpenCourses(settings, state, tabs) {
  if (!settings.enabled || !(settings.resumeIncomplete || settings.autoContinue)) return;
  const players = tabs.filter(tab => isClassroomUrl(tab.pendingUrl || tab.url) && !quotaClosing.has(tab.id));
  if (players.length === 1) {
    const player = players[0];
    const course = matchOpenCourse(player, tabs, state.lastCourses);
    const active = state.activeCourse;
    if (course && (active?.name !== course.name || (active.source === 'manual' && active.classroomTabId !== player.id))) {
      state.activeCourse = {
        name: course.name, startProgress: course.progress, clickedAt: now(),
        seenClassroom: true, absenceSince: null, source: 'manual', classroomTabId: player.id
      };
      await saveState(state);
    }
  }
  const active = state.activeCourse;
  for (const tab of tabs) {
    const url = tab.pendingUrl || tab.url;
    if (postLessonKind(url)==='survey_form') { await watchSurvey(tab); continue; }
    if (isCourseHomeUrl(url)) {
      if (settings.autoContinue) await quotaWatcher.watch(tab, SURVEY_HOME);
      continue;
    }
    if (!isClassroomUrl(url)) continue;
    if (!active || (active.source === 'manual' && active.classroomTabId !== tab.id)) {
      if (url.startsWith('https://study.hunet.co.kr/')) await quotaWatcher.watch(tab,{kind:'timer_only'});
      continue;
    }
    await quotaWatcher.watch(tab, active);
  }
}

async function handleSurveyNotice({tabId,accept}) {
  const { settings } = await getData();
  if (!settings.enabled || !settings.autoContinue) return;
  const tab = await chrome.tabs.get(tabId);
  if (!isCourseHomeUrl(tab.url)) return;
  let accepted = false;
  try {
    await accept();
    accepted = true;
  } finally {
    const latest = await getData();
    const state = scanningState || latest.state;
    const names = new Set([
      state.activeCourse?.name,
      ...state.lastCourses.map(course => course.name),
      ...state.completedCourses.map(course => course.name),
      ...state.surveyPending
    ].filter(name => name && courseTitleMatches(tab.title, name)));
    const name = names.size === 1 ? [...names][0] : null;
    state.lastSurveyNotice = {at:now(),name,accepted};
    if (accepted && name) state.surveyPending = [...new Set([...state.surveyPending, name])].slice(-100);
    // An alert is not evidence of 100% completion. The scan reads actual progress.
    await saveState(state);
  }
}

async function homeProgress(active, tabs) {
  const homes = tabs.filter(t => isCourseHomeUrl(t.url) && courseTitleMatches(t.title, active.name));
  if (homes.length !== 1) return null;
  try {
    const result = await Promise.race([
      chrome.scripting.executeScript({target:{tabId:homes[0].id,allFrames:false},world:'ISOLATED',func:inspectCourseHome,args:[active.name]}),
      sleep(1500).then(() => null)
    ]);
    const value = result?.[0]?.result;
    return value?.ok ? value.progress : null;
  } catch { return null; }
}

function completeTracking(state, source) {
  state.completedCourses = [...(state.completedCourses || []).filter(x => x.name !== state.activeCourse.name),
    {name:state.activeCourse.name,at:now(),source}].slice(-200);
  state.activeCourse = null;
  state.paused = false;
  state.pauseReason = null;
}

async function handleDailyLimit({ tabId, binding, accept }) {
  const data = await getData();
  const state = scanningState || data.state;
  const active = state.activeCourse;
  if (!data.settings.enabled || !data.settings.resumeIncomplete ||
      !active || active.name !== binding.name || active.clickedAt !== binding.clickedAt) return;
  const tab = await chrome.tabs.get(tabId);
  if (!isClassroomUrl(tab.pendingUrl || tab.url)) return;
  const titleMatches = state.lastCourses.filter(course => courseTitleMatches(tab.title, course.name));
  const matchesCourse = active.source === 'manual'
    ? active.classroomTabId === tabId && matchOpenCourse(tab, await chrome.tabs.query({}), state.lastCourses)?.name === active.name
    : courseTitleMatches(tab.title, active.name) &&
      (titleMatches.length === 0 || (titleMatches.length === 1 && titleMatches[0].name === active.name));
  if (!matchesCourse) {
    throw new Error('한도 안내는 확인했지만 창 제목과 추적 강좌명이 일치하지 않아 자동으로 닫지 않았습니다.');
  }
  if (state.activeCourse !== active || quotaClosing.has(tabId)) return;
  quotaClosing.add(tabId);
  try {
    await accept();
    // Sole exception to read-only classroom monitoring: close the exact tab whose
    // native alert matches the supplied quota notice and this active attempt.
    // No timer code, progress records, or first-level popup are changed.
    try { await chrome.tabs.remove(tabId); }
    catch (error) {
      try { await chrome.tabs.get(tabId); } catch { /* the site closed it itself */ }
      const remaining = await chrome.tabs.query({});
      if (remaining.some(t => t.id === tabId)) throw error;
    }
    const day = koreaDate();
    state.dailyExclusions = (state.dailyExclusions || []).filter(x => x.date === day && x.name !== active.name);
    state.dailyExclusions.push({ name: active.name, date: day, reason: 'confirmed_daily_limit' });
    state.lastQuotaNoticeAt = now();
    state.classroomTabIds = state.classroomTabIds.filter(id => id !== tabId);
    if (state.activeCourse === active) state.activeCourse = null;
    state.paused = false;
    await setStatus(state, 'DAILY_LIMIT_SKIPPED', `일일 한도 확인: ${active.name} · 오늘 제외, 다음 검사에서 다른 강좌 확인`);
  } finally { quotaClosing.delete(tabId); }
}

async function getData() {
  const data = await chrome.storage.local.get(['settings', 'state']);
  const { dryRun: legacyPreview, ...savedSettings } = data.settings ?? {};
  const settings = { ...INITIAL_SETTINGS, ...savedSettings, intervalMinutes: validInterval(savedSettings.intervalMinutes) };
  // A previous preview schedule must not start clicking after an update.
  const migratedPreview = legacyPreview === true && settings.enabled;
  if (migratedPreview) settings.enabled = false;
  // v0.11 stored false by default, silently excluding every partial course.
  // Upgrade once; a later explicit opt-out must survive worker restarts.
  if (data.settings?.resumePolicyVersion !== RESUME_POLICY_VERSION) {
    settings.resumeIncomplete = true;
    settings.resumePolicyVersion = RESUME_POLICY_VERSION;
  }
  return {
    settings,
    state: { ...INITIAL_STATE, ...(data.state || {}) },
    migratedPreview
  };
}
async function saveState(state) {
  // Previous errors must never create a persistent stop latch.
  state.paused = false;
  state.pauseReason = null;
  // Only names, percentages, timestamps, tab IDs; never URLs, queries or authentication tokens.
  await chrome.storage.local.set({ state });
}
async function setStatus(state, stage, detail) {
  state.stage = stage;
  state.detail = detail;
  state.checkedAt = now();
  // Switching monitoring off/on must not erase why the preceding scan stopped.
  if (stage !== 'OFF' && stage !== 'READY') {
    state.lastScanResult = { at: state.checkedAt, stage, detail };
  }
  await saveState(state);
}
async function syncAlarm() {
  const { settings } = await getData();
  // Remove the previous 10-minute alarm after an in-place v0.2 upgrade.
  await chrome.alarms.clear(LEGACY_ALARM_NAME);
  const existing = await chrome.alarms.get(ALARM_NAME);
  if (chrome.runtime.id) {
    if (!settings.enabled) await chrome.alarms.clear(HEALTH_ALARM);
    else if (!await chrome.alarms.get(HEALTH_ALARM))
      await chrome.alarms.create(HEALTH_ALARM,{periodInMinutes:5});
  }
  if (!settings.enabled) await chrome.alarms.clear(COMPLETION_ALARM);
  if (!settings.enabled) {
    if (existing) await chrome.alarms.clear(ALARM_NAME);
    await syncPopupPolicy(settings);
    await syncQuotaWatch(settings);
    return;
  }
  const interval = validInterval(settings.intervalMinutes);
  // Changing 10 min ↔ 30 sec MUST recreate the schedule immediately.
  if (!existing || existing.periodInMinutes !== interval) {
    await chrome.alarms.create(ALARM_NAME, {
      delayInMinutes: interval,
      periodInMinutes: interval
    });
  }
  // Keep a next check even when setup temporarily fails.
  try { await syncPopupPolicy(settings); }
  finally { await syncQuotaWatch(settings); }
}

function deferAttempt(state, name, settings, reason) {
  const delay = reason==='목록 버튼 확인 실패' ? Math.min(900000,Math.max(180000, validInterval(settings.intervalMinutes)*120000)) : 60000;
  queueRetry(state,name,'retry',reason,now(),delay);
}

async function portalHomes(tabs) {
  const candidates=tabs.filter(tab=>tab.status==='complete' && !tab.pendingUrl && isLearningLauncherUrl(tab.url));
  const ids=await Promise.all(candidates.map(async tab=>{
    try {
      const result=await withDeadline(chrome.scripting.executeScript({
        target:{tabId:tab.id,allFrames:false},world:'ISOLATED',func:inspectPortalScreen
      }),1500,'과정 홈 확인 시간 초과');
      if (result?.[0]?.result==='portal_home') return tab.id;
    } catch { /* Unavailable or navigating. Keep the pending guard. */ }
    return null;
  }));
  return new Set(ids.filter(Number.isInteger));
}

async function flowSnapshot(all,state) {
  const flows=new Map();
  const homes=all.filter(t=>t.status==='complete' && !t.pendingUrl &&
    (isLearningLauncherUrl(t.url)||isCourseHomeUrl(t.url)));
  await Promise.all(homes.map(async tab=>{
    try {
      const reply=await withDeadline(chrome.scripting.executeScript({
        target:{tabId:tab.id,allFrames:false},world:'ISOLATED',func:readHomeFlow,
        args:[state.activeCourse?.name||'']
      }),1500,'과정 상태 응답 대기');
      const result=reply?.[0]?.result;
      if (result?.flow) flows.set(tab.id,result);
    } catch { /* Preserve ordinary window guards if a probe fails. */ }
  }));
  return flows;
}

function parkCurrent(state,snapshot,courses) {
  const active=state.activeCourse;
  if (!active || snapshot.classrooms.length || snapshot.pendingPlayers.length) return;
  const matches=[...snapshot.flows].filter(([id,v])=>released(v.flow) &&
    (active.homeId===id || (!active.homeId && v.matches)));
  const rows=courses.filter(c=>c.name===active.name);
  if (matches.length!==1 || rows.length!==1) return;
  const {flow,complete,quotaSource}=matches[0][1];
  const course=rows[0],name=course.name;
  if (flow==='survey' || flow==='exam') holdTask(state,course,flow);
  if (course.progress===100 || (complete && matches[0][1].matches)) {
    completeTracking(state,course.progress===100?'list_100':'course_home_100');
    return;
  }
  if (flow==='quota') {
    state.dailyExclusions=[...state.dailyExclusions.filter(x=>x.name!==name),
      {name,date:koreaDate(),reason:quotaSource==='course-completion-count'?'course_completion_count':'confirmed_daily_limit'}];
  } else if (!['survey','exam'].includes(flow)) {
    queueRetry(state,name,flow,labels[flow],now());
  }
  state.activeCourse=null;
}

async function tabSnapshot(state,continueOnHold=false) {
  // Read panel categories only. Never activate, refresh or close course homes.
  let all = await chrome.tabs.query({});
  const flows=await flowSnapshot(all,state);
  if (flows.size) {
    const fresh=await chrome.tabs.query({});
    for (const id of flows.keys()) {
      const current=fresh.find(t=>t.id===id);
      if (!current || current.pendingUrl || current.status!=='complete' || current.url!==all.find(t=>t.id===id)?.url) flows.delete(id);
    }
    all=fresh;
  }
  // Losing a previously observed live panel during a transition cannot
  // authorize a click. Keep the hold only while that home is still present.
  const last=state.handoff;
  if (last?.run && mustWait(last.flow) && !flows.has(last.homeId) &&
      all.some(t=>t.id===last.homeId && (isCourseHomeUrl(t.url)||isLearningLauncherUrl(t.url)))) {
    flows.set(last.homeId,{flow:'stale',run:last.run,updated:last.updated});
  }
  const ids = new Set(state.classroomTabIds || []);
  const classrooms = all.filter(tab => isTrackedClassroom(tab, ids)).map(tab => tab.id);
  state.classroomTabIds = classrooms;
  const pending=new Set(pendingLearningTabs(all,state.classroomTabIds));
  for (const [id,{flow}] of flows) {
    const child=all.some(t=>t.openerTabId===id && !postLessonKind(t.pendingUrl||t.url));
    if (child || mustWait(flow)) pending.add(id);
    else if (continueOnHold && released(flow)) pending.delete(id);
  }
  const pendingPlayers=[...pending];
  state.pendingPlayerTabIds = pendingPlayers;
  // Unmatched popup windows are not automatically assumed to be classrooms.
  const lists = all.filter(t => isListUrl(t.pendingUrl) || isListUrl(t.url));
  return { classrooms, pendingPlayers, lists, all, flows };
}

async function blockOnLearningWindows(state, snapshots, detail) {
  if (snapshots.some(s=>[...s.flows.values()].some(v=>v.flow==='login'))) {
    await setStatus(state,'LOGIN_REQUIRED','로그인을 확인해 주세요. 확인 전까지 추가 강좌를 열지 않습니다.');
    return true;
  }
  if (snapshots.some(snapshot => snapshot.classrooms.length > 0)) {
    state.lastClassroomSeenAt = now();
    if (state.activeCourse) { state.activeCourse.seenClassroom = true; state.activeCourse.absenceSince = null; }
    await setStatus(state, 'CLASSROOM_OPEN', waitMessage(snapshots.at(-1),state.handoff) || detail);
    return true;
  }
  if (snapshots.some(snapshot => snapshot.pendingPlayers.length > 0)) {
    if (state.activeCourse) state.activeCourse.absenceSince = null;
    const reason=waitMessage(snapshots.at(-1),state.handoff);
    if (reason) {
      await setStatus(state,'WAIT_CLASSROOM',reason);
      return true;
    }
    for (const snapshot of snapshots) {
      const homes=await portalHomes(snapshot.all);
      if (homes.size) {
        await setStatus(state,'PORTAL_HOME','인재개발원 과정 홈을 확인했습니다. 실행 중인 차시가 있는 동안 다음 강좌를 열지 않습니다.');
        return true;
      }
    }
    const launcher = snapshots.some(snapshot => snapshot.all.some(tab => isLearningLauncherUrl(tab.pendingUrl || tab.url)));
    await setStatus(state, 'WAIT_CLASSROOM', launcher
      ? '강좌 진입창이 열려 있습니다. 진입창에서 다음 화면이 뜨는지 확인해 주세요.'
      : '과정 홈에서 연 학습창이 주소를 불러오는 중입니다. 창이 열려 있는 동안 다음 강좌를 클릭하지 않습니다.');
    return true;
  }
  return false;
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function withDeadline(operation, ms, message) {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
    ]);
  } finally { clearTimeout(timer); }
}

async function scheduleCompletionCheck(state, settings) {
  if (state.classroomTabIds.length || !state.activeCourse?.seenClassroom) return;
  state.activeCourse.absenceSince ??= now();
  if (!settings.enabled || !settings.autoContinue) return;
  if (!await chrome.alarms.get(COMPLETION_ALARM)) {
    await chrome.alarms.create(COMPLETION_ALARM, {delayInMinutes:0.5});
  }
}
async function awaitLoaded(tabId) {
  for (let i = 0; i < 24; i++) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === 'complete') return;
    } catch { throw new Error('학습목록 탭이 닫혔습니다.'); }
    await sleep(500);
  }
  // Some resources can remain loading even after the course table is usable.
  return false;
}
async function injectList(tabId, action, name = '', progress = 0) {
  const tab = await chrome.tabs.get(tabId);
  if (!isListUrl(tab.url)) throw new Error('학습목록 주소가 바뀌었습니다. 실행을 취소합니다.');
  const result = await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    // Read in isolation; dispatch the site's button in its own JS environment.
    world: action === 'click' ? 'MAIN' : 'ISOLATED',
    func: inspectListDocument,
    args: [action, name, progress]
  });
  return result?.[0]?.result;
}

async function waitForTabEffect(before, listTabId) {
  for (let n = 0; n < 12; n++) {
    await sleep(500);
    const after = await chrome.tabs.query({});
    const effect = detectTabEffect(before, after, listTabId);
    if (effect.changed) {
      const homes=after.filter(t=>(isCourseHomeUrl(t.url)||isLearningLauncherUrl(t.url)) &&
        !before.some(b=>b.id===t.id && b.url===t.url));
      return {...effect,homeId:homes.length===1?homes[0].id:null};
    }
  }
  return { changed: false, kind: 'none' };
}

async function scan({ restart = false, preview = false, manualOnce = false, retryFailed = false, completionCheck = false } = {}) {
  if (busy) return { ok: false, detail: '이미 검사 중입니다.' };
  busy = true;
  const epoch=sessionEpoch, generation=stopEpoch;
  let clickAttempted = false;
  try {
    const { settings, state } = await getData();
    if (completionCheck && !settings.enabled) return {ok:false};
    scanningState = state;
    if (state.paused) {
      state.lastRecoveredPause = {at:now(),detail:state.detail || '이전 정지 기록'};
      state.stage = 'RETRY_PENDING';
      state.detail = '이전 정지 기록을 해제했습니다. 현재 화면을 다시 확인합니다.';
    }
    await saveState(state);
    if (!settings.enabled && !preview) return { ok: false, error: '자동 감시가 꺼져 있습니다.' };
    if (preview || manualOnce) state.lastManualCheckedAt = now();
    else state.lastAutomaticCheckedAt = now();
    await syncQuotaWatch(settings);

    // 1. 창 존재 여부만 조회합니다. 휴넷 창이나 첫 번째 팝업은 조작하지 않습니다.
    const beforeReload = await tabSnapshot(state,settings.autoContinue);
    if (!preview && !beforeReload.lists.length && await control.restore(isListUrl)) {
      await setStatus(state,'NEED_LIST','닫힌 학습목록을 복원했습니다. 목록을 다시 확인합니다.');
      await followUp();
      return {ok:true};
    }
    if ([...beforeReload.flows.values()].some(v=>v.flow==='login')) {
      await setStatus(state,'LOGIN_REQUIRED','로그인을 확인해 주세요. 다음 검사까지 추가 실행을 중단합니다.');
      return {ok:false};
    }
    if (beforeReload.lists.length !== 1) {
      if (await blockOnLearningWindows(state, [beforeReload], '실제 강의실 감지: 학습하기 클릭 금지 (학습목록 창 확인 필요)')) return { ok: true };
      await setStatus(state, 'NEED_LIST', beforeReload.lists.length === 0
        ? '학습목록 탭을 열어주세요.'
        : '학습목록 탭이 여러 개입니다. 하나만 남겨주세요.');
      return { ok: false };
    }

    // 2. 매 검사(자동/수동)마다 경기도인재개발원 학습목록만 새로고침합니다.
    // 학습 팝업 및 휴넷 강의실은 읽기 전용으로만 취급합니다.
    const listTabId = beforeReload.lists[0].id;
    await withDeadline(chrome.tabs.reload(listTabId), 10000, '학습목록 새로고침 응답 시간 초과');
    await withDeadline(awaitLoaded(listTabId), 15000, '학습목록 로딩 상태 확인 시간 초과');
    state.lastListReloadAt = now();

    // '페이지 로딩 완료'와 '학습현황 표 데이터 준비'는 다를 수 있습니다.
    // 로딩 완료 후 최소 2초를 주고, 목록이 아직 없으면 최대 8초 더 읽기만 재시도합니다.
    // 이 대기와 재확인은 학습목록 탭에만 적용하며 휴넷 강의실/기존 타이머는 건드리지 않습니다.
    await sleep(2000);
    let result;
    for (let attempt = 0; attempt <= 8; attempt++) {
      result = await withDeadline(injectList(listTabId, 'preview'), 5000, '학습목록 읽기 응답 시간 초과');
      if (result?.loginRequired) {
        if(settings.enabled) await chrome.storage.local.set({verifySession:true});
        await setStatus(state,'LOGIN_REQUIRED','학습목록에서 다시 로그인해 주세요. 다음 주기에 상태를 확인합니다.');
        return {ok:false};
      }
      if (result?.ok && result.matchedRows > 0) break;
      if (attempt < 8) await sleep(1000);
    }

    // 3. 새로고침 도중 강의실이 열렸을 수도 있으므로 다시 확인합니다.
    const afterReload = await tabSnapshot(state,settings.autoContinue);
    if (generation!==stopEpoch || sessionEpoch!==epoch) return {ok:false};
    if (result?.ok && result.matchedRows > 0) {
      state.lastCourses=result.courses;
      reconcileHolds(state,result.courses);
      if (settings.enabled && !preview) await control.remember(beforeReload.lists[0]);
      if (sessionEpoch===epoch && (await chrome.storage.local.get(['verifySession'])).verifySession)
        await chrome.storage.local.set({verifySession:false});
    }
    if (afterReload.classrooms.length > 0) await watchOpenCourses(settings, state, afterReload.all);
    // Read completion evidence even during cleanup. Never release tracking or
    // issue a click until the independent browser checks below pass.
    observeHandoff(state,afterReload,result?.ok?result.courses:[],now());
    if (beforeReload.classrooms.length > 0 && afterReload.classrooms.length === 0) {
      await scheduleCompletionCheck(state, settings);
    }
    if (await blockOnLearningWindows(state, [afterReload], '실제 강의실 감지: 학습하기 클릭 금지 (학습목록 새로고침 완료)')) {
      return { ok: true };
    }
    if (!result?.ok || result.matchedRows === 0) {
      await setStatus(state, 'UNKNOWN_LIST', '새로고침 후 학습목록 행을 인식하지 못했습니다. 자동 클릭 금지.');
      return { ok: false };
    }
    state.lastCourses = result.courses;

    if (retryFailed) {
      state.retryQueue = [];
      state.requiredTasks=state.requiredTasks.filter(t=>result.courses.some(c=>c.name===t.name && c.required===t.kind));
      const active = state.activeCourse;
      const same = active ? result.courses.filter(c => c.name === active.name) : [];
      if (active && !active.seenClassroom && active.launchUnconfirmed && same.length === 1 &&
          same[0].progress === (active.startProgress ?? 0)) state.activeCourse = null;
    }

    if (settings.autoContinue) parkCurrent(state,afterReload,result.courses);
    // A skipped course must yield even if the launch no longer has a row
    // binding. Never use a guess to grant completion.
    if (state.activeCourse && afterReload.flows.get(state.activeCourse.homeId)?.flow==='skipped') {
      queueRetry(state,state.activeCourse.name,'skipped',labels.skipped,now());
      state.activeCourse=null;
    }
    if (state.activeCourse) {
      const active = result.courses.filter(c => c.name === state.activeCourse.name);
      const progressAtHome = settings.autoContinue ? await homeProgress(state.activeCourse, afterReload.all) : null;
      if (active.length === 1 && active[0].progress === 100) {
        completeTracking(state, 'list_100');
      } else if (progressAtHome === 100) {
        completeTracking(state, 'course_home_100');
      } else if (active.length === 0 && settings.autoContinue && state.activeCourse.seenClassroom) {
        // A missing row is not marked complete. Park its tracking and continue
        // only after a fresh recognized list and no actual classroom remain.
        state.deferredCourses = [...(state.deferredCourses || []).filter(x => x.name !== state.activeCourse.name),
          {name:state.activeCourse.name,date:koreaDate(),reason:'missing_from_current_list'}].slice(-100);
        state.activeCourse = null;
      } else if (active.length !== 1) {
        deferAttempt(state, state.activeCourse.name, settings, '목록에서 유일하게 확인하지 못함');
        state.activeCourse = null;
      } else {
        const tracked = state.activeCourse;
        if (!tracked.seenClassroom) {
          if (now() - tracked.clickedAt < LAUNCH_GRACE_MS) {
            await setStatus(state, 'WAIT_CLASSROOM', '실제 강의실이 열리는지 확인 중입니다. 다음 검사에서 자동으로 이어갑니다.');
            return {ok:true};
          }
          deferAttempt(state, tracked.name, settings, '강의실 실행 미확인');
          state.activeCourse = null;
        } else if (settings.autoContinue) {
          if (tracked.absenceSince == null) await scheduleCompletionCheck(state, settings);
          if (now() - tracked.absenceSince < CLASSROOM_GAP_GRACE_MS) {
            await setStatus(state, 'WAIT_CLASSROOM', '차시 사이 창 전환을 확인 중입니다. 다음 검사에서 다른 강좌도 확인합니다.');
            return {ok:true};
          }
          deferAttempt(state, tracked.name, settings, '강의실이 없어 진행 중인 추적 보류');
          state.activeCourse = null;
        } else {
          await setStatus(state, 'ACTIVE_INCOMPLETE', `추적 중인 강좌 ${active[0].progress}%: 계속 진행 옵션을 켜면 다른 후보도 확인합니다.`);
          return {ok:true};
        }
      }
    }

    // Partial progress on unrelated courses is historical, not evidence that
    // a classroom is currently running. Only activeCourse (above) and actual
    // classroom tabs block starting the selected zero-progress course.
    const completed = new Set((state.completedCourses || []).map(c => c.name));
    // One fresh attempt after restart. Keep history and all non-launch holds.
    const canResume = restart && !preview && !afterReload.classrooms.length && !afterReload.pendingPlayers.length;
    const delayed = new Set(state.retryQueue.filter(x => x.notBefore > now() &&
      !(canResume && ['강의실 실행 미확인','강의실이 없어 진행 중인 추적 보류'].includes(x.reason))).map(x => x.name));
    for (const t of state.requiredTasks) delayed.add(t.name);
    const counts = new Map();
    for (const course of result.courses) counts.set(course.name,(counts.get(course.name) || 0)+1);
    const targets = eligibleCourses(result.courses, settings.resumeIncomplete, [...state.dailyExclusions,...state.deferredCourses])
      .filter(c => !completed.has(c.name) && !delayed.has(c.name) && counts.get(c.name) === 1);
    if (targets.length === 0) {
      const unknownCategory = result.courses.some(c => c.hasStudyButton && c.progress < 100 && c.categoryKnown === false);
      const partialCount = result.courses.filter(c => c.hasStudyButton && c.categoryKnown !== false && !c.isMicrolearning && c.progress > 0 && c.progress < 100).length;
      const detail = unknownCategory ? '구분을 확인할 수 없는 강좌가 있어 자동 실행을 보류합니다. 학습목록의 구분 열을 확인해 주세요.' : !settings.resumeIncomplete && partialCount > 0
        ? `중간 진도 강좌 ${partialCount}개가 있지만 이어하기가 꺼져 있습니다. ‘0~99% 강좌 자동 선택 + 일일 한도 건너뛰기’를 켜주세요.`
        : '현재 실행 가능한 후보가 없어 다음 검사에서 다시 확인합니다. 실패 강좌는 잠시 뒤 자동 재시도합니다.';
      const micro=result.courses.filter(c=>c.isMicrolearning).length;
      const quota=result.courses.filter(c=>state.dailyExclusions.some(t=>t.name===c.name && t.date===koreaDate())).length;
      const reasons=[micro && '마이크로러닝 '+micro+'개',quota && '오늘 한도 '+quota+'개',state.requiredTasks.length && '필수 절차 '+state.requiredTasks.length+'개'].filter(Boolean).join(' · ');
      const waiting=state.retryQueue.filter(x=>x.notBefore>now() && result.courses.some(c=>c.name===x.name));
      const waitUntil=waiting.length && Math.min(...waiting.map(x=>x.notBefore));
      await setStatus(state, 'NO_TARGET', waitUntil ?
        '재시도 대기 '+waiting.length+'개 · '+new Date(waitUntil).toLocaleTimeString('ko-KR')+' 이후 감시 주기에 다시 확인합니다.' : reasons ? '감시 유지 · '+reasons : detail);
      return {ok:true};
    }
    // Give a different course a turn after a repeated failure, even if the
    // monitor period is longer than its cooldown. Never starve retries.
    const failed = state.retryQueue.find(t=>t.name===targets[0].name);
    const candidate = !restart && failed?.attempts>=2 && targets.length>1 &&
      failed.notBefore>now()-Math.max(600000,settings.intervalMinutes*120000)
      ? targets.find(c=>!state.retryQueue.some(t=>t.name===c.name)) || targets[0] : targets[0];
    if (preview || !settings.enabled) {
      await setStatus(state, 'PREVIEW', `새로고침 후 대상 확인: ${candidate.name} (${candidate.progress}%) — 실제 클릭 안 함`);
      return { ok: true };
    }

    // 4. 10분 연속 부재 조건은 사용하지 않습니다.
    // 단, 클릭 직전에 강의실을 재조회해 이미 실행 중인 학습과 충돌하지 않도록 합니다.
    const beforeClick = await tabSnapshot(state,settings.autoContinue);
    if (await blockOnLearningWindows(state, [beforeClick], '클릭 직전 강의실 발견: 클릭 취소')) return { ok: true };
    // Monitoring settings may have changed while the list was loading.
    const latest = await getData();
    if (!latest.settings.enabled || latest.settings.resumeIncomplete !== settings.resumeIncomplete || latest.settings.autoContinue !== settings.autoContinue) {
      await setStatus(state, 'PREVIEW', '설정 변경으로 실제 클릭을 취소했습니다.');
      return { ok: true };
    }
    await syncPopupPolicy(latest.settings);
    // 클릭 기록을 먼저 저장하고 같은 강좌를 자동으로 재클릭하지 않습니다.
    const previousActive = state.activeCourse;
    state.activeCourse = { name: candidate.name, startProgress: candidate.progress, clickedAt: now(), seenClassroom: false };
    const attemptAt = state.activeCourse.clickedAt;
    state.lastActionAt = now();
    state.lastClickDiagnostic = { at: now(), result: '클릭 명령 준비', control: null };
    await setStatus(state, 'CLICK_ATTEMPT', `학습하기 클릭 시도: ${candidate.name}`);
    // Popup permissions and storage writes above can yield long enough for a
    // timer to open the next lesson. Re-query after those awaits, before dispatch.
    const finalCheck = await tabSnapshot(state,settings.autoContinue);
    if (finalCheck.classrooms.length > 0 || finalCheck.pendingPlayers.length > 0 || [...finalCheck.flows.values()].some(v=>v.flow==='login')) {
      state.activeCourse = previousActive;
      state.lastClickDiagnostic = {at:now(),result:'학습창 감지로 클릭 전달 취소',control:null};
      await blockOnLearningWindows(state, [finalCheck], '클릭 전달 직전 학습창 발견: 다음 강좌 실행 취소');
      return {ok:true};
    }
    const gate=await chrome.storage.local.get(['settings','verifySession','automationOff']);
    if (generation!==stopEpoch || !gate.settings?.enabled || gate.automationOff || gate.verifySession || epoch!==sessionEpoch) {
      state.activeCourse=previousActive;
      await setStatus(state,gate.settings?.enabled?'RETRY_PENDING':'OFF','실행 조건 변경으로 이번 클릭을 취소했습니다.');
      return {ok:false};
    }
    const beforeClickTabs = finalCheck.all;
    clickAttempted = true;
    const click = await injectList(listTabId, 'click', candidate.name, candidate.progress);
    if (!click?.ok) {
      deferAttempt(state, candidate.name, settings, '목록 버튼 확인 실패');
      // A rejected button selection never started a course.
      state.activeCourse = null;
      state.lastClickDiagnostic = { at: now(), result: '목록 버튼을 클릭하지 못함', control: null };
      await setStatus(state, 'RETRY_PENDING', `이번 대상은 보류하고 다른 강좌도 자동 확인합니다: ${click?.error || '대상 확인 불가'}`);
      return { ok: false };
    }

    state.lastClickDiagnostic = { at: now(), result: '사이트 실행 환경에서 클릭 전달 · 팝업 확인 중', control: click.control || null };
    await saveState(state);
    // 6초 동안 Chrome 탭 목록만 조회: 타이머/강의실/첫 팝업에 접근하거나 조작하지 않습니다.
    const observed = await waitForTabEffect(beforeClickTabs, listTabId);
    // A quota alert may have opened and been handled while awaiting this result.
    if (!state.activeCourse || state.activeCourse.clickedAt !== attemptAt) return { ok: true };
    if (!observed.changed) {
      state.activeCourse.launchUnconfirmed = true;
      state.lastClickDiagnostic = {
        at: now(), result: '클릭 전달됨 · 새 창/화면 변화 미확인', control: click.control || null
      };
      await setStatus(state, 'WAIT_CLASSROOM', '6초 동안 창 변화를 확인하지 못했습니다. 다음 검사에서 재확인 후 다른 후보도 진행합니다.');
      return { ok: false };
    }
    if (observed.homeId) state.activeCourse.homeId=observed.homeId;
    const kind = ({
      new_tab: '새 탭/팝업 생성',
      existing_tab_navigated: '기존 창 주소 변경',
      existing_tab_title_changed: '기존 창 제목 변경'
    })[observed.kind] || '창 변화';
    state.lastClickDiagnostic = { at: now(), result: `클릭 전달됨 · ${kind} 감지`, control: click.control || null };
    await setStatus(state, 'WAIT_CLASSROOM', `학습하기 1회 클릭 후 ${kind} 감지. 실제 강의실 URL을 확인하기 전까지 다음 강좌를 시작하지 않습니다.`);
    return { ok: true };
  } catch (e) {
    const state = scanningState || (await getData()).state;
    if (clickAttempted && state.activeCourse) state.activeCourse.launchUnconfirmed = true;
    state.lastAutomaticError = {at:now(),detail:redact(e),duringClick:clickAttempted};
    await setStatus(state, 'RETRY_PENDING', `이번 검사는 보류하고 다음 주기에 자동으로 재확인합니다: ${redact(e)}`);
    return { ok: false };
  } finally {
    const retry = !preview && !completionCheck && scanningState &&
      ['RETRY_PENDING','WAIT_CLASSROOM','UNKNOWN_LIST'].includes(scanningState.stage);
    scanningState = null;
    busy = false;
    if (retry) {
      try {
        const {settings}=await getData();
        if (settings.enabled && settings.autoContinue && settings.intervalMinutes>0.5 &&
            !await chrome.alarms.get(COMPLETION_ALARM))
          await chrome.alarms.create(COMPLETION_ALARM,{delayInMinutes:0.5});
      } catch { /* The periodic monitor remains scheduled. */ }
    }
  }
}

// Learn about classroom appearances without touching them.
async function observeClassroom(tabId, url) {
  if (!isClassroomUrl(url) || quotaClosing.has(tabId)) return;
  // Preserve even a brief appearance while scan() is awaiting the click result.
  // Otherwise scan's older state could overwrite the event's seenClassroom flag.
  const data = await getData();
  const state = scanningState || data.state;
  if (quotaClosing.has(tabId)) return;
  if (!state.classroomTabIds.includes(tabId)) state.classroomTabIds.push(tabId);
  state.lastClassroomSeenAt = now();
  if (state.activeCourse) { state.activeCourse.seenClassroom = true; state.activeCourse.absenceSince = null; }
  await saveState(state);
  if (!data.settings.enabled) return;
  await watchOpenCourses(data.settings, state, await chrome.tabs.query({}));
}
async function observeSiteTab(tabId,url) {
  if (isClassroomUrl(url)) return observeClassroom(tabId,url);
  if (postLessonKind(url)) {
    if (postLessonKind(url)==='survey_form') {
      try { await watchSurvey(await chrome.tabs.get(tabId)); } catch {}
    }
    return observeClassroomDeparture(tabId);
  }
  if (!isCourseHomeUrl(url)) return;
  const { settings } = await getData();
  if (!settings.enabled || !settings.autoContinue) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (isCourseHomeUrl(tab.pendingUrl || tab.url)) await quotaWatcher.watch(tab,SURVEY_HOME);
  } catch { /* tab closed normally */ }
}

async function observeClassroomDeparture(tabId) {
  if (quotaClosing.has(tabId)) return;
  const {settings,state:stored} = await getData();
  const state = scanningState || stored;
  if (quotaClosing.has(tabId) || !state.classroomTabIds.includes(tabId)) return;
  state.classroomTabIds = state.classroomTabIds.filter(id => id !== tabId);
  await scheduleCompletionCheck(state, settings);
  await saveState(state);
}
chrome.tabs.onCreated.addListener(tab => { void observeSiteTab(tab.id, tab.pendingUrl || tab.url); });
chrome.tabs.onUpdated.addListener((tabId, changed, tab) => {
  if (changed.url || changed.title || changed.status === 'complete') {
    if (changed.status==='complete' && isListUrl(tab.url) && !busy) void boot.then(resumeOnce).catch(console.warn);
    void observeSiteTab(tabId, changed.url || tab.pendingUrl || tab.url);
  }
});
chrome.tabs.onRemoved.addListener(tabId => {
  void observeClassroomDeparture(tabId);
  void chrome.storage.local.get(['listAnchor','state']).then(({listAnchor,state})=>{
    if (listAnchor?.id===tabId || state?.activeCourse?.homeId===tabId) return followUp();
  }).catch(()=>{});
});

// Check the monitor schedule, not the age of a lesson. A long class is healthy.
async function healthCheck() {
  const {settings,state}=await getData();
  if (!settings.enabled) return chrome.alarms.clear(HEALTH_ALARM);
  const alarm=await chrome.alarms.get(ALARM_NAME);
  if (!alarm || alarm.periodInMinutes!==settings.intervalMinutes) await syncAlarm();
  const last=state.lastAutomaticCheckedAt||state.checkedAt||0;
  if (!busy && (!alarm || now()-last>settings.intervalMinutes*60000+60000))
    return scan();
}
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name===HEALTH_ALARM) return healthCheck();
  if (alarm.name === ALARM_NAME) return scan();
  if (alarm.name === COMPLETION_ALARM) {
    if (busy) return chrome.alarms.create(COMPLETION_ALARM, {delayInMinutes:0.5});
    return scan({completionCheck:true});
  }
});
// storage.session survives worker sleep, but resets on browser/extension restart.
let resuming=false;
async function resumeOnce() {
  const session=chrome.storage.session;
  if (!session || resuming || busy) return;
  resuming=true;
  try {
    if ((await session.get('monitorReady')).monitorReady) return;
    const {settings}=await getData();
    if (!settings.enabled) return session.set({monitorReady:true});
    const lists=(await chrome.tabs.query({})).filter(t=>isListUrl(t.pendingUrl||t.url));
    if (!lists.length && await control.restore(isListUrl)) return followUp();
    if (lists.length!==1 || lists[0].status!=='complete' || lists[0].discarded) return;
    await session.set({monitorReady:true});
    await scan({restart:true});
  } finally { resuming=false; }
}
chrome.runtime.onInstalled.addListener(() => { void boot; });
chrome.runtime.onStartup.addListener(() => { void boot; });

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  (async () => {
    if (message?.type === 'GET_STATUS') {
      const {settings, state} = await getData();
      // Read-only status of the current tabs and panel categories.
      const [alarm, completion, allTabs] = await Promise.all([
        chrome.alarms.get(ALARM_NAME),
        chrome.alarms.get(COMPLETION_ALARM),
        chrome.tabs.query({})
      ]);
      const trackedIds = new Set(state.classroomTabIds || []);
      const classrooms = allTabs.filter(tab => isTrackedClassroom(tab, trackedIds));
      const classroomCount = classrooms.length;
      const homes=await portalHomes(allTabs);
      const flows=await flowSnapshot(allTabs,state);
      for (const [id,info] of flows) if (settings.autoContinue && released(info.flow)) homes.delete(id);
      const pendingPlayerCount = pendingLearningTabs(allTabs, classrooms.map(tab => tab.id)).filter(id=>!homes.has(id) && !(settings.autoContinue && released(flows.get(id)?.flow))).length;
      const nextChecks = [alarm?.scheduledTime, completion?.scheduledTime].filter(Number.isFinite);
      return {
        ok: true,
        settings,
        state,
        runtime: {
          timerReports:[...flows.values()],
          classroomCount,
          pendingPlayerCount,
          portalHomeCount:homes.size,
          learningTabs: describeLearningTabs(allTabs).map(tab=>released(flows.get(tab.tabId)?.flow)?{...tab,kind:'parked_home'}:homes.has(tab.tabId)?{...tab,kind:'portal_home'}:tab),
          popupSetting: await readPopupPolicy(),
          nextAutomaticCheckAt: settings.enabled && nextChecks.length ? Math.min(...nextChecks) : null
        }
      };
    }
    if (message?.type === 'SET_SETTINGS') {
      const { settings, state } = await getData();
      const next = {
        resumePolicyVersion: RESUME_POLICY_VERSION,
        enabled: Boolean(message.enabled ?? settings.enabled),
        resumeIncomplete: Boolean(message.resumeIncomplete ?? settings.resumeIncomplete),
        autoContinue: Boolean(message.autoContinue ?? settings.autoContinue),
        intervalMinutes: validInterval(message.intervalMinutes ?? settings.intervalMinutes)
      };
      const starting = next.enabled && !settings.enabled;
      const changingInterval = next.enabled && settings.intervalMinutes !== next.intervalMinutes;
      const startNow = message.startNow === true && (starting || changingInterval);
      if (message.enabled===false) {
        ++stopEpoch;
        await chrome.storage.local.set({settings:next,automationOff:true});
        const linked=await control.signal(false);
        await syncAlarm();
        await setStatus(state,'OFF',linked?'전체 자동화를 종료했습니다.':'매니저 종료 · 차시 도우미 연결을 확인하지 못했습니다.');
        return {ok:true,linked};
      }
      // Apply before saving: denied permissions must not appear as working mode.
      await syncPopupPolicy(next);
      if (!next.enabled || starting) await chrome.storage.session?.set({monitorReady:true});
      await chrome.storage.local.set({settings:next,...(next.enabled?{automationOff:false}:{})});
      if (next.enabled && message.enabled===true) await control.signal(true);
      if (starting || changingInterval) {
        const interval = intervalLabel(next.intervalMinutes);
        const detail = startNow ? `첫 검사를 시작합니다. 이후 ${interval} 간격으로 확인합니다.` : `자동 감시를 ${interval} 간격으로 예약했습니다.`;
        await setStatus(state, 'READY', detail);
      } else if (!next.enabled) {
        await setStatus(state, 'OFF', '자동 감시가 꺼졌습니다.');
      }
      await syncAlarm();
      if (startNow) void scan({restart:starting});
      return { ok: true };
    }
    if (message?.type === 'PREVIEW') {
      return await scan({ preview: true });
    }
    if (message?.type === 'RUN_ONCE') {
      return await scan({ manualOnce: true });
    }
    if (message?.type === 'RETRY_FAILED') {
      return await scan({ manualOnce: true, retryFailed: true });
    }
    if (message?.type === 'RESET_TRACKING') {
      if (busy) return { ok: false, error: '검사가 진행 중입니다. 검사 완료 후 초기화하세요.' };
      const { state } = await getData();
      state.activeCourse = null;
      state.paused = false;
      state.pauseReason = null;
      await setStatus(state, 'READY', '강좌 추적 상태를 초기화했습니다. 기존 창은 전혀 변경하지 않았습니다.');
      return { ok: true };
    }
    return { ok: false, error: '알 수 없는 요청' };
  })().then(respond).catch(e => respond({ ok: false, error: redact(e) }));
  return true;
});

async function initialize() {
  try {
    const {settings,state,migratedPreview} = await getData();
    if (migratedPreview || !(await chrome.storage.local.get(['settings'])).settings?.resumePolicyVersion) await chrome.storage.local.set({ settings });
    if (state.paused) {
      state.lastRecoveredPause = {at:now(),detail:state.detail || '이전 정지 기록'};
      if (state.activeCourse && !state.activeCourse.seenClassroom) state.activeCourse.launchUnconfirmed = true;
      await setStatus(state, settings.enabled ? 'RETRY_PENDING' : 'OFF', '이전 정지 기록을 자동 해제했습니다. 다음 검사에서 현재 화면을 다시 확인합니다.');
    }
    if (migratedPreview) {
      await setStatus(state, 'OFF', '이전 테스트 감시가 중지됐습니다. 자동 감시를 시작하려면 주기를 선택해 주세요.');
    }
    await syncAlarm();
  }
  catch (e) {
    const { state } = await getData();
    state.lastAutomaticError = {at:now(),detail:redact(e)};
    await setStatus(state, 'RETRY_PENDING', `다음 검사에서 자동 재시도합니다: ${redact(e)}`);
  }
}
const boot=initialize().then(resumeOnce).catch(console.warn);
