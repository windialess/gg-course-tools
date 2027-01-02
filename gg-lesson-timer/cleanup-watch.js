// Browser-side fallback for an unresponsive Hunet renderer. No page script,
// prompt acceptance, window-wide removal or synthetic credit is involved.
const CLEANUP_WATCH='lesson-cleanup-watch';
async function armCleanup(s) {
  const p=s.run?.players?.at(-1);
  if (!s.run?.sequential || !p?.owned || !s.playerDocument) return;
  if (s.mode==='playback' && (!p.elapsed || !s.observation?.final)) return;
  p.deadline=s.mode==='playback' ? Date.now() : s.dueAt;
  await chrome.alarms.create(CLEANUP_WATCH,{when:EndPolicy.cleanupAt(s,p),periodInMinutes:0.5});
}
async function cleanupWatch() {
  await switchReady;
  const s=await read(), p=s?.run?.players?.at(-1);
  const failed=s?.phase==='stopped' && ['error','video','cleanup-blocked'].includes(s.stopReason);
  if (masterOff || !s?.run?.sequential || !p?.owned || !s.playerDocument ||
      p.closed || p.tab!==s.playerTab || p.index!==s.index || p.token!==s.playerToken ||
      !Number.isFinite(p.deadline) || (!failed && !['waiting','cleaning'].includes(s.phase)))
    return chrome.alarms.clear(CLEANUP_WATCH);
  const now=Date.now();
  const due=EndPolicy.cleanupAt(s,p);
  if (due===null || now<due || now<p.retryForceAt) return;
  // Let the regular wake logic account for sleep before using the deadline.
  if (s.phase==='waiting' && now-s.lastBeat>90000) return checkAlarm();
  const tab=(await chrome.tabs.query({})).find(t=>t.id===p.tab);
  if (tab) {
    if (!PlayerSession.matches(s,p,tab,true,true)) return;
    const frame=await chrome.webNavigation.getFrame({tabId:p.tab,frameId:0});
    if (!frame || frame.documentId!==s.playerDocument || frame.errorOccurred ||
        frame.documentLifecycle!=='active' || frame.url!==tab.url) return;
    // A stalled page might already have resumed or switched to another clip.
    if (s.mode==='playback') {
      const check=await messageTab(p.tab,{type:'CHECK_PLAYER'},s.playerDocument);
      if (!EndPolicy.unchanged(s,check) || check.launchTag!==p.tag) return;
    }
    const latest=await chrome.tabs.get(p.tab);
    if (latest.url!==tab.url || !PlayerSession.matches(s,p,latest,true,true) || masterOff) return;
    p.retryForceAt=now+60000;
    await write(s);
    if (masterOff) return;
    try { await HunetSequence.remove(p.tab); }
    catch {await record('close-player',{chapterNumber:p.number,result:'force-retry'});return;}
    if ((await chrome.tabs.query({})).some(t=>t.id===p.tab)) return;
  }
  if (masterOff) return;
  p.closed=tab?'removed':'gone';
  s.playerTab=null;
  s.playerClosed=true;
  s.stopReason=null;
  await record('close-player',{chapterNumber:p.number,result:tab?'force-closed':'gone'});
  await chrome.alarms.clear(CLEANUP_WATCH);
  await chrome.alarms.create(HEARTBEAT,{periodInMinutes:0.5});
  await HunetSequence.settle(s);
}
