// 강좌 고유 코드, 차시 번호, userId 등 쿼리 문자열은 검사하거나 저장하지 않습니다.
export function isClassroomUrl(raw) {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    // The timer supports multiple player templates. Keep the host exact, but
    // recognize the player route families rather than just Main/WMain.aspx.
    // Course homes and the learning list are intentionally not classrooms.
    if (host === 'smartlearning.hunet.co.kr') return /^\/LearningModule(?:\/|$)/i.test(u.pathname);
    if (host !== 'study.hunet.co.kr') return false;
    const params = new Map([...u.searchParams].map(([key, value]) => [key.toLowerCase().replaceAll('_', ''), value]));
    return /^\/(?:Study|Mov)(?:\/|$)/i.test(u.pathname) || /^\/LearningModule(?:\/|$)/i.test(u.pathname) ||
      Boolean(params.get('coursecd') && params.get('chapterno'));
  } catch {
    return false;
  }
}

export function postLessonKind(raw) {
  try {
    const url = new URL(raw);
    if (!['https://edu.gg.go.kr','https://study.hunet.co.kr','https://smartlearning.hunet.co.kr'].includes(url.origin)) return null;
    if (/^\/(?:front\/)?(?:exam|evaluation|assessment|test)(?:\/|\.|$)/i.test(url.pathname)) return 'exam_form';
    if (/^\/(?:survey|questionnaire)(?:\/|\.|$)/i.test(url.pathname)) return 'survey_form';
    if (url.origin !== 'https://edu.gg.go.kr') return null;
    const path = url.pathname.toLowerCase();
    const method = url.searchParams.get('method');
    if (path === '/hrd/front/ehrdaction.do' && method === 'mobRecommPop') return 'event_notice';
    if (path === '/front/survey/surveyaction.do' && method === 'applyFrame') return 'survey_form';
  } catch { /* Uncommitted or invalid URL. */ }
  return null;
}

export function isLearningLauncherUrl(raw) {
  try {
    const url = new URL(raw);
    return url.origin === 'https://edu.gg.go.kr' &&
      url.pathname === '/study/main.do' && !url.username && !url.password &&
      ['method','cmd','atlcNo'].every(key => url.searchParams.getAll(key).length===1) &&
      url.searchParams.get('method') === 'popStartNew' &&
      url.searchParams.get('cmd') === 'S' &&
      /^\d+$/.test(url.searchParams.get('atlcNo') || '');
  } catch { return false; }
}

export function isPortalPlayer(raw) {
  try {
    const u=new URL(raw);
    return u.origin==='https://edu.gg.go.kr' && u.pathname.startsWith('/study/') &&
      !isLearningLauncherUrl(raw) && !postLessonKind(raw) &&
      (u.pathname!=='/study/main.do' || /player|lecture|lesson|study/i.test(u.searchParams.get('method')||''));
  } catch {return false;}
}

export function isTrackedClassroom(tab, trackedIds) {
  const url = tab.pendingUrl || tab.url;
  if (postLessonKind(url) || isLearningLauncherUrl(url)) return false;
  return isPortalPlayer(url) || isClassroomUrl(tab.pendingUrl) || isClassroomUrl(tab.url) || trackedIds.has(tab.id);
}

// A blank/loading child of a course home/player may be the next lesson before
// its URL commits. Hold the click until it navigates or closes. Survey pages
// with a real URL are not blank children and do not acquire this guard.
export function pendingLearningTabs(tabs, trackedIds = []) {
  const sources = new Set(trackedIds);
  const pending = new Set();
  for (const tab of tabs) {
    if (isLearningLauncherUrl(tab.pendingUrl || tab.url)) {
      pending.add(tab.id);
      sources.add(tab.id);
    }
    if (isCourseHomeUrl(tab.url) || isCourseHomeUrl(tab.pendingUrl) ||
        isClassroomUrl(tab.url) || isClassroomUrl(tab.pendingUrl)) sources.add(tab.id);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const tab of tabs) {
      if (sources.has(tab.id) || !sources.has(tab.openerTabId)) continue;
      const urls = [tab.pendingUrl, tab.url].filter(Boolean);
      if (!urls.every(url => /^(?:about:blank(?:#.*)?|chrome:\/\/newtab\/?)$/i.test(url))) continue;
      pending.add(tab.id);
      sources.add(tab.id);
      changed = true;
    }
  }
  return [...pending];
}

// Diagnostic metadata deliberately omits titles, queries and unknown hosts.
export function describeLearningTabs(tabs) {
  return tabs.flatMap(tab => {
    let url;
    try { url = new URL(tab.pendingUrl || tab.url); } catch { return []; }
    if (url.protocol !== 'https:' || !['edu.gg.go.kr', 'study.hunet.co.kr', 'smartlearning.hunet.co.kr'].includes(url.hostname)) return [];
    const knownHome = isCourseHomeUrl(url.href);
    const postLesson = postLessonKind(url.href);
    const launcher = isLearningLauncherUrl(url.href);
    const safePath = knownHome || launcher || (/^\/(?:Study|Mov|LearningModule)(?:\/|$)/i.test(url.pathname) &&
      /^[a-z0-9_./-]{1,120}$/i.test(url.pathname) && !/\d{3,}/.test(url.pathname));
    return [{tabId:tab.id,openerTabId:tab.openerTabId ?? null,host:url.hostname,
      path:isListUrl(url.href) ? '[learning-list]' : safePath || postLesson ? url.pathname : '[other-path]',
      kind:postLesson || (launcher ? 'course_launcher' : isClassroomUrl(url.href) ? 'classroom' : knownHome ? 'course_home' : isListUrl(url.href) ? 'list' : 'other'),
      status:tab.status || 'unknown'}];
  });
}

export function isListUrl(raw) {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' &&
      u.hostname.toLowerCase() === 'edu.gg.go.kr' &&
      u.pathname.toLowerCase() === '/front/mycampus/myhomeaction.do' &&
      u.searchParams.get('method') === 'listStudy';
  } catch {
    return false;
  }
}

export function isCourseHomeUrl(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' && url.hostname === 'smartlearning.hunet.co.kr' &&
      /^\/Home\/Index_9242\.aspx$/i.test(url.pathname);
  } catch { return false; }
}
