(() => {
  // Route-independent player detection: require a Hunet HTTPS host AND both
  // existing course/chapter query keys; exclude learning lists and admin pages.
  // No course/user/query values are persisted to diagnostic files.
  function isListPagePath(pathname) {
    let pathnameDecoded;
    try { pathnameDecoded = decodeURIComponent(pathname); } catch { return true; }
    const parts = pathnameDecoded.toLowerCase().split('/').filter(Boolean);
    if (!parts.length) return true;
    const forbidden = new Set([
      'home', 'homepage', 'coursehome', 'courselist', 'learninglist',
      'index_9242', 'learninghome', 'mylearning', 'studyhome', 'dashboard',
      'studylist', 'classlist', 'lecturelist', 'myclass', 'mycourse',
      'mypage', 'catalog', 'login', 'logout', 'signon', 'account',
      'notice', 'board', 'survey', 'exam', 'test', 'result', 'certificate'
    ]);
    return parts.some(part => forbidden.has(part.split('.')[0]));
  }
  function playerInfo(value) {
    try {
      const u = new URL(value);
      const host = u.hostname.toLowerCase();
      if (u.protocol !== 'https:' || u.username || u.password || !(host === 'hunet.co.kr' || host.endsWith('.hunet.co.kr'))) return null;
      if (isListPagePath(u.pathname)) return null;
      const courseValues = new Set();
      const chapterValues = new Set();
      for (const [key, value] of u.searchParams) {
        const name = key.toLowerCase().replace(/[_-]/g, '');
        if (name === 'coursecd' || name === 'coursecode') courseValues.add(value);
        if (name === 'chapterno' || name === 'chapternumber') chapterValues.add(value);
      }
      if (courseValues.size !== 1 || chapterValues.size !== 1) return null;
      const [course] = courseValues, [chapter] = chapterValues;
      if (!course || !chapter || chapter.length > 64 || course.length > 128) return null;
      return {chapter, course, host, path: u.pathname};
    } catch { return null; }
  }
  globalThis.LessonPlayerUrl = playerInfo;
})();
