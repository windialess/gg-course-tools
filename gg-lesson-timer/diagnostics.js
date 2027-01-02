// Diagnostics intentionally exclude full URLs, query strings, course identifiers,
// login cookies, video content, DOM text, and user identifiers.
(() => {
  const MAX_EVENTS = 160;
  const KEY = 'lessonTimerDiagnosticEvents';
  const SAFE_CODE = /^[a-zA-Z0-9_.:-]{1,48}$/;
  const safeEvent = (code, facts = {}) => ({
    time: new Date().toISOString(),
    code: SAFE_CODE.test(code) ? code : 'unknown',
    facts: Object.fromEntries(Object.entries(facts).filter(([key, value]) =>
      ['phase', 'chapterNumber', 'host', 'path', 'signal', 'count', 'attempt', 'reason', 'ageSeconds', 'result', 'tabKind', 'limit'].includes(key)
      && (typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string' && (SAFE_CODE.test(value) || key === 'path' && /^\/[A-Za-z0-9_./-]{1,96}$/.test(value)))
    ))
  });
  const tabPath = value => {
    try {
      const u = new URL(value);
      if (globalThis.LessonCore?.homeRoute(value)?.kind === 'portal')
        return {host:'edu.gg.go.kr',path:'/study/main.do'};
      if (u.origin==='https://edu.gg.go.kr')
        return {host:'edu.gg.go.kr',path:u.pathname.startsWith('/study/')?'[study]':'[other-path]'};
      if (u.protocol !== 'https:' || !(u.hostname === 'hunet.co.kr' || u.hostname.endsWith('.hunet.co.kr'))) return {host:'other', path:'[excluded]'};
      const p = u.pathname;
      const safePath = /^\/LearningModule\/?$/i.test(p) ||
        /^\/(Study|Mov)\/[A-Za-z0-9_./-]{1,80}$/.test(p) && !/\/\d{3,}\//.test(p);
      return {host:['study.hunet.co.kr','smartlearning.hunet.co.kr'].includes(u.hostname) ? u.hostname : '[hunet-subdomain]', path:safePath ? p : '[other-path]'};
    } catch {return {host:'unknown', path:'unknown'};}
  };
  const stateSummary = state => state ? {
    phase: state.phase,
    mode:state.mode==='playback'?'playback':'timer',
    contentMoves:state.content?.moves||0,
    contentStatus:['next','pending','last','more','none','ambiguous','protected','disabled'].includes(state.content?.status)?state.content.status:null,
    stalled:state.playHealth?.stalled===true,
    advanced:state.observation?.advanced===true,
    autoPlay:['control-requested','muted-requested','muted','muted-failed','requested','observed','started','blocked','failed','skipped','unconfirmed'].includes(state.autoPlay)?state.autoPlay:null,
    playbackState:['ended','playing','paused','buffering','error','unknown'].includes(state.observation?.status)?state.observation.status:null,
    finalMediaConfirmed:state.observation?.final===true,
    nextCheckAt:state.run?.nextAt || state.nextCreditCheck || null,
    chapterNumber: Number(state.queue?.[state.index]?.number) || null,
    queueLength: state.queue?.length || 0,
    stepIndex: state.index ?? null,
    openedAt: state.openedAt ? new Date(state.openedAt).toISOString() : null,
    startedAt: state.startedAt ? new Date(state.startedAt).toISOString() : null,
    dueAt: state.dueAt ? new Date(state.dueAt).toISOString() : null,
    lastBeat: state.lastBeat ? new Date(state.lastBeat).toISOString() : null,
    stopReason: ['home-closed','user','error','timer-ended','daily-limit','login-required','lesson-format-unknown','check-completion','existing-window','cleanup-blocked','survey','exam','video'].includes(state.stopReason) ? state.stopReason : null,
    // Do not export freeform message: Chrome/site error messages may contain identifiers.
    playerAttached: Number.isInteger(state.playerTab),
    courseVerified: !!state.course,
    playerSignal: SAFE_CODE.test(state.playerSignal || '') ? state.playerSignal : null,
    homeUnavailable: !!state.homeUnavailableSince,
    playerCheckFailures: state.playerCheckFailures || 0,
    transitionChecks:state.transition?.checks ?? null,
    transitionMaxChecks:state.transition?.maxChecks ?? null,
    transitionWaitSeconds:state.transition?.waitSeconds ?? null
  } : null;
  function navigation(n) {
    if (!n) return null;
    const number=v=>Number.isSafeInteger(v) && v>=0 && v<10000?v:null;
    return {profile:['learning-module','portal','hunet','generic'].includes(n.profile)?n.profile:'unknown',
      kind:['none','disabled','next','more','last','ambiguous','protected'].includes(n.kind)?n.kind:'unknown',
      footer:n.footer===true,page:number(n.page),total:number(n.total),count:number(n.count),complete:n.complete===true};
  }
  globalThis.LessonDiag = {navigation,MAX_EVENTS, KEY, safeEvent, tabPath, stateSummary};
})();
