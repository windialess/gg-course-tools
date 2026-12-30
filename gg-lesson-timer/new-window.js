// Runs in MAIN world; preserve the site's URL and options, only avoid reusing
// an old named player window for an explicitly requested chapter.
(() => {
  const playerInfo = globalThis.LessonPlayerUrl;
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
        const info = playerInfo(parsed.href);
        matches = !!info && info.chapter === detail.chapter;
      } catch {}
      if (!matches) return Reflect.apply(original, this, arguments);
      restore();
      return Reflect.apply(original, this, [url, `lesson_timer_${/^[a-f0-9]{32}$/.test(detail.launchTag) ? detail.launchTag : crypto.randomUUID().replaceAll('-', '')}`, features]);
    }
    window.open = scopedOpen;
    release = restore;
    timeout = setTimeout(restore, 30000);
    window.dispatchEvent(new CustomEvent('lesson-timer-new-window-armed', {detail:{requestId:detail.requestId}}));
  });
})();
