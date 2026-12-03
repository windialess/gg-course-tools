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
    if (url.origin !== 'https://edu.gg.go.kr') return null;
    const path = url.pathname.toLowerCase();
    const method = url.searchParams.get('method');
    if (path === '/hrd/front/ehrdaction.do' && method === 'mobRecommPop') return 'event_notice';
    if (path === '/front/survey/surveyaction.do' && method === 'applyFrame') return 'survey_form';
  } catch { /* Uncommitted or invalid URL. */ }
  return null;
}

export function isTrackedClassroom(tab, trackedIds) {
  if (postLessonKind(tab.pendingUrl || tab.url)) return false;
  return isClassroomUrl(tab.pendingUrl) || isClassroomUrl(tab.url) || trackedIds.has(tab.id);
}

// A blank/loading child of a course home/player may be the next lesson before
// its URL commits. Hold the click until it navigates or closes. Survey pages
// with a real URL are not blank children and do not acquire this guard.
export function pendingLearningTabs(tabs, trackedIds = []) {
  const sources = new Set(trackedIds);
  for (const tab of tabs) {
    if (isCourseHomeUrl(tab.url) || isCourseHomeUrl(tab.pendingUrl) ||
        isClassroomUrl(tab.url) || isClassroomUrl(tab.pendingUrl)) sources.add(tab.id);
  }
  const pending = new Set();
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
    const safePath = knownHome || (/^\/(?:Study|Mov|LearningModule)(?:\/|$)/i.test(url.pathname) &&
      /^[a-z0-9_./-]{1,120}$/i.test(url.pathname) && !/\d{3,}/.test(url.pathname));
    return [{tabId:tab.id,openerTabId:tab.openerTabId ?? null,host:url.hostname,
      path:isListUrl(url.href) ? '[learning-list]' : safePath || postLesson ? url.pathname : '[other-path]',
      kind:postLesson || (isClassroomUrl(url.href) ? 'classroom' : knownHome ? 'course_home' : isListUrl(url.href) ? 'list' : 'other'),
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
