// Runs in MAIN world; preserve the site's URL and options, only avoid reusing
// an old named player window for an explicitly requested chapter.
(() => {
  let release = null;
  window.addEventListener('lesson-timer-arm-new-window', event => {
    const detail = event.detail;
    if (!detail || !/^[a-zA-Z0-9_-]+$/.test(detail.chapter || '') || typeof detail.requestId !== 'string') return;
    if (release) release();
    const original = window.open;
    if (typeof original !== 'function') return;
    let timeout;
    function restore() {
      clearTimeout(timeout);
      if (window.open === scopedOpen) window.open = original;
      release = null;
    }
    function scopedOpen(url, target, features) {
      let matches = false;
      try {
        const parsed = new URL(url, location.href);
        const params = new Map([...parsed.searchParams].map(([k,v]) => [k.toLowerCase().replaceAll('_',''),v]));
        // Keep in sync with core.js; this executes in Chrome's MAIN world.
        const host = parsed.hostname.toLowerCase();
        const knownHost = parsed.protocol === 'https:' &&
          (host === 'hunet.co.kr' || host.endsWith('.hunet.co.kr'));
        let parts;
        try { parts = decodeURIComponent(parsed.pathname).toLowerCase().split('/').filter(Boolean); }
        catch { parts = []; }
        const nonPlayer = new Set([
          'home', 'homepage', 'coursehome', 'courselist', 'learninglist',
      'index_9242', 'learninghome', 'mylearning', 'studyhome', 'dashboard',
          'studylist', 'classlist', 'lecturelist', 'myclass', 'mycourse',
          'mypage', 'catalog', 'login', 'logout', 'signon', 'account',
          'notice', 'board', 'survey', 'exam', 'test', 'result', 'certificate'
        ]);
        const isList = !parts.length || parts.some(p => nonPlayer.has(p.split('.')[0]));
        matches = knownHost && !isList && !!params.get('coursecd') &&
          params.get('chapterno') === detail.chapter;
      } catch {}
      if (!matches) return Reflect.apply(original, this, arguments);
      restore();
      return Reflect.apply(original, this, [url, `lesson_timer_${crypto.randomUUID().replaceAll('-', '')}`, features]);
    }
    window.open = scopedOpen;
    release = restore;
    timeout = setTimeout(restore, 30000);
    window.dispatchEvent(new CustomEvent('lesson-timer-new-window-armed', {detail:{requestId:detail.requestId}}));
  });
})();
