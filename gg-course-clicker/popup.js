const $ = id => document.getElementById(id);
let updating = false;
let refreshing = false;
let nextCheckAt = null;
let monitoring = false;
let currentInterval = 10;
let diagnosticData = null;

function label(stage) {
  return ({
    LOGIN_REQUIRED:'로그인 확인 필요', OFF: '자동 감시 꺼짐', READY: '감시 예약됨', CLASSROOM_OPEN: '강의실 실행 중 · 클릭 금지',
    NEED_LIST: '학습목록 확인 필요', UNKNOWN_LIST: '목록 인식 실패',
    ACTIVE_INCOMPLETE: '기존 강좌 완료 대기',
    PREVIEW: '목록 검사 결과', CLICK_ATTEMPT: '클릭 실행 중', WAIT_CLASSROOM: '강의실 실행 대기', PORTAL_HOME:'인재개발원 과정 홈 확인',
    NO_TARGET: '다음 검사에서 다시 확인', PAUSED: '자동 재확인 예정', CLICK_UNCONFIRMED: '창 실행 자동 재확인 예정',
    DAILY_LIMIT_SKIPPED: '일일 한도 강좌 · 오늘 제외', RETRY_PENDING:'자동 재확인 예정'
  })[stage] || stage;
}

function formatTime(timestamp) {
  if (!timestamp) return '기록 없음';
  return new Date(timestamp).toLocaleString('ko-KR', {
    month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'
  });
}

function updateCountdown() {
  if (!monitoring) {
    $('countdown').textContent = '자동 감시 꺼짐';
    return;
  }
  if (!nextCheckAt) {
    $('countdown').textContent = '예약 확인 중';
    return;
  }
  const remaining = nextCheckAt - Date.now();
  if (remaining < 0) {
    $('countdown').textContent = '예정 시각 지남 · 실행 확인 중';
    return;
  }
  const seconds = Math.ceil(remaining / 1000);
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  $('countdown').textContent = `${minutes}분 ${String(secs).padStart(2, '0')}초`;
}

async function request(type, data = {}) {
  return chrome.runtime.sendMessage({ type, ...data });
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const response = await request('GET_STATUS');
    if (!response?.ok) throw new Error('확장 프로그램 상태를 읽을 수 없습니다.');
    const { settings, state, runtime = {} } = response;
    updating = true;
    currentInterval = [0.5,3,5,10].includes(Number(settings.intervalMinutes)) ? Number(settings.intervalMinutes) : 10;
    $('mode10').classList.toggle('selected', settings.enabled && currentInterval === 10);
    $('mode30').classList.toggle('selected', settings.enabled && currentInterval === 0.5);
    $('mode3').classList.toggle('selected', settings.enabled && currentInterval === 3);
    $('mode5').classList.toggle('selected', settings.enabled && currentInterval === 5);
    $('mode10').setAttribute('aria-pressed', String(settings.enabled && currentInterval === 10));
    $('mode30').setAttribute('aria-pressed', String(settings.enabled && currentInterval === 0.5));
    $('mode3').setAttribute('aria-pressed', String(settings.enabled && currentInterval === 3));
    $('mode5').setAttribute('aria-pressed', String(settings.enabled && currentInterval === 5));
    $('stopMonitor').disabled = false;
    $('resumeIncomplete').checked = Boolean(settings.resumeIncomplete);
    $('autoContinue').checked = Boolean(settings.autoContinue);
    updating = false;
    monitoring = settings.enabled;
    nextCheckAt = runtime.nextAutomaticCheckAt || null;

    $('monitorState').textContent = monitoring ? `${currentInterval === 0.5 ? '30초' : `${currentInterval}분`} · 감시 중` : '꺼짐';
    $('lastAutoCheck').textContent = state.lastAutomaticCheckedAt ? formatTime(state.lastAutomaticCheckedAt) : '아직 실행 기록 없음';
    $('lastListReload').textContent = state.lastListReloadAt ? formatTime(state.lastListReloadAt) : '아직 실행 기록 없음';
    $('nextAutoCheck').textContent = monitoring ? (nextCheckAt ? `${formatTime(nextCheckAt)} 예정` : '예약 확인 중') : '자동 감시 꺼짐';
    updateCountdown();

    const mode=!monitoring?'종료':runtime.classroomCount?'진행 중':
      ['UNKNOWN_LIST','RETRY_PENDING','CLICK_UNCONFIRMED'].includes(state.stage)?'복구 중':
      ['NO_TARGET','LOGIN_REQUIRED','NEED_LIST','DAILY_LIMIT_SKIPPED'].includes(state.stage)?'대기 중':'탐색 중';
    $('stage').textContent = mode+' · '+label(monitoring?state.stage:'OFF');
    $('detail').textContent = state.detail || '';
    const blockingConditions = [];
    if (!settings.enabled) blockingConditions.push('자동 감시 꺼짐');
    if (Number(runtime.classroomCount) > 0) blockingConditions.push('실제 강의실 열림');
    if (runtime.portalHomeCount) blockingConditions.push('인재개발원 과정 홈 열림');
    if (Number(runtime.pendingPlayerCount) > 0) blockingConditions.push('학습창 주소 로딩 중');
    $('blockers').textContent = blockingConditions.length
      ? `실행 차단: ${blockingConditions.join(' / ')}` : '';
    $('lastScanResult').textContent = state.lastScanResult
      ? `마지막 검사 결과: ${formatTime(state.lastScanResult.at)} · ${state.lastScanResult.detail}` : '';
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
    const excluded = (state.dailyExclusions || []).filter(x => x.date === today);
    $('dailyExclusions').textContent = excluded.length
      ? `일일 한도로 오늘 제외: ${excluded.map(x => x.name).join(' / ')}` : '';
    const notices = [];
    if (state.lastSurveyNotice) {
      const {at,name,accepted} = state.lastSurveyNotice;
      notices.push(`마지막 설문 안내 ${formatTime(at)} · ${accepted ? '확인 버튼 처리' : '확인 실패'}${name ? ` · ${name}` : ''}`);
    }

    if (state.lastSessionNoticeAt) notices.push('중복 로그인 안내 감지 · '+formatTime(state.lastSessionNoticeAt));
    if (state.lastNoticeError) notices.push(`안내 감지 참고: ${state.lastNoticeError.detail}`);
    const retrying = (state.retryQueue || []).filter(x=>x.notBefore > Date.now());
    const tasks=state.requiredTasks||[];
    const surveys=new Set([...(state.surveyPending||[]),...tasks.filter(t=>t.kind==='survey').map(t=>t.name)]);
    const exams=new Set(tasks.filter(t=>t.kind==='exam').map(t=>t.name));
    const deferred=(state.deferredCourses||[]).filter(x=>x.date===today);
    const holds=[
      ...[...surveys].map(name=>'설문 확인 · '+name),
      ...[...exams].map(name=>'시험·평가 확인 · '+name),
      ...excluded.map(t=>'오늘 한도 · '+t.name),
      ...deferred.map(t=>'목록 확인 · '+t.name),
      ...retrying.map(t=>t.reason+' · '+t.name+' ('+formatTime(t.notBefore)+' 이후)')
    ];
    const list=state.lastCourses||[];
    const done=new Set((state.completedCourses||[]).map(c=>c.name));
    const unavailable=new Set([...tasks,...excluded,...deferred,...retrying].map(t=>t.name));
    const complete=list.filter(c=>c.progress===100 || done.has(c.name)).length;
    const next=list.filter(c=>c.hasStudyButton && !c.isMicrolearning && c.categoryKnown!==false &&
      !unavailable.has(c.name) && !done.has(c.name) && c.progress<100 && (settings.resumeIncomplete || !c.progress) &&
      state.activeCourse?.name!==c.name).length;
    $('courseCounts').textContent='진도 완료 '+complete+' · 진행 예정 '+next;
    $('holdSummary').textContent='보류 목록 '+holds.length+'건 · 설문 '+surveys.size+' · 평가 '+exams.size;
    $('holdItems').textContent=holds.join('\n')||'보류 중인 강좌가 없습니다.';
    $('continuationInfo').textContent = notices.join('\n');
    $('stamp').textContent = state.checkedAt ? `상태 갱신 ${formatTime(state.checkedAt)}` : '검사 전';
    const count = Number(runtime.classroomCount ?? 0);
    $('classroom').textContent = count > 0
      ? `실제 강의실: ${count}개 열림 · 클릭 금지`
      : runtime.portalHomeCount ? '과정 홈 확인 · 다음 강좌 실행 대기'
      : Number(runtime.pendingPlayerCount) > 0
        ? `학습창: ${runtime.pendingPlayerCount}개 주소 로딩 중 · 클릭 금지`
        : '실제 강의실: 감지된 창 없음 (지원 URL 기준)';
    const trackingLabel = state.activeCourse?.source === 'manual' ? '열린 학습창에서 추적한 강좌' : '클릭 시도한 강좌';
    $('active').textContent = state.activeCourse
      ? `${trackingLabel}: ${state.activeCourse.name} · 실제 강의실 ${state.activeCourse.seenClassroom ? '감지 이력 있음' : '감지 이력 없음'}`
      : '클릭 시도한 강좌: 없음';
    const d = state.lastClickDiagnostic;
    $('clickDiagnostic').textContent = d
      ? `마지막 클릭 진단: ${formatTime(d.at)} · ${d.result}${d.control ? ` · ${d.control.tag}/${d.control.hrefType}/onclick ${d.control.inlineOnclick ? '있음' : '없음'}` : ''}`
      : '마지막 클릭 진단: 기록 없음';
    $('tryOnce').disabled = !settings.enabled;
    $('retryFailed').disabled = !settings.enabled;
    $('popupPolicy').textContent = `학습목록 팝업 설정: ${{allow:'허용', block:'차단', unavailable:'권한 확인 필요'}[runtime.popupSetting] || '확인 중'}`;
    diagnosticData = {
      version: chrome.runtime.getManifest().version,
      generatedAt: new Date().toISOString(),
      settings,
      stage: state.stage, detail: state.detail, paused: state.paused,
      handoff:state.handoff, timerReports:runtime.timerReports, nextAutomaticCheckAt:runtime.nextAutomaticCheckAt,
      blockingConditions, lastScanResult: state.lastScanResult,
      dailyExclusions: state.dailyExclusions, lastQuotaNoticeAt: state.lastQuotaNoticeAt,
      completedCourses:state.completedCourses, deferredCourses:state.deferredCourses,
      requiredTasks:state.requiredTasks, surveyPending:state.surveyPending, lastSurveyNotice:state.lastSurveyNotice, lastNoticeError:state.lastNoticeError,
      lastSessionNoticeAt:state.lastSessionNoticeAt,retryQueue:state.retryQueue, lastRecoveredPause:state.lastRecoveredPause, lastAutomaticError:state.lastAutomaticError,
      lastAutomaticCheckedAt: state.lastAutomaticCheckedAt,
      lastManualCheckedAt: state.lastManualCheckedAt,
      lastListReloadAt: state.lastListReloadAt,
      lastClickDiagnostic: state.lastClickDiagnostic,
      activeCourse: state.activeCourse,
      courses: state.lastCourses,
      classroomCount: runtime.classroomCount,
      pendingPlayerCount: runtime.pendingPlayerCount,
      portalHomeCount: runtime.portalHomeCount,
      learningTabs: runtime.learningTabs,
      popupSetting: runtime.popupSetting
    };
  } finally {
    updating = false;
    refreshing = false;
  }
}

async function applySettings({ enabled, intervalMinutes, resumeIncomplete, autoContinue } = {}) {
  if (updating) return;
  if (resumeIncomplete === true && !confirm('중간 진도 강좌를 우선 실행하고, 정확한 일일 한도 경고가 뜬 창만 확인 후 닫아 오늘 제외합니다.\n강의실의 크롬 경고창을 감지하며 디버깅 안내가 표시될 수 있습니다. 이 기능을 켤까요?')) {
    await refresh();
    return;
  }
  if (enabled === true && !monitoring) {
    const answer = confirm('자동 감시를 시작할까요? 열 수 있는 강좌를 확인해 실행합니다.');
    if (!answer) {
      await refresh();
      return;
    }
  }
  $('error').textContent = '';
  try {
    const res = await request('SET_SETTINGS', {
      enabled, intervalMinutes, resumeIncomplete, autoContinue,
      startNow: enabled === true && intervalMinutes !== undefined
    });
    if (!res?.ok) $('error').textContent = res?.error || '설정 저장 실패';
    if (res?.linked===false) $('error').textContent='차시 도우미 연결을 확인하지 못했습니다. 차시 도우미 상태를 확인하세요.';
    await refresh();
  } catch (error) {
    $('error').textContent = error.message;
  }
}

$('mode10').addEventListener('click', () => { void applySettings({ enabled: true, intervalMinutes: 10 }); });
$('mode30').addEventListener('click', () => { void applySettings({ enabled: true, intervalMinutes: 0.5 }); });
$('mode3').addEventListener('click', () => { void applySettings({ enabled: true, intervalMinutes: 3 }); });
$('mode5').addEventListener('click', () => { void applySettings({ enabled: true, intervalMinutes: 5 }); });
$('stopMonitor').addEventListener('click', () => { void applySettings({ enabled: false }); });
$('resumeIncomplete').addEventListener('change', () => { void applySettings({ resumeIncomplete: $('resumeIncomplete').checked }); });
$('autoContinue').addEventListener('change', () => { void applySettings({ autoContinue: $('autoContinue').checked }); });
$('preview').addEventListener('click', async () => {
  $('error').textContent = '';
  $('preview').disabled = true;
  try {
    const res = await request('PREVIEW');
    if (!res?.ok) $('error').textContent = res?.error || '확인할 수 없습니다. 상태 메시지를 확인해 주세요.';
    await refresh();
  } finally { $('preview').disabled = false; }
});
$('tryOnce').addEventListener('click', async () => {
  if (!confirm('학습하기 버튼을 실제로 1회 클릭 시도합니다.\n기존 강좌가 진행 중이지 않고 실제 강의실 팝업이 닫혔는지 확인했나요?')) return;
  $('error').textContent = '';
  $('tryOnce').disabled = true;
  try {
    const res = await request('RUN_ONCE');
    if (!res?.ok) $('error').textContent = res?.error || '클릭이 완료되지 않았습니다. 현재 상태의 상세 메시지를 확인하세요.';
    await refresh();
  } finally { $('tryOnce').disabled = false; }
});
$('reset').addEventListener('click', async () => {
  if (!confirm('자동으로 시작한 강좌의 추적만 초기화하시겠습니까?\n실제 강의실과 기존 차시 도우미가 모두 안전한 상태인지 확인한 경우에만 진행하세요.')) return;
  $('error').textContent = '';
  const res = await request('RESET_TRACKING');
  if (!res?.ok) $('error').textContent = res?.error || '초기화 실패';
  await refresh();
});

$('retryFailed').addEventListener('click', async () => {
  $('error').textContent = '';
  $('retryFailed').disabled = true;
  try {
    const res = await request('RETRY_FAILED');
    if (!res?.ok) $('error').textContent = res?.error || '상태 메시지를 확인하세요.';
    await refresh();
  } catch (e) { $('error').textContent = e.message; }
});
$('exportDiagnostic').addEventListener('click', () => {
  if (!diagnosticData) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(diagnosticData, null, 2)], {type:'application/json'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'gg-clicker-diagnostic.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

refresh().catch(e => $('error').textContent = e.message);
// Live countdown while the popup is open. Alarm runs independently in the service worker.
setInterval(updateCountdown, 1000);
setInterval(() => { void refresh().catch(e => $('error').textContent = e.message); }, 15000);
