// Policy decisions are pure. The worker validates the tab, closes it and
// checks site credit separately. Opening/retry alarms never authorize closure.
(() => {
  const deadline = (startedAt, seconds) => startedAt + (seconds + 10) * 1000;
  function decide(s, now) {
    if (s.phase !== 'waiting' || s.creditUntil) return 'inactive';
    if (s.mode==='playback') return playback(s.observation);
    return Number.isFinite(s.dueAt) && now >= s.dueAt ? 'deadline' : 'wait';
  }
  function cleanupAt(s, player) {
    if (s.mode==='playback' && (!s.observation?.final || !player.elapsed)) return null;
    if (!Number.isFinite(player.deadline)) return null;
    return Math.max(s.dueAt || 0, player.deadline) + 30000;
  }
  function playback(observation) {
    if (!observation || observation.status !== 'ended') return 'wait';
    return observation.final === true ? 'playback-ended' : 'recheck';
  }
  // Take two observations across a quiet interval. Playlist replacements,
  // resumed playback and unavailable probes invalidate the previous end.
  function candidate(s,c) {
    if (s.content?.pending || !['none','last'].includes(s.content?.status??'none') ||
        !['none','last'].includes(c?.navigation?.kind??'none')) return false;
    return !!(c?.ok && c.documentToken && c.documentToken===s.playerToken &&
      Number.isInteger(c.mediaId) && c.status==='ended' && c.ended===true &&
      ['last','single'].includes(c.segment) && Number.isFinite(c.duration) &&
      c.duration>0 && Number.isFinite(c.currentTime) && c.currentTime>=c.duration-0.25);
  }
  function unchanged(s,c) {
    const last=s.observation;
    return candidate(s,c) && last?.mediaId===c.mediaId && last.duration===c.duration &&
      last.segment===c.segment && last.status==='ended' &&
      (last.page??null)===(c.navigation?.page??null) &&
      (last.navigation??'none')===(c.navigation?.kind??'none');
  }
  function observe(s,c,now) {
    const status=['ended','playing','paused','error','buffering'].includes(c?.status) ? c.status : 'unknown';
    const since=candidate(s,c) ? (unchanged(s,c) ? s.observation.since ?? now : now) : null;
    return {status,page:c?.navigation?.page??null,navigation:c?.navigation?.kind??'none',advanced:c?.advanced===true,muted:c?.muted===true,mediaId:c?.mediaId,segment:c?.segment,currentTime:c?.currentTime,
      duration:c?.duration,at:now,since,final:since!==null && now-since>=8000};
  }
  function eligible(s,now) {
    return ['deadline','playback-ended'].includes(decide(s,now));
  }
  globalThis.EndPolicy = { deadline, decide, cleanupAt, playback, observe, unchanged, eligible };
})();
