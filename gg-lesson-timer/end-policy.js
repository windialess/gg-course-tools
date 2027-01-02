// Policy decisions are pure. The worker validates the tab, closes it and
// checks site credit separately. Opening/retry alarms never authorize closure.
(() => {
  const deadline = (startedAt, seconds) => startedAt + (seconds + 10) * 1000;
  function decide(s, now) {
    if (s.phase !== 'waiting' || s.creditUntil) return 'inactive';
    return Number.isFinite(s.dueAt) && now >= s.dueAt ? 'deadline' : 'wait';
  }
  function cleanupAt(s, player) {
    if (!Number.isFinite(player.deadline)) return null;
    return Math.max(s.dueAt || 0, player.deadline) + 30000;
  }
  function playback(observation) {
    if (!observation || observation.status !== 'ended') return 'wait';
    return observation.final === true ? 'playback-ended' : 'recheck';
  }
  globalThis.EndPolicy = { deadline, decide, cleanupAt, playback };
})();
