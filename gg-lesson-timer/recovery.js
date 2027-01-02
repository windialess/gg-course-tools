// A Chrome session can end with no shutdown callback. Never persist tab
// handles across browser launches or infer study time from elapsed wall time.
(() => {
  function wake(s,now) {
    if (now>=s.lastBeat && now-s.lastBeat<=90000) return 'normal';
    if (s.phase==='waiting' && s.mode==='playback') {
      s.observation=null;
      s.lastBeat=now;
      return 'verify';
    }
    if ((!s.run && !(s.provider==='portal' && s.playerToken && s.playerTab!=null)) || s.phase!=='waiting' || !Number.isFinite(s.dueAt) || now<s.lastBeat) return 'stop';
    // Exclude the whole unobserved interval, including the time before sleep.
    s.dueAt+=now-s.lastBeat;
    s.lastBeat=now;
    return 'verify';
  }
  globalThis.LessonRecovery={wake};
})();

// Serialize reservations with START/STOP. Store only in extension session.
// No timer credit, window deletion or direct launch is performed here.
async function reserveHomeRecovery(message,sender) {
  const denied={ok:false};
  const tab=sender.tab;
  if (!tab || sender.frameId!==0 || !isHome(sender.url) || sender.url!==tab.url ||
      !['retry','credit','video','unsupported'].includes(message.reason)) return denied;
  const s=await read();
  if (LessonCore.active(s) || (s?.nonce===message.nonce &&
      ['user','global-stop','skipped','daily-limit','exam','survey','cleanup-blocked'].includes(s.stopReason))) return denied;
  const scan=await messageTab(tab.id,{type:'SCAN_LESSONS',readOnly:true});
  if (!scan?.ok || scan.nonce!==message.nonce || scan.data.fingerprint!==message.fingerprint ||
      scan.data.dailyQuotaNotice || await currentDailyBlock(message.fingerprint)) return denied;
  const first=scan.data.rows.find(r=>!r.complete);
  if (!first || (scan.data.dailyLimit && scan.data.completedToday>=scan.data.dailyLimit)) return denied;
  const tabs=await chrome.tabs.query({});
  if (tabs.some(t=>t.id!==tab.id && !auxiliaryTab(t) &&
      (t.openerTabId===tab.id || isPlayer(t.pendingUrl||t.url) ||
       /^https:\/\/edu\.gg\.go\.kr\/study\//i.test(t.pendingUrl||t.url||'') && !isHome(t.url)))) return denied;
  const key='homeRetries';
  const now=Date.now();
  const entries=((await chrome.storage.session.get([key]))[key]||[]).filter(x=>now-x.at<600000);
  const prior=entries.filter(x=>x.course===message.fingerprint && x.number===first.number);
  if (prior.length>=2 || prior.some(x=>x.nonce===message.nonce || now-x.at<15000)) return denied;
  const fresh=await chrome.tabs.get(tab.id);
  if (!fresh || fresh.pendingUrl || fresh.url!==sender.url || fresh.status!=='complete') return denied;
  entries.push({course:message.fingerprint,number:first.number,nonce:message.nonce,at:now});
  await chrome.storage.session.set({[key]:entries.slice(-80)});
  return {ok:true,number:first.number};
}
