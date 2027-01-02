importScripts('mode-settings.js','media-controller.js','content-sequence.js','playback-recovery.js','end-policy.js','player-url.js', 'core.js', 'diagnostics.js', 'player-session.js', 'settlement.js', 'recovery.js', 'portal-end.js', 'hunet-sequence.js','cleanup-watch.js');
const KEY = 'lessonTimer';
const HEARTBEAT = 'lesson-heartbeat';
const DEADLINE = 'lesson-deadline';
const OPEN_TIMEOUT = 120000;
const HOME_RECONNECT_TIMEOUT = 60000;
const MESSAGE_TIMEOUT = 4000;
const PLAYER_CHECK_RETRIES = 3;
const TRANSITION_WAIT_MS = 60000;
const TRANSITION_RECHECK_INTERVAL_MS = 30000;
const TRANSITION_RECHECKS = 2;
const LEGACY_DAILY_BLOCK_KEY = 'lessonTimerDailyBlock';
const COURSE_BLOCKS_KEY = 'lessonTimerCourseBlocks';
const QUOTA_RETRY_KEY = 'lessonTimerPendingQuotaClose';
const QUOTA_RETRY_PREFIX = 'lesson-quota-close-';
const MAX_QUOTA_CLOSE_RETRIES = 2;
let serial = Promise.resolve();
let logging = Promise.resolve();
const enqueue = task => {const p = serial.then(task); serial = p.catch(() => {}); return p;};
const read = async () => (await chrome.storage.session.get(KEY))[KEY];
const write = state => chrome.storage.session.set({[KEY]:state});
const todaySeoul = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
// The site may show a quota warning for one course without establishing a
// portal-wide daily limit. Keep only per-course, same-Seoul-day pause records.
// This stable nonreversible token is used ONLY as a local storage lookup key.
function courseToken(fingerprint) {
  if (typeof fingerprint !== 'string' || !fingerprint.length) return null;
  let a=2166136261, b=2246822519;
  for (let i=0;i<fingerprint.length;i++) {
    const c=fingerprint.charCodeAt(i);
    a=Math.imul(a^c,16777619);
    b=Math.imul(b^c,3266489917);
  }
  return `${(a>>>0).toString(16)}-${(b>>>0).toString(16)}-${fingerprint.length}`;
}
async function courseBlocks() {
  const data=await chrome.storage.local.get([COURSE_BLOCKS_KEY,LEGACY_DAILY_BLOCK_KEY]);
  // The v0.2.8 global block has no reliable course scope. It must not stop
  // unrelated courses after upgrading.
  if (data[LEGACY_DAILY_BLOCK_KEY]) {
    await chrome.storage.local.remove(LEGACY_DAILY_BLOCK_KEY);
    await record('daily-block-cleared',{reason:'legacy-global-scope'});
  }
  const today=todaySeoul();
  const blocks={};
  for (const [key,block] of Object.entries(data[COURSE_BLOCKS_KEY]||{})) {
    if (block?.date===today && (block.confirmed===true || block.signal==='course-completion-count') && block.reason==='daily-limit') blocks[key]=block;
  }
  if (Object.keys(data[COURSE_BLOCKS_KEY]||{}).length!==Object.keys(blocks).length) {
    await chrome.storage.local.set({[COURSE_BLOCKS_KEY]:blocks});
    await record('daily-block-cleared',{reason:'new-seoul-day'});
  }
  return blocks;
}
async function currentDailyBlock(fingerprint) {
  const key=courseToken(fingerprint);
  const blocks=await courseBlocks();
  return key ? blocks[key]||null : null;
}
// Close only the exact Hunet lecture tab that emitted a quota alert.
// Neither a learning list nor a course-home tab may be closed from this path.
async function verifiedQuotaPlayer(tab, state) {
  const info = LessonCore.playerInfo(tab?.url);
  if (!info || !Number.isInteger(tab?.id)) return false;
  // Both currently verified lecture-player routes can be closed even if the
  // browser has lost the opener relationship (e.g. a manually opened popup).
  if (info.host === 'study.hunet.co.kr' && /^\/Study\/WMain\.aspx$/i.test(info.path) ||
      info.host === 'smartlearning.hunet.co.kr' && /^\/LearningModule\/?$/i.test(info.path)) return true;
  const stateChapters = [state?.queue?.[state?.index]?.chapter, state?.queue?.[state?.index-1]?.chapter];
  if (state && (tab.id === state.playerTab || tab.id === state.previousPlayerTab ||
       state.createdTabIds?.includes(tab.id)) &&
      (!state.course || info.course === state.course) && stateChapters.includes(info.chapter)) return true;
  // A popup started manually from a verified course home may not belong to an
  // active timer. It is nevertheless safe to close when *that same popup*
  // reported an explicit native quota dialog.
  if (!Number.isInteger(tab.openerTabId)) return false;
  try {
    const opener = await chrome.tabs.get(tab.openerTabId);
    return isHome(opener.url);
  } catch { return false; }
}
async function forgetPendingQuotaClose(tabId) {
  const pending=(await chrome.storage.session.get(QUOTA_RETRY_KEY))[QUOTA_RETRY_KEY]||{};
  if (!pending[tabId]) return;
  delete pending[tabId];
  await chrome.storage.session.set({[QUOTA_RETRY_KEY]:pending});
}
async function closeQuotaPlayer(tabId, expected=null, attempt=0) {
  let info;
  try {
    const tab=await chrome.tabs.get(tabId);
    info=LessonCore.playerInfo(tab.url);
    if (!info || expected && (info.course!==expected.course || info.chapter!==expected.chapter)) {
      await forgetPendingQuotaClose(tabId);
      await record('quota-player-close-cancelled',{reason:'tab-changed'});
      return false;
    }
    await chrome.tabs.remove(tabId);
    await forgetPendingQuotaClose(tabId);
    await record('quota-player-closed', {result:'ok',tabKind:'player'});
    return true;
  } catch {
    // Chrome can reject removal while a native JavaScript alert is still open.
    // Retry only this exact lecture URL, never a course home or another tab.
    if (info && attempt<MAX_QUOTA_CLOSE_RETRIES) {
      const pending=(await chrome.storage.session.get(QUOTA_RETRY_KEY))[QUOTA_RETRY_KEY]||{};
      pending[tabId]={course:info.course,chapter:info.chapter,attempt:attempt+1};
      await chrome.storage.session.set({[QUOTA_RETRY_KEY]:pending});
      await chrome.alarms.create(`${QUOTA_RETRY_PREFIX}${tabId}`,{when:Date.now()+30000});
      await record('quota-player-close-retry',{attempt:attempt+1,reason:'browser-dialog-or-tab-error'});
    } else {
      await forgetPendingQuotaClose(tabId);
      await record('quota-player-close-failed', {reason:'browser-dialog-or-tab-error'});
    }
    return false;
  }
}
async function stopForDisplayedLimit(state, data) {
  const date=todaySeoul();
  const usage=HunetSequence.quota(data,date);
  const key=courseToken(state.fingerprint);
  if (!usage || !key) return false;
  const blocks=await courseBlocks();
  if (!blocks[key]?.confirmed) {
    blocks[key]={date,reason:'daily-limit',confirmed:false,signal:'course-completion-count',observedAt:Date.now()};
    await chrome.storage.local.set({[COURSE_BLOCKS_KEY]:blocks});
  }
  await record('daily-count-reached',{count:usage.count,limit:usage.limit,reason:'current-course'});
  await finish(state,'과정 홈에서 오늘 '+usage.count+'/'+usage.limit+'차시 완료를 확인했습니다. 다음 차시는 내일 다시 확인합니다.',
    'stopped',false,'daily-limit');
  return true;
}

async function stopForDailyLimit(state, signal='site-notice', detectedPlayerTabId=null, fingerprint=state?.fingerprint) {
  if (!['site-notice','home-notice'].includes(signal)) {
    await record('quota-estimate-ignored',{reason:'not-explicit-notice'});
    return;
  }
  const key=courseToken(fingerprint);
  if (key) {
    const blocks=await courseBlocks();
    blocks[key]={date:todaySeoul(),reason:'daily-limit',confirmed:true,signal,observedAt:Date.now()};
    await chrome.storage.local.set({[COURSE_BLOCKS_KEY]:blocks});
    await record('daily-limit-block',{reason:'current-course',signal});
  } else {
    // Even a real alert on an unrelated, manually opened popup must not
    // accidentally block the course currently tracked in another tab.
    await record('quota-course-unresolved',{reason:'no-matching-course'});
  }
  if (LessonCore.active(state)) {
    await finish(state,'일일 학습 한도 안내가 감지되어 이 강좌의 자동 진행을 중지했습니다. 다른 강좌의 제한 여부는 별도로 확인해 주세요.',
      'stopped', detectedPlayerTabId === null);
  }
  if (Number.isInteger(detectedPlayerTabId)) await closeQuotaPlayer(detectedPlayerTabId);
}

const record = (code, facts = {}) => {
  logging = logging.then(async () => {
    const current = (await chrome.storage.local.get(LessonDiag.KEY))[LessonDiag.KEY] || [];
    current.push(LessonDiag.safeEvent(code, facts));
    await chrome.storage.local.set({[LessonDiag.KEY]:current.slice(-LessonDiag.MAX_EVENTS)});
  }).catch(() => {});
  return logging;
};
async function messageTab(tabId, message, documentId) {
  let timer;
  try {
    return await Promise.race([
      documentId ? chrome.tabs.sendMessage(tabId,message,{documentId}) : chrome.tabs.sendMessage(tabId,message),
      new Promise((_,reject) => {timer=setTimeout(() => reject(Error('페이지 응답 대기시간 초과')),MESSAGE_TIMEOUT);})
    ]);
  } finally {clearTimeout(timer);}
}
const isHome = url => !!LessonCore.homeRoute(url);
function sameHome(state,tab) {
  if (!state || !tab || tab.id!==state.homeTab) return false;
  const route=LessonCore.homeRoute(tab.url);
  if (route?.kind==='portal')
    return state.provider==='portal' && state.fingerprint===JSON.stringify(['gg',route.enrollment]);
  return route?.kind==='hunet' && state.provider!=='portal';
}
const isPlayer = url => !!LessonCore.playerInfo(url);
async function finish(state, message, phase='stopped', closeOnError=true, stopReason) {
  if (!state) return;
  const current=state.run?.players?.at(-1);
  if (current?.deadline && state.dueAt) current.deadline=Math.max(current.deadline,state.dueAt);
  state.phase=phase;state.message=message;state.dueAt=null;state.creditUntil=null;
  state.stopReason=stopReason ?? (phase==='done' ? 'timer-ended' : message==='사용자가 중지했습니다.' ? 'user': message.startsWith('일일 학습 한도') ? 'daily-limit':'error');
  await write(state);
  await record('finish', {phase, chapterNumber:state.queue[state.index]?.number, reason:state.stopReason});
  if (!['error','video','cleanup-blocked'].includes(state.stopReason))
    await chrome.alarms.clear(CLEANUP_WATCH);
  await chrome.alarms.clear(HEARTBEAT);
  await chrome.alarms.clear(DEADLINE);
  await chrome.action.setBadgeText({text:phase==='done'?'끝':'중지'});
  if (phase==='done' && !state.notificationSentAt) {
    state.notificationSentAt=Date.now();await write(state);
    const result=await notifyEnd(state);
    if (!result.ok) {state.message+='\nChrome/운영체제의 알림 설정을 확인해 주세요.';await write(state);}
  }
  if (state.mode!=='playback' && !state.run && !isNative(state) && (phase==='done' || (phase==='stopped'&&closeOnError)) && !state.closeAttempted) {
    state.closeAttempted=true;await write(state);
    try {
      const tabId=state.playerTab??state.previousPlayerTab;
      if (!Number.isInteger(tabId)||tabId===state.homeTab) return;
      const tab=await chrome.tabs.get(tabId);
      const info=LessonCore.playerInfo(tab.url);
      const chapters=[state.queue[state.index]?.chapter];
      if (state.playerTab==null) chapters.push(state.queue[state.index-1]?.chapter);
      if (info?.course===state.course && chapters.includes(info.chapter)) {
        await chrome.tabs.remove(tabId);state.playerClosed=true;
        await record('close-player',{result:'ok',chapterNumber:state.queue[state.index]?.number});
      }
    } catch {
      state.message+='\n학습창을 자동으로 닫지 못했습니다. 창 상태를 확인해 주세요.';
      await record('close-player',{result:'failed'});
    }
    await write(state);
  }
}
async function notifyEnd(state,test=false) {
  try {
    await chrome.notifications.create(test?'lesson-timer-test':'lesson-timer-finished',{
      type:'basic',iconUrl:chrome.runtime.getURL('notification.png'),
      title:test?'GG 차시 도우미 알림 테스트':state.courseEnd===false?'이번 학습 예약 종료':'마지막 차시 종료',
      message:test?'완료 시 이 알림이 표시됩니다. 소리는 운영체제 설정을 따릅니다.':`${state.title}\n${state.queue[state.index].number}차시 기준시간이 지났습니다. 과정 홈에서 실제 완료 여부를 확인하세요.`,
      requireInteraction:true,silent:false
    });return {ok:true};
  } catch {return {ok:false,error:'Chrome과 운영체제의 알림 허용을 확인해 주세요.'};}
}
async function fail(error) {
  await record('uncaught',{reason:'runtime-error'});
  const state=await read();
  if (LessonCore.active(state)) await finish(state,`중지: ${error.message||error}`);
}
async function pauseForLogin(state) {
  await record('login-required',{chapterNumber:state.queue[state.index].number,reason:'login-required'});
  await finish(state,'로그인 상태를 다시 확인한 뒤 감시를 이어갑니다.','stopped',false,'login-required');
}
function auxiliaryTab(tab) {
  try {
    const u=new URL(tab.pendingUrl||tab.url);
    if (!['https://edu.gg.go.kr','https://smartlearning.hunet.co.kr','https://study.hunet.co.kr'].includes(u.origin)) return false;
    return /^\/(?:front\/)?(?:survey|exam|evaluation|assessment|questionnaire|test)(?:\/|\.|$)/i.test(u.pathname) ||
      (u.pathname.toLowerCase()==='/hrd/front/ehrdaction.do' && u.searchParams.get('method')==='mobRecommPop');
  } catch {return false;}
}
function isNative(state) {
  return state?.provider==='portal' && (state.mode==='playback' || !!state.queue?.[state.index]?.native);
}

// A native button does not expose its player ID. Require a single fresh,
// directly opened child, and keep any returned identifiers local to the run.
function nativePlayer(state,tab) {
  if (!isNative(state) || !tab || tab.openerTabId!==state.homeTab ||
      !state.nativeChildren?.includes(tab.id) || auxiliaryTab(tab)) return null;
  const hunet=LessonCore.playerInfo(tab.url);
  if (hunet) {
    const row=state.queue[state.index];
    if (!row.native && !matchesCurrentLesson(state,hunet)) return null;
    if (state.course && state.course!==hunet.course) return null;
    if (/^\d{1,2}$/.test(hunet.chapter) && Number(hunet.chapter)!==state.queue[state.index].number) return null;
    if (state.nativeChapter && hunet.chapter!==state.nativeChapter) return null;
    return hunet;
  }
  try {
    const u=new URL(tab.url);
    if (!state.queue[state.index].native || state.nativeChapter || u.origin!=='https://edu.gg.go.kr' ||
        !u.pathname.startsWith('/study/') || isHome(tab.url) ||
        /login|survey|exam|quiz|notice|logout|popStartNew/i.test(u.pathname+' '+u.searchParams.get('method'))) return null;
    const ids=u.searchParams.getAll('atlcNo');
    if (ids.some(id=>JSON.stringify(['gg',id])!==state.fingerprint)) return null;
    for (const [key,value] of u.searchParams) {
      if (/^(?:chapter|lesson)[_-]?(?:no|number)$/i.test(key) &&
          (!/^\d+$/.test(value) || Number(value)!==state.queue[state.index].number)) return null;
    }
    return {portal:true};
  } catch {return null;}
}

async function openCurrent(state) {
  await switchReady;
  if (await sessionPending()) return pauseForLogin(state);
  if (masterOff) return finish(state,'전체 자동화를 종료했습니다.','stopped',false,'global-stop');
  const row=state.queue[state.index];
  state.mode=await LessonMode.read();
  state.observation=null;
  state.autoPlay=null;
  state.allowMuted=state.mode==='playback' && await LessonMode.readMuted();
  state.clipStartedAt=null;
  state.content=null;
  state.playHealth=null;
  state.retryMedia=null;
  const transitioning=state.index>0;
  state.creditUntil=null;
  state.awaitingClose=false;
  state.portalEnd=null;
  state.nativeChildren=[];
  state.nativeChapter=null;
  if (isNative(state) || state.run?.sequential) {
    const tabs=await chrome.tabs.query({});
    if (tabs.some(tab=>!auxiliaryTab(tab) && (isPlayer(tab.pendingUrl||tab.url) ||
        (tab.openerTabId===state.homeTab && (isNative(state) || !tab.url || tab.url==='about:blank'))))) {
      await finish(state,'이미 열려 있는 강의창이 있습니다. 창에서 재생을 확인하세요. 강의창을 닫은 뒤 과정 홈에서 진도를 확인하고 수동 시작을 눌러 주세요.','stopped',false,'existing-window');
      return;
    }
  }
  if (state.run) state.launchTag=crypto.randomUUID().replaceAll('-','');
  state.phase='opening';state.openedAt=Date.now();
  state.transition=transitioning ? {checks:0, waitSeconds:60, recheckIntervalSeconds:30, maxChecks:TRANSITION_RECHECKS} : null;
  state.dueAt=state.openedAt+(transitioning ? TRANSITION_WAIT_MS : OPEN_TIMEOUT);
  state.lastBeat=Date.now();state.createdTabIds=[];state.playerCheckFailures=0;
  state.previousPlayerTab=state.playerTab;state.previousPlayerDocument=state.playerDocument;
  state.previousPlayerToken=state.playerToken;
  state.playerTab=null;state.playerDocument=null;state.playerToken=null;state.playerSignal=null;
  state.playerVerifiedAt=null;
  await write(state);await record('open-request',{phase:'opening',chapterNumber:row.number});
  await chrome.alarms.create(DEADLINE,{when:state.dueAt});
  let reply;
  try {
    if (masterOff) return finish(state,'전체 자동화를 종료했습니다.','stopped',false,'global-stop');
    reply=await messageTab(state.homeTab,{type:'OPEN_LESSON',launchTag:state.launchTag,limitByCount:!!state.run?.sequential,nonce:state.nonce,fingerprint:state.fingerprint,row});
  } catch {
    await record('open-no-ack',{reason:'home-reloading'});
    // The page may have reloaded while handling its click. Never click twice.
    return;
  }
  if (!reply?.ok) {
    if (reply?.reason==='daily-count') {
      const fresh=await messageTab(state.homeTab,{type:'SCAN_LESSONS',readOnly:true});
      if (fresh?.ok && fresh.data.fingerprint===state.fingerprint && await stopForDisplayedLimit(state,fresh.data)) return;
      return finish(state,'과정 홈의 일일 학습 가능 수를 다시 확인해 주세요.','stopped',false,'check-completion');
    }
    if (reply?.reason === 'daily-limit') {await stopForDailyLimit(state,'home-notice',null,state.fingerprint);return;}
    if (reply?.reason === 'login-required') {await pauseForLogin(state);return;}
    await record('open-rejected',{reason:'home-validation'});
    throw Error(reply?.error||'과정 홈과 연결할 수 없습니다.');
  }
  await record('open-ack',{result:'ok',chapterNumber:row.number,signal:row.actionKind||'verified'});
  await chrome.action.setBadgeText({text:String(row.number)});
}
async function start(message,sender) {
  if (!isHome(sender.url)||sender.frameId!==0) throw Error('지원하는 과정 홈에서 시작해 주세요.');
  if (LessonCore.active(await read())) throw Error('이미 실행 중입니다. 먼저 중지해 주세요.');
  const snapshot=await messageTab(sender.tab.id,{type:'SCAN_LESSONS'});
  if (!snapshot?.ok||snapshot.nonce!==message.nonce) throw Error(snapshot?.error||'과정 홈을 다시 확인해 주세요.');
  const route=LessonCore.homeRoute(sender.url);
  if (route.kind==='portal' && snapshot.data.fingerprint!==JSON.stringify(['gg',route.enrollment]))
    throw Error('강좌가 변경되었습니다. 현재 과정 홈을 확인해 주세요.');
  if (await currentDailyBlock(snapshot.data.fingerprint)) throw Error('이 강좌에 오늘 학습 제한 안내가 표시되어 자동 진행을 중단했습니다. 해당 강좌의 학습 가능 여부를 확인해 주세요.');
  const chosen=snapshot.data.rows.find(r=>r.number===message.startNumber&&!r.complete&&!r.unsupported);
  if (!message.manual && chosen !== snapshot.data.rows.find(row=>!row.complete))
    throw Error('차시 진도가 변경되었습니다. 과정 홈을 새로고침해 주세요.');
  if (!chosen) throw Error('미완료 차시를 선택해 주세요.');
  if (chosen.manualOnly && message.manual!==true) throw Error('실행 방식을 확인하려면 수동 시작을 눌러 주세요.');
  if (snapshot.data.dailyQuotaNotice) {
    await stopForDailyLimit(null,'home-notice',null,snapshot.data.fingerprint);
    throw Error('일일 학습 한도 안내가 감지되어 오늘은 자동 실행하지 않습니다.');
  }
  const remaining=snapshot.data.rows.filter(r=>!r.complete&&r.number>=chosen.number);
  const unsupportedIndex=remaining.findIndex((row,i)=>row.unsupported || (i>0 && row.manualOnly));
  const queue=unsupportedIndex<0 ? remaining : remaining.slice(0,unsupportedIndex);
  if (!queue.length||queue.some(r=>!Number.isInteger(r.seconds)||r.seconds<=0)) throw Error('학습기준시간이 유효하지 않습니다.');
  const state={phase:'opening',title:snapshot.data.title,fingerprint:snapshot.data.fingerprint,
    homeTab:sender.tab.id,provider:route.kind,nonce:snapshot.nonce,queue,courseEnd:queue.at(-1).number===snapshot.data.rows.at(-1).number,
    blockedChapterNumber:unsupportedIndex<0 ? null : remaining[unsupportedIndex].number,
    index:0,lastBeat:Date.now()};
  if (route.kind==='hunet') {
    state.run={...PlayerSession.create(),sequential:true};
    if (HunetSequence.quota(snapshot.data,todaySeoul()) && await stopForDisplayedLimit(state,snapshot.data)) return;
  }
  if (snapshot.data.dailyLimit && snapshot.data.completedToday >= snapshot.data.dailyLimit) {
    await record('quota-estimate-ignored',{
      reason:'course-list-count-only',limit:snapshot.data.dailyLimit,count:snapshot.data.completedToday
    });
  }
  await write(state);await record('start',{chapterNumber:chosen.number,count:queue.length});
  await chrome.alarms.create(HEARTBEAT,{periodInMinutes:0.5});
  await openCurrent(state);
}
function acceptedTab(state,tab) {
  if (!tab||tab.id===state.homeTab) return false;
  if (state.provider==="portal") return tab.openerTabId===state.homeTab || tab.id===state.previousPlayerTab;
  return tab.openerTabId===state.homeTab ||
    state.createdTabIds?.includes(tab.id) || tab.id===state.previousPlayerTab;
}
function matchesCurrentLesson(state, info) {
  const row=state.queue[state.index];
  const course=state.course || row.course;
  return !!info && info.chapter===row.chapter && (!course || course===info.course);
}
async function attachPlayer(state,tab,documentId,documentToken,signal,launchTag) {
  const native=isNative(state);
  const info=native ? nativePlayer(state,tab) : LessonCore.playerInfo(tab.url);
  if (native) {
    if (!info || !documentToken || (info.portal ? signal!=='portal-video' :
        !['media','known-frame','matching-frame','player-controls'].includes(signal))) return false;
    const children=(await chrome.tabs.query({})).filter(t=>t.openerTabId===state.homeTab && !auxiliaryTab(t));
    if (children.length!==1 || children[0].id!==tab.id || children[0].url!==tab.url) return false;
    state.nativeChapter=info.chapter||null;
  } else if (!matchesCurrentLesson(state,info)||!acceptedTab(state,tab)) return false;
  const row=state.queue[state.index];
  // A confirmed template is reusable only in this run, after a
  // real player has attached. Never persist site code or parameters.
  if (native && row.shape)
    state.confirmedTemplate={kind:row.actionKind,shape:row.shape};
  if (tab.id===state.previousPlayerTab &&
      (documentId && documentId===state.previousPlayerDocument ||
        documentToken && documentToken===state.previousPlayerToken)) return false;
  if (info.course) state.course=info.course;
  state.phase='waiting';state.playerTab=tab.id;
  if (state.transition) {await record('transition-confirmed',{chapterNumber:row.number,result:'ok',attempt:state.transition.checks});state.transition=null;}
  state.playerDocument=documentId||null;state.playerToken=documentToken||null;state.playerSignal=signal;
  if (state.run) PlayerSession.attach(state,tab,launchTag);
  state.startedAt=Date.now();state.lastBeat=Date.now();
  state.playerVerifiedAt=state.startedAt;
  if (state.mode==='playback') {
    state.dueAt=null;
    await chrome.alarms.clear(CLEANUP_WATCH);
    await chrome.alarms.clear(DEADLINE);
    await write(state);
    await chrome.alarms.create(DEADLINE,{when:Date.now()+1000});
  } else {
    state.dueAt=EndPolicy.deadline(state.startedAt,row.seconds);
    await armCleanup(state);
    await write(state);await chrome.alarms.create(DEADLINE,{when:state.dueAt});
  }
  if (state.run && !state.run.sequential && state.index>0) await Settlement.tidyPrevious(state);
  await record('player-attached',{chapterNumber:row.number,...LessonDiag.tabPath(tab.url),signal});
  return true;
}
async function playerReady(message,sender) {
  const state=await read();
  if (!LessonCore.active(state)||!isPlayer(sender.url)||sender.frameId!==0) return;
  if (state.phase!=='opening') return;
  if (!await attachPlayer(state,sender.tab,sender.documentId,message.documentToken,message.signal||'ready',message.launchTag)) {
    await record('player-not-matched',{reason:'course-or-tab-mismatch'});
  }
}
async function recoverOpeningPlayer(state) {
  if (state.phase!=='opening') return;
  const candidates=(await chrome.tabs.query({})).filter(tab=>{
    const info=LessonCore.playerInfo(tab.url);
    return isNative(state) ? !!nativePlayer(state,tab) : matchesCurrentLesson(state,info) && acceptedTab(state,tab);
  });
  if (candidates.length!==1) {
    if (candidates.length>1) await record('candidate-ambiguous',{count:candidates.length});
    return;
  }
  const tab=candidates[0];
  try {
    let doc;
    if (state.run?.sequential && chrome.webNavigation) {
      try {doc=(await chrome.webNavigation.getFrame({tabId:tab.id,frameId:0}))?.documentId;} catch {}
    }
    const check=await messageTab(tab.id,{type:'CHECK_PLAYER'},doc);
    if (check?.signal==='login') {
      await pauseForLogin(state);
    } else if (check?.ok && await attachPlayer(state,tab,doc,check.documentToken,check.signal||'recovered',check.launchTag)) {
      await record('player-recovered',{result:'ok'});
    } else await record('player-pending',{reason:check?.signal||'media-not-ready'});
  } catch {await record('player-check-unavailable',{reason:'content-script-missing'});}
}
async function checkAlarm() {
  await switchReady;
  if (masterOff) return;
  const state=await read();if (!LessonCore.active(state)) return;
  if (HunetSequence.active(state)) return HunetSequence.resume(state);
  if (Settlement.active(state)) return Settlement.resume(state);
  const now=Date.now();
  const wake=LessonRecovery.wake(state,now);
  if (wake==='stop') return finish(state,'절전 또는 긴 실행 지연이 감지되어 중지했습니다.','stopped',false);
  if (wake==='verify') {
    await write(state);
    if (state.dueAt) await chrome.alarms.create(DEADLINE,{when:state.dueAt});
    await record('resume-check',{reason:'unobserved-time-excluded'});
  }
  if (state.creditUntil) return afterNativeClose(state);
  let home;
  try {home=await messageTab(state.homeTab,{type:'SCAN_LESSONS'});} catch {}
  if (home?.reason==='login-required') return pauseForLogin(state);
  if (['exam','survey'].includes(home?.reason) && state.phase==='opening')
    return finish(state,home.error,'stopped',false,home.reason);
  if (!home?.ok) {
    state.homeUnavailableSince??=now;state.lastBeat=now;
    await record('home-unavailable',{reason:'scan-no-response',phase:state.phase});
    if (state.phase==='waiting' && (state.mode==='playback' || state.run?.sequential && state.run.players.at(-1)?.owned)) {
      state.observation=null;
      state.playerVerifiedAt??=now;
      state.playerCheckFailures=(state.playerCheckFailures||0)+1;
      state.message='과정 홈 응답 대기 · 자동 재검사 중';
      await write(state);
      return;
    }
    if (state.phase==='opening'?now>=state.dueAt:now-state.homeUnavailableSince>=HOME_RECONNECT_TIMEOUT)
      return finish(state,'과정 홈 응답을 확인하지 못했습니다. 로그인 또는 열린 팝업을 확인해 주세요.');
    await write(state);return;
  }
  if (home.data.fingerprint!==state.fingerprint) {
    await record('home-changed',{reason:'fingerprint-diff'});
    return finish(state,'다른 과정 또는 변경된 차시 목록이 감지되어 중지했습니다.');
  }
  state.nonce=home.nonce;state.homeUnavailableSince=null;
  if (home.data.dailyQuotaNotice) {
    await stopForDailyLimit(state,'home-notice',null,state.fingerprint);
    return;
  }
  if (state.run) {
    PlayerSession.observe(state,home);
    if (wake==='verify' && state.run.allComplete) {
      // Do not count sleep as study or start another lesson after site completion.
      return finish(state,'절전 복귀 후 진도 완료가 확인됐습니다. 열려 있는 창을 확인해 주세요.','stopped',false,'check-completion');
    }
  }
  if (state.phase==='opening') await recoverOpeningPlayer(state);
  if (!LessonCore.active(state)) return;
  let check,player;
  if (state.phase==='waiting') {
    try {
      player=await chrome.tabs.get(state.playerTab);
      const info=LessonCore.playerInfo(player.url);
      if (isNative(state) ? nativePlayer(state,player) : matchesCurrentLesson(state,info)) {
        check=await messageTab(state.playerTab,{type:'CHECK_PLAYER'});
      }
    } catch {}
    if (check?.signal==='login') return pauseForLogin(state);
    if (check?.documentToken && check.documentToken!==state.playerToken && state.content?.pending) {
      check=await ContentSequence.reconnect(state,player,check,Date.now()) || check;
    }
    const valid=(check?.ok || PlayerSession.samePlayerShell(state,check) ||
      (state.mode==='playback' && state.content?.moves && ContentSequence.documentPage(check))) && (!state.playerToken || !!check.documentToken) &&
      (!(isNative(state) || state.mode==='playback') || state.playerToken===check.documentToken);
    if (!valid) {
      state.observation=null;
      state.playerVerifiedAt??=state.lastBeat;
      state.playerCheckFailures=(state.playerCheckFailures||0)+1;
      state.lastBeat=now;
      await write(state);
      const pending=state.mode==='playback' && state.content?.pending;
      let reason=check?.signal||'probe-failed';
      if (pending) {
        if (check?.documentToken && check.documentToken!==state.playerToken) reason='document-mismatch';
        else if (player && !isNative(state) && !matchesCurrentLesson(state,LessonCore.playerInfo(player.url)))
          reason='lesson-route-mismatch';
        if (!masterOff && now-pending.at<30000 && state.playerCheckFailures<=5) {
          const delay=[2000,3000,5000,8000,10000][state.playerCheckFailures-1];
          await chrome.alarms.create(DEADLINE,{when:Date.now()+delay});
        }
      }
      await record('player-check-failed',{attempt:state.playerCheckFailures,reason});
      if (state.playerCheckFailures>=PLAYER_CHECK_RETRIES && (state.mode==='playback' ||
          state.run?.sequential && state.run.players.at(-1)?.owned)) {
        const tabs=await chrome.tabs.query({});
        if (!tabs.some(tab=>tab.id===state.playerTab)) return isNative(state)?afterNativeClose(state):HunetSequence.settle(state);
        state.message='강의창 응답 대기 · 연결을 자동으로 다시 확인합니다.';
        await write(state);
        return;
      }
      if (state.playerCheckFailures>=PLAYER_CHECK_RETRIES)
        return finish(state,'강의 화면을 연속으로 확인하지 못했습니다. 진단 파일을 저장해 주세요.','stopped',false,'video');
      return;
    }
    const verifiedAt=Date.now();
    const documentChanged=!!state.playerToken && check.documentToken!==state.playerToken;
    if (state.mode==='playback') {
      await ContentSequence.observe(state,player,check,verifiedAt);
      await MediaController.observe(state,player,check,verifiedAt);
      await PlaybackRecovery.observe(state,player,check,verifiedAt);
      state.observation=EndPolicy.observe(state,check,verifiedAt);
      if (!state.observation.final) {
        state.awaitingClose=false;
        state.portalEnd=null;
        if (state.observation.since!=null)
          await chrome.alarms.create(DEADLINE,{when:state.observation.since+8000});
      }
    } else if (state.playerCheckFailures || documentChanged) {
      state.dueAt+=Math.max(0,verifiedAt-(state.playerVerifiedAt ?? state.lastBeat));
      if (documentChanged) {
        state.playerDocument=null;
        await record('player-document-changed',{reason:'verified-same-lesson'});
      }
      await chrome.alarms.create(DEADLINE,{when:state.dueAt});
      await record('player-reconnected',{result:'ok'});
    }
    state.playerToken=check.documentToken||state.playerToken;
    state.playerSignal=check.signal;
    state.playerVerifiedAt=verifiedAt;
    state.playerCheckFailures=0;
    if (state.run && !state.run.sequential && state.index>0) {
      await Settlement.tidyPrevious(state);
      if (!LessonCore.active(state)) return;
    }
  }
  state.lastBeat=now;
  await write(state);
  if (state.phase==='opening') {
    if (now<state.dueAt) return;
    if (state.transition) {
      state.transition.checks+=1;
      await record('transition-recheck',{
        chapterNumber:state.queue[state.index].number,
        attempt:state.transition.checks,
        ageSeconds:Math.round((now-state.openedAt)/1000),
        result:'player-not-confirmed'
      });
      if (state.transition.checks < TRANSITION_RECHECKS) {
        state.dueAt=now+TRANSITION_RECHECK_INTERVAL_MS;
        await write(state);
        await chrome.alarms.create(DEADLINE,{when:state.dueAt});
        return;
      }
      return finish(state,'다음 차시 강의창을 60초 대기 및 2회 재확인한 후에도 확인하지 못했습니다. 강의창을 정리하고 진단 파일을 저장해 주세요.');
    }
    await record('player-open-timeout',{ageSeconds:Math.round((now-state.openedAt)/1000)});
    return finish(state,'첫 차시 강의창을 2분 동안 확인하지 못했습니다. 팝업 차단·강의 유형을 확인하고 진단 파일을 저장해 주세요.',
      'stopped',true,state.nativeChildren?.length?'video':'error');
  }
  if (masterOff || !EndPolicy.eligible(state,now)) return;
  if (isNative(state)) return PortalEnd.handle(state,home,check);
  if (state.run?.sequential) return HunetSequence.begin(state,check);
  if (state.run) {
    const p=state.run.players.at(-1);
    if (!p || p.tab!==state.playerTab || p.index!==state.index) throw Error('실행 창 기록을 확인할 수 없습니다.');
    p.elapsed=true;
  }
  await record('timer-elapsed',{chapterNumber:state.queue[state.index].number});
  if (!state.run && state.index+1>=state.queue.length && state.blockedChapterNumber) {
    await record('lesson-format-unknown',{chapterNumber:state.blockedChapterNumber});
    return finish(state,`${state.blockedChapterNumber}차시의 버튼 또는 기준시간을 확인할 수 없습니다. 과정 홈에서 해당 차시를 확인해 주세요.`,'stopped',false,'lesson-format-unknown');
  }
  if (state.run && state.index+1>=state.queue.length) return Settlement.begin(state);
  if (state.index+1>=state.queue.length) return finish(state,
    state.courseEnd===false?'이번 타이머 예약이 끝났습니다. 실제 학습 완료 여부는 과정 홈에서 확인해 주세요.':'마지막 차시의 예약 시간이 지났습니다. 실제 수료 여부는 과정 홈에서 확인해 주세요.','done');
  state.index+=1;await openCurrent(state);
}
// Prefer the requesting panel or focused home. A toolbar popup on the
// learning list can still show the sole open home in a separate window.
async function homeContext(sender) {
  let home;
  if (sender?.tab && isHome(sender.url)) home=sender.tab;
  else {
    const homes=(await chrome.tabs.query({})).filter(t=>isHome(t.url));
    if (!homes.length) return null;
    if (homes.length===1) home=homes[0];
    else {
      const [active]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
      home=homes.find(tab=>tab.id===active?.id);
      if (!home) return {ambiguous:true};
    }
  }
  try {
    const data=await messageTab(home.id,{type:'HOME_CONTEXT'});
    if (data?.summary) return {tabId:home.id,...data};
  } catch {}
  return {tabId:home.id,summary:'과정 홈 연결 대기',detail:'사이트 접근 권한을 확인하고 과정 홈을 새로고침해 주세요.'};
}
async function popupStatus(sender) {
  await switchReady;
  if (masterOff) return {masterOff:true,detail:'학습 매니저에서 감시 주기를 선택하면 재개합니다.'};
  const home=await homeContext(sender);
  const state=await read();
  const running=LessonCore.active(state);
  const same=home?.fingerprint && state?.fingerprint===home.fingerprint;
  if (home?.ambiguous) return {detail:'여러 과정 홈이 열려 있습니다. 확인할 과정의 패널을 열어 주세요.'};
  if (home) return {
    mode:running && same ? state.mode : null,
    detail:home.summary+'\n'+(running && !same ? '다른 강좌에서 차시 도우미가 실행 중입니다.' : home.detail),
    stopKey:running && same ? state.fingerprint : null
  };
  return running ? {mode:state.mode,detail:'현재 학습\n'+LessonCore.describe(state),stopKey:state.fingerprint}
    : {detail:'학습목록에서 강좌를 열어 주세요. 과정 홈에서 자동 시작을 확인합니다.'};
}
async function diagnosticReport(home=null) {
  await logging;
  const last=await read();
  const state=home && (!home.fingerprint || home.fingerprint!==last?.fingerprint) ? null : last;
  const liveSession=state?.run ? await HunetSequence.refresh(state) : false;
  const events=(await chrome.storage.local.get(LessonDiag.KEY))[LessonDiag.KEY]||[];
  const dailyBlock=await currentDailyBlock(home ? home.fingerprint : state?.fingerprint);
  const blockedCourseCount=Object.keys(await courseBlocks()).length;
  const report={
    schema:'lesson-timer-diagnostics-v2',
    generatedAt:new Date().toISOString(),
    extensionVersion:chrome.runtime.getManifest().version,
    note:'Full URLs/query parameters, account and course identifiers, cookies, passwords, page text, and video data are intentionally excluded.',
    state:LessonDiag.stateSummary(state),
    session:PlayerSession.summary(state?.run),
    sessionProgressSource:state?.run ? (liveSession?'live-home':'last-snapshot') : null,
    dailyBlocked:!!dailyBlock,
    blockScope:'current-course',
    blockedCourseCount,
    dailyBlock:dailyBlock ? {
      date:dailyBlock.date,confirmed:dailyBlock.confirmed,signal:dailyBlock.signal,
      observedAt:new Date(dailyBlock.observedAt).toISOString()
    } : null,
    localDate:todaySeoul(),
    tabs:{},
    probes:{},
    events:events.slice(-LessonDiag.MAX_EVENTS)
  };
  let homeTab=home?.tabId ?? state?.homeTab;
  if (!Number.isInteger(homeTab)) {
    try {
      const tabs=await chrome.tabs.query({});
      const homes=tabs.filter(tab=>isHome(tab.url));
      report.visibleLearningTabs={homeCount:homes.length,playerCount:tabs.filter(tab=>isPlayer(tab.url)).length};
      if (homes.length===1) homeTab=homes[0].id;
    } catch {}
  }
  for (const [key,tabId] of [['home',homeTab],['player',state?.playerTab]]) {
    if (!Number.isInteger(tabId)) continue;
    try {
      const tab=await chrome.tabs.get(tabId);
      report.tabs[key]=LessonDiag.tabPath(tab.url);
      try {
        const d=await messageTab(tabId,{type:key==='home'?'DIAG_HOME':'DIAG_PLAYER'});
        if (d) report.probes[key]=key==='home' ? {
          provider:['portal','hunet'].includes(d.provider)?d.provider:'unknown',
          structuralCount:Number.isInteger(d.structuralCount)?d.structuralCount:0,
          manualOnlyCount:Number.isInteger(d.manualOnlyCount)?d.manualOnlyCount:0,
          nativeButtonCount:Number.isInteger(d.nativeButtonCount)?d.nativeButtonCount:0,
          unknownLaunchCount:Number.isInteger(d.unknownLaunchCount)?d.unknownLaunchCount:0,
          frameCount:Number.isInteger(d.frameCount)?d.frameCount:0,
          scanOk:!!d.scanOk,rowCount:d.rowCount||0,buttonCount:d.buttonCount||0,
          visibleButtonCount:d.visibleButtonCount||0,
          dailyLimit:Number.isInteger(d.dailyLimit)?d.dailyLimit:null,
          completedToday:Number.isInteger(d.completedToday)?d.completedToday:null,
          visibleQuotaNotice:!!d.visibleQuotaNotice,
          loginNotice:!!d.loginNotice,
          unsupportedCount:Number.isInteger(d.unsupportedCount)?d.unsupportedCount:0
        } : {
          ok:!!d.ok,signal:d.signal,mediaCount:d.mediaCount||0,frameCount:d.frameCount||0,
          sameDocument:!!state?.playerToken && d.documentToken===state.playerToken,
          sameLesson:!!state?.queue?.[state.index] && !isNative(state) ?
            matchesCurrentLesson(state,LessonCore.playerInfo(tab.url)) : null,
          navigation:LessonDiag.navigation(d.navigation),
          playback:PortalEnd.snapshot(d)||PlayerSession.playback(d)
        };
      } catch {report.probes[key]={message:'script-not-responding'};}
    } catch {report.tabs[key]={error:'tab-unavailable'};}
  }
  if (isNative(state)) {
    report.portalLaunch={childCount:state.nativeChildren?.length||0,
      awaitingClose:!!state.awaitingClose,creditPending:!!state.creditUntil,endCheck:state.portalEnd||null};
    try {
      const children=(await chrome.tabs.query({})).filter(t=>state.nativeChildren?.includes(t.id));
      if (children.length===1 && nativePlayer(state,children[0]) && !report.probes.player) {
        try {
          const d=await messageTab(children[0].id,{type:'DIAG_PLAYER'});
          report.probes.candidate={ok:!!d.ok,frameCount:d.frameCount||0,mediaCount:d.mediaCount||0,
            signal:['dialog','login','player-not-found','portal-video','media','known-frame','visible-frame','matching-frame','player-controls'].includes(d.signal)?d.signal:'unknown'};
        } catch {report.probes.candidate={message:'script-not-responding'};}
      }
      report.portalLaunch.children=children.slice(0,4).map(t=>({
        ...LessonDiag.tabPath(t.url),eligible:!!nativePlayer(state,t),loaded:t.status==='complete'
      }));
    } catch {}
  }
  if (state?.phase==='opening') {
    try {
      const tabs=await chrome.tabs.query({});
      report.openingCandidates=tabs.filter(t=>LessonCore.playerInfo(t.url)).map(t=>({
        ...LessonDiag.tabPath(t.url),
        openedByHome:t.openerTabId===state.homeTab,
        createdInSession:state.createdTabIds?.includes(t.id)||false
      })).slice(0,12);
    } catch {}
  }
  return report;
}
async function downloadDiagnostics(sender) {
  const report=await diagnosticReport(await homeContext(sender));
  const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/T/,'-').slice(0,15);
  const filename=`lesson-timer-diagnostics-${stamp}.json`;
  const data='data:application/json;charset=utf-8,'+encodeURIComponent(JSON.stringify(report,null,2));
  await chrome.downloads.download({url:data,filename,saveAs:true,conflictAction:'uniquify'});
  await record('diagnostic-export',{result:'ok'});
  return {ok:true,filename};
}
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if (message?.type==='POPUP_STATUS') {
    popupStatus(sender).then(respond,()=>respond({detail:'과정 홈 연결을 확인해 주세요.'}));
    return true;
  }
  if (message.type==='MEDIA_CHANGED') {
    if (sender.frameId!==0 || !sender.tab) return;
    enqueue(async()=>{
      const s=await read();
      if (!masterOff && s?.mode==='playback' && s.phase==='waiting' && s.playerTab===sender.tab.id &&
          (!s.playerDocument || s.playerDocument===sender.documentId)) await checkAlarm();
    }).then(()=>respond({ok:true}),()=>respond({ok:false}));
    return true;
  }
  if (!['SKIP','RECOVER_HOME','RECHECK_CREDIT','PORTAL_PLAYER_LOADED','START','STOP','STATUS','PLAYER_READY','PLAYER_PROBE','DAILY_LIMIT_NOTICE','FATAL_LESSON_NOTICE','LOGIN_NOTICE','TEST_NOTIFICATION','DOWNLOAD_DIAGNOSTICS'].includes(message?.type)) return;
  if (message.type==='TEST_NOTIFICATION') {notifyEnd(null,true).then(respond);return true;}
  if (message.type==='STATUS') {
    read().then(async state=>{
      const fingerprint=message.fingerprint;
      const block=await currentDailyBlock(fingerprint);
      // Preserve the single running timer lock, but never expose an old
      // stopped course as the current course's status.
      const relevant=LessonCore.active(state) || (state?.fingerprint===fingerprint &&
        (!state?.run || state.homeTab===sender.tab?.id || state.stopReason==='user'));
      // A stop belongs to the current home document. Reloads scan fresh progress.
      const previousStop=state?.phase==='stopped' && message.nonce && message.nonce!==state.nonce;
      const visible=relevant && !previousStop ? state : null;
      await switchReady;
      respond({ok:true,masterOff,state:visible,dailyBlocked:!!block,dailyBlockSource:block?.signal||null});
    }).catch(error=>respond({ok:false,error:error.message}));
    return true;
  }
  if (message.type==='DOWNLOAD_DIAGNOSTICS') {
    downloadDiagnostics(sender).then(respond,()=>respond({ok:false,error:'진단 파일 저장에 실패했습니다. Chrome의 다운로드 권한과 저장 위치를 확인해 주세요.'}));
    return true;
  }
  enqueue(async()=>{
    await switchReady;
    if (masterOff && ['START','RECOVER_HOME','RECHECK_CREDIT'].includes(message.type))
      return {ok:false,error:'전체 자동화가 종료되어 있습니다.'};
    if (message.type==='SKIP') {
      const current=await read();
      if (LessonCore.active(current) && current.fingerprint===message.fingerprint &&
          (!sender.tab || sameHome(current,sender.tab) && sender.frameId===0) &&
          (!message.nonce || message.nonce===current.nonce))
        await releaseCurrent(current,'skipped');
      return {ok:true,state:await read()};
    }
    if (message.type==='RECOVER_HOME') {
      if (await sessionPending() || masterOff) return {ok:false};
      return reserveHomeRecovery(message,sender);
    }
    if (message.type==='RECHECK_CREDIT') {
      const state=await read();
      if (sender.frameId!==0 || !sameHome(state,sender.tab)) return {ok:true};
      if (state?.phase==='verifying' && HunetSequence.active(state) && Date.now()>=state.run.nextAt)
        await HunetSequence.resume(state);
      if (state?.phase==='waiting' && state.creditUntil && Date.now()>=state.nextCreditCheck)
        await afterNativeClose(state);
      return {ok:true};
    }
    if (message.type==='START') await start(message,sender);
    if (message.type==='STOP') {
      const current=await read();
      if (LessonCore.active(current) && message.fingerprint===current.fingerprint)
        await finish(current,'사용자가 중지했습니다.','stopped',false);
    }
    if (message.type==='PORTAL_PLAYER_LOADED' && sender.frameId===0) {
      const s=await read();
      if (s?.phase==='opening' && nativePlayer(s,sender.tab)) await recoverOpeningPlayer(s);
      return {ok:true};
    }
    if (message.type==='PLAYER_READY') await playerReady(message,sender);
    if (message.type==='LOGIN_NOTICE') {
      const state=await read();
      const tab=sender.tab;
      if (LessonCore.active(state) && tab &&
          (sameHome(state,tab) || nativePlayer(state,tab) ||
           (tab.id===state.playerTab || acceptedTab(state,tab)) && matchesCurrentLesson(state,LessonCore.playerInfo(tab.url)))) {
        await pauseForLogin(state);
      }
    }
    if (message.type==='DAILY_LIMIT_NOTICE' || message.type==='FATAL_LESSON_NOTICE') {
      const s=await read();
      const tab=sender.tab;
      const player=tab && LessonCore.playerInfo(tab.url);
      const expected=s?.queue?.[s.index];
      const matchesPlayer=!!nativePlayer(s,tab) || !!player && !!expected && player.chapter===expected.chapter &&
        (!s.course || player.course===s.course) && (tab.id===s.playerTab || acceptedTab(s,tab));
      const matchesHome=sameHome(s,tab);
      if (message.type==='DAILY_LIMIT_NOTICE') {
        // Native quota alerts can arrive AFTER a timer finished, while the
        // next lecture was opened manually or by a different extension.
        // Restrict the independent close path to explicit native alerts in
        // verified lecture popups; never close a course home or a list.
        const verifiedPlayer = message.source==='native-dialog' &&
          await verifiedQuotaPlayer(tab,s);
        const acceptedRunningNotice=LessonCore.active(s) && (matchesPlayer || matchesHome);
        if (verifiedPlayer || acceptedRunningNotice) {
          await record('quota-notice',{
            signal:message.source==='native-dialog'?'native-dialog':'visible-dialog',
            result:'matched',tabKind:verifiedPlayer?'player':matchesHome?'home':'player'
          });
          // A notice from another lecture must not terminate the current run.
          const belongsToRun=matchesPlayer || matchesHome;
          const sameKnownCourse=!!player && !!s?.course && player.course===s.course;
          const scopedFingerprint=(belongsToRun || sameKnownCourse) ? s?.fingerprint : null;
          await stopForDailyLimit(belongsToRun ? s : null,'site-notice',verifiedPlayer ? tab.id : null,scopedFingerprint);
        } else await record('quota-notice-ignored',{reason:'unverified-tab'});
      } else if (LessonCore.active(s) && matchesPlayer) {
        await record('player-fatal-notice',{signal:'visible-dialog',result:'matched'});
        await finish(s,'강의창에 복구 불가능한 재생 오류 안내가 감지되어 중지했습니다. 진단 파일을 저장하고 강의 상태를 확인해 주세요.');
      }
    }
    if (message.type==='PLAYER_PROBE' && isPlayer(sender.url)) {
      const s=await read();
      if (s?.phase==='opening') await record('player-probe',{reason:'waiting-media',signal:message.signal, count:message.frameCount||0});
    }
    return {ok:true,state:await read()};
  }).then(respond,async error=>{
    if (message.type!=='START'||!/이미 실행 중/.test(error.message)) await fail(error);
    respond({ok:false,error:error.message});
  });return true;
});
chrome.alarms.onAlarm.addListener(alarm=>{
  if (alarm.name===CLEANUP_WATCH) return enqueue(cleanupWatch).catch(()=>record('close-player',{result:'watch-retry'}));
  if ([HEARTBEAT,DEADLINE].includes(alarm.name)) enqueue(checkAlarm).catch(fail);
  else if (alarm.name.startsWith(QUOTA_RETRY_PREFIX)) enqueue(async()=>{
    const tabId=Number(alarm.name.slice(QUOTA_RETRY_PREFIX.length));
    if (!Number.isInteger(tabId)) return;
    const pending=(await chrome.storage.session.get(QUOTA_RETRY_KEY))[QUOTA_RETRY_KEY]||{};
    if (pending[tabId]) await closeQuotaPlayer(tabId,pending[tabId],pending[tabId].attempt);
  }).catch(fail);
});
chrome.tabs.onCreated.addListener(tab=>enqueue(async()=>{
  const state=await read();
  if (!state||state.phase!=='opening'||tab.id===state.homeTab) return;
  if (isNative(state) && tab.openerTabId===state.homeTab && !auxiliaryTab(tab) && state.nativeChildren.length<8) {
    state.nativeChildren.push(tab.id);
    await write(state);
  }
  if (!Array.isArray(state.createdTabIds)) state.createdTabIds=[];
  if (state.createdTabIds.length<16) {
    state.createdTabIds.push(tab.id);await write(state);
    await record('tab-created',{reason:tab.openerTabId===state.homeTab?'from-home':'unverified-opener'});
  }
}).catch(()=>{}));
async function afterNativeClose(state) {
  const row=state.queue[state.index];
  const now=Date.now();
  const hold=message=>finish(state,message,'stopped',false,'check-completion');
  let home;
  try {home=await messageTab(state.homeTab,{type:'SCAN_LESSONS'});} catch {}
  if (home?.reason==='login-required') return pauseForLogin(state);
  if (['survey','exam'].includes(home?.reason)) return finish(state,home.error,'stopped',false,home.reason);
  if (home?.ok && home.data.fingerprint!==state.fingerprint) return hold('과정이 바뀌어 다음 차시를 열지 않았습니다.');
  if (home?.data?.dailyQuotaNotice) return stopForDailyLimit(state,'home-notice',null,state.fingerprint);
  if (!home?.ok || !home.data.rows.find(r=>r.number===row.number)?.complete) {
    if (!state.creditUntil) await record('portal-credit-wait',{chapterNumber:row.number});
    state.creditUntil??=now+30000;
    if (now>=state.creditUntil) return hold('완료 내역을 확인할 수 없습니다. 진도 반영을 확인한 뒤 수동으로 시작해 주세요.');
    state.playerTab=null;
    state.nextCreditCheck=now+2500;
    state.lastBeat=now;
    await write(state);
    return;
  }
  state.creditUntil=null;
  await record('portal-completion-confirmed',{chapterNumber:row.number});
  const remaining=home.data.rows.filter(r=>!r.complete);
  const next=remaining[0];
  if (!next) return finish(state,'차시 목록에서 완료를 확인했습니다. 수료 여부는 사이트에서 확인해 주세요.','done',false);
  const learned=state.confirmedTemplate;
  const verified=learned && next.shape===learned.shape && next.actionKind===learned.kind;
  if (next.number<=row.number || next.unsupported || (next.manualOnly && !verified) ||
      (!next.native && !next.chapter) || await currentDailyBlock(state.fingerprint))
    return hold('다음 차시를 확인한 후 수동 시작을 눌러 주세요.');
  // Rebuild from the live list, even if the old queue stopped at a manual row.
  const tail=[];
  for (const item of remaining) {
    if (item.unsupported || (item.manualOnly &&
        !(learned && item.shape===learned.shape && item.actionKind===learned.kind))) break;
    tail.push(item);
  }
  state.index++;
  state.queue=state.queue.slice(0,state.index).concat(tail);
  state.blockedChapterNumber=remaining[tail.length]?.number ?? null;
  state.courseEnd=!state.blockedChapterNumber;
  state.nonce=home.nonce;
  await openCurrent(state);
}
chrome.tabs.onRemoved.addListener(tabId=>enqueue(async()=>{
  const s=await read();
  if (LessonCore.active(s) && s.homeTab===tabId) return releaseCurrent(s,'home-closed');
  if (s?.run) {
    const entry=PlayerSession.pending(s.run).find(p=>p.tab===tabId);
    if (entry) {
      entry.closed='gone';
      await write(s);
      if (s.run.sequential && LessonCore.active(s) && s.playerTab===tabId) {
        s.playerTab=null;
        await record('hunet-window-closed',{chapterNumber:entry.number});
        return HunetSequence.settle(s);
      }
      if (!LessonCore.active(s)) await HunetSequence.refresh(s);
      if (s.stopReason==='cleanup-blocked' && !PlayerSession.pending(s.run).length) {
        s.stopReason='check-completion';
        s.message='남은 강의창이 닫혔습니다. 학습목록에서 진도를 재확인합니다.';
      }
      await write(s);
    }
    if (Settlement.active(s) && tabId!==s.homeTab) return;
  }
  if (s?.phase==='waiting' && isNative(s) && s.playerTab===tabId) {
    s.awaitingClose=false;
    await record('portal-window-closed',{chapterNumber:s.queue[s.index].number});
    return afterNativeClose(s);
  }
  if (LessonCore.active(s)&&(s.homeTab===tabId||s.playerTab===tabId)) await finish(s,'과정 홈 또는 강의창이 닫혀 중지했습니다.');
}).catch(fail));
chrome.runtime.onStartup.addListener(()=>enqueue(async()=>{
  await record('browser-startup',{reason:'restart'});
  const s=await read();
  if (LessonCore.active(s)) await checkAlarm();
}).catch(fail));

// A persistent master switch is shared only with the paired clicker.
// Standalone installations retain their own last explicit switch.
var switchVersion=0, masterOff=false;
const peer=chrome.runtime.getManifest?.().externally_connectable?.ids?.[0];
async function sessionPending() {
  if (!peer || !chrome.runtime.onMessageExternal) return false;
  const version=switchVersion;
  try {
    const result=await chrome.runtime.sendMessage(peer,{type:'MONITOR_STATE'});
    if (version===switchVersion && typeof result?.off==='boolean') masterOff=result.off;
    return result?.verify===true;
  } catch { return false; }
}
async function syncMaster() {
  const version=switchVersion;
  if (!peer || !chrome.runtime.onMessageExternal) return;
  let off=(await chrome.storage.local.get(['masterOff'])).masterOff===true;
  try {
    const result=await chrome.runtime.sendMessage(peer,{type:'MONITOR_STATE'});
    if (typeof result?.off==='boolean') off=result.off;
  } catch { /* Companion not installed. */ }
  if (version===switchVersion) masterOff=off;
}
var switchReady=syncMaster().catch(()=>{masterOff=true;});
chrome.runtime.onMessageExternal?.addListener((m,sender,respond)=>{
  if (!peer || sender.id!==peer) return;
  // The renderer may be blocked by confirm(). Never queue this behind a
  // message to that renderer. The companion checks the exact dialog text.
  // A closed dialog is only a wake-up. It never authorizes advancement.
  if (m?.type==='PLAYER_DIALOG_CLOSED' && Number.isInteger(m.tabId)) {
    enqueue(async()=>{
      await switchReady;
      const s=await read();
      if (masterOff || s?.mode!=='playback' || s.phase!=='waiting' || s.playerTab!==m.tabId)
        return {ok:false};
      await checkAlarm();
      return {ok:true};
    }).then(respond,()=>respond({ok:false}));
    return true;
  }
  if (m?.type==='PLAYER_DIALOG' && Number.isInteger(m.tabId)) {
    (async()=>{
      await switchReady;
      const tab=await chrome.tabs.get(m.tabId);
      const s=await read(), p=s?.run?.players?.at(-1);
      if (!masterOff && s?.mode==='playback' && isNative(s) && s.phase==='waiting' &&
          s.playerTab===m.tabId && s.playerToken && !tab.pendingUrl &&
          nativePlayer(s,tab)?.host==='study.hunet.co.kr') return true;
      return !!(!masterOff && s?.run?.sequential && ['waiting','cleaning'].includes(s.phase) &&
        p?.token && p.token===s.playerToken && p.tag && p.index===s.index && s.playerTab===m.tabId &&
        LessonCore.playerInfo(tab.url)?.host==='study.hunet.co.kr' &&
        PlayerSession.matches(s,p,tab,true,true));
    })().then(ok=>respond({ok}),()=>respond({ok:false}));
    return true;
  }
  if (m?.type!=='MONITOR_SWITCH' || typeof m.enabled!=='boolean') return;
  switchVersion++;
  masterOff=!m.enabled;
  enqueue(async()=>{
    if (!m.enabled) await chrome.alarms.clear(CLEANUP_WATCH);
    await chrome.storage.local.set({masterOff:!m.enabled});
    const current=await read();
    if (!m.enabled && LessonCore.active(current))
      await finish(current,'전체 자동화를 종료했습니다.','stopped',false,'global-stop');
    return {ok:true};
  }).then(respond,()=>respond({ok:false}));
  return true;
});

// Explicit skip is independent of completion. Close only an owned, unchanged
// player. Never assign elapsed time or progress on a skip or home departure.
async function releaseCurrent(s,reason) {
  await finish(s,'현재 작업을 종료했습니다. 다른 강좌를 확인합니다.','stopped',false,reason);
  const id=s.playerTab;
  if (!Number.isInteger(id) || id===s.homeTab) return;
  try {
    if (s.run) {
      const p=PlayerSession.pending(s.run).find(x=>x.tab===id && x.index===s.index);
      if (p) await PlayerSession.close(s,p,{
        get:id=>chrome.tabs.get(id),probe:id=>messageTab(id,{type:'CHECK_PLAYER'}),
        remove:id=>chrome.tabs.remove(id),log:record
      },true);
      await write(s);
    } else if (isNative(s) && s.playerToken) {
      const tab=await chrome.tabs.get(id);
      if (!nativePlayer(s,tab) || tab.pendingUrl || tab.status!=='complete') return;
      const probe=await messageTab(id,{type:'CHECK_PLAYER'});
      const fresh=await chrome.tabs.get(id);
      if (probe?.ok && probe.signal!=='login' && probe.documentToken===s.playerToken &&
          fresh.url===tab.url && fresh.status==='complete' && !fresh.pendingUrl && nativePlayer(s,fresh))
        await chrome.tabs.remove(id);
    }
  } catch { await record('close-player',{result:'failed'}); }
}
