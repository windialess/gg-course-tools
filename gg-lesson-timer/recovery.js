// A Chrome session can end with no shutdown callback. Never persist tab
// handles across browser launches or infer study time from elapsed wall time.
(() => {
  function wake(s,now) {
    if (now>=s.lastBeat && now-s.lastBeat<=90000) return 'normal';
    if (!s.run || s.phase!=='waiting' || now<s.lastBeat) return 'stop';
    // Exclude the whole unobserved interval, including the time before sleep.
    s.dueAt+=now-s.lastBeat;
    s.lastBeat=now;
    return 'verify';
  }
  globalThis.LessonRecovery={wake};
})();
