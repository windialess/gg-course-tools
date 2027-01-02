// Per-run registry. Browser capabilities (tab IDs, document tokens and launch
// tags) stay in storage.session. Only summary() may leave the worker for logs.
(() => {
  const create = () => ({id:crypto.randomUUID(), players:[], progress:null});
  const pending = run => run.players.filter(p=>!p.closed);
  function attach(s, tab, tag) {
    const row=s.queue[s.index];
    for (const old of pending(s.run)) {
      if (old.tab===tab.id) old.closed='reused';
    }
    // Chromium can omit openerTabId on a separate popup window. A conflicting
    // opener is never allowed. A missing opener still needs the exact one-use
    // tag, a creation event for this request and the matching document.
    const owned=!!s.launchTag && tag===s.launchTag && !!s.playerToken &&
      tab.id!==s.homeTab && (tab.openerTabId==null || tab.openerTabId===s.homeTab) && s.createdTabIds.includes(tab.id);
    s.run.players.push({tab:tab.id,opener:tab.openerTabId??null,tag:s.launchTag,token:s.playerToken,owned,
      index:s.index,number:row.number,chapter:row.chapter,course:s.course,
      attachedAt:Date.now(),attempts:0,credited:false,elapsed:false});
  }
  function observe(s, home) {
    const data=home?.data;
    if (!home?.ok || data?.fingerprint!==s.fingerprint || !data.rows?.length) return false;
    const all=data.rows.every(r=>r.complete);
    s.run.progress=Number.isInteger(data.progress)?data.progress:null;
    s.run.observedAt=Date.now();
    s.run.allComplete=data.progress==null?all:data.progress===100;
    for (const p of s.run.players) {
      const row=data.rows.find(r=>r.number===p.number && (!r.chapter || r.chapter===p.chapter));
      p.credited=!!row?.complete || data.progress===100;
      p.completionDate=row?.completionDate || null;
    }
    return true;
  }
  function matches(s,p,tab,release=false,dialog=false) {
    if (!p.owned || (!p.elapsed && !release) || p.closed || p.tab===s.homeTab || tab?.id!==p.tab ||
        tab.pendingUrl || (tab.openerTabId!=null && tab.openerTabId!==s.homeTab) || (!dialog && tab.status==='loading')) return false;
    const info=LessonCore.playerInfo(tab.url);
    return info?.course===p.course && info?.chapter===p.chapter;
  }
  function samePlayerShell(s,check) {
    const p=s.run?.players?.at(-1);
    return !!(s.run?.sequential && p?.owned && !p.closed && p.tab===s.playerTab &&
      p.token && p.token===check?.documentToken && p.tag && p.tag===check.launchTag &&
      check.signal==='player-not-found');
  }
  function playback(check) {
    if (!check?.ok || !Number.isInteger(check.mediaId)) return null;
    const seconds=value=>Number.isFinite(value) && value>=0 ? Math.floor(value) : null;
    return {ended:check.ended===true,paused:check.paused===true,
      currentSeconds:seconds(check.currentTime),durationSeconds:seconds(check.duration)};
  }
  async function close(s, p, api, release=false) {
    if (!p.owned || (!s.run.sequential && p.attempts>=4) || p.nextAt>Date.now()) return;
    try {
      const tab=await api.get(p.tab);
      if (!matches(s,p,tab,release)) {
        // Loading and pending navigation are observations, not revocation.
        // No close until the URL, opener, document and launch tag all agree.
        if (!s.run.sequential) p.owned=false;
        p.reason=tab?.pendingUrl || tab?.status==='loading' ? 'loading' : 'changed-tab';
      } else {
        const check=await api.probe(p.tab);
        if (check?.signal==='login') return 'login';
        if (!release && s.mode==='playback' && !EndPolicy.unchanged(s,check)) return 'reobserve';
        if ((!check?.ok && !samePlayerShell(s,check)) || !check.documentToken) throw Error('no-response');
        if (check.documentToken!==p.token || check.launchTag!==p.tag) {
          p.owned=false;
          p.reason='changed-document';
        } else if (!matches(s,p,await api.get(p.tab),release)) {
          p.reason='changed-tab';
        } else {
          p.attempts++;
          await api.remove(p.tab);
          p.closed='removed';
          if (p.tab===s.playerTab) s.playerClosed=true;
        }
      }
    } catch {
      p.reason='close-failed';
      p.nextAt=Date.now()+30000;
    }
    await api.log('close-player',{chapterNumber:p.number,attempt:p.attempts,
      result:p.closed?'ok':p.reason});
  }
  // Legacy runs may already own several windows. Reconcile them without
  // extending the close-before-credit rule to historical video documents.
  async function sweep(s, api, ending=false) {
    for (const p of pending(s.run).reverse()) {
      if (!ending && (p.index>=s.index || p.tab===s.playerTab || !p.credited)) continue;
      if (!p.elapsed || (p.index!==s.index && !p.credited)) {
        p.reason='await-credit';
        continue;
      }
      if (await close(s,p,api)==='login') return 'login';
    }
  }
  function reconcile(run,tabs) {
    const ids=new Set(tabs.map(t=>t.id));
    for (const p of pending(run)) if (!ids.has(p.tab)) p.closed='gone';
  }
  function summary(run) {
    if (!run) return null;
    return {id:run.id,progress:run.progress,observedAt:run.observedAt||null,allComplete:!!run.allComplete,
      remaining:pending(run).length,checks:run.checks||0,nextAt:run.nextAt||null,
      players:run.players.map(p=>({chapterNumber:p.number,attachedAt:p.attachedAt,
        owned:p.owned,elapsed:p.elapsed,credited:p.credited,attempts:p.attempts,
        completionDate:/^\d{4}-\d{2}-\d{2}$/.test(p.completionDate)?p.completionDate:null,
        playback:p.playback||null,
        status:p.closed || p.reason || (p.owned?'attached':'protected')}))};
  }
  globalThis.PlayerSession={create,pending,matches,samePlayerShell,attach,observe,sweep,close,playback,reconcile,summary};
})();
