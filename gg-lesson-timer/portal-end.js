// Native portal courses may post credit only after the player unloads.
// Closing this tab never advances the queue. Only a fresh site row can do so.
(() => {
  function snapshot(check) {
    if (check?.signal!=='portal-video' || check.mediaCount!==1) return null;
    const seconds=n=>Number.isFinite(n) && n>=0 ? Math.floor(n) : null;
    return {ended:check.ended===true,paused:typeof check.paused==='boolean'?check.paused:null,
      currentSeconds:seconds(check.currentTime),durationSeconds:seconds(check.duration)};
  }
  async function handle(s,home,check) {
    const now=Date.now();
    if (!EndPolicy.eligible(s,now)) return;
    if (s.mode==='playback' && s.portalEnd?.retryAt>now) return;
    const row=s.queue[s.index];
    const current=home.data.rows.find(r=>r.number===row.number);
    const previous=s.portalEnd;
    const media=snapshot(check) || (s.mode==='playback' ? PlayerSession.playback(check) : null);
    const info=s.portalEnd={media,siteComplete:!!current?.complete,
      attempts:previous?.attempts||0,reason:EndPolicy.decide(s,now)};
    s.awaitingClose=true;
    if (!current || (!current.native && !current.complete && s.mode!=='playback')) info.reason='row-changed';
    else if (!media || !check.ok || !s.playerToken || check.documentToken!==s.playerToken) info.reason='manual';
    else if (info.attempts>=3 && s.mode!=='playback') info.reason='close-failed';
    else {
      // Recheck the same video, top-level document and tab after the prior
      // asynchronous storage writes. Never infer an end from time alone.
      info.reason='binding-changed';
      try {
        const id=s.playerTab;
        const latest=await messageTab(id,{type:'CHECK_PLAYER'});
        if (latest?.signal==='login') return pauseForLogin(s);
        const tab=await chrome.tabs.get(id);
        if (latest?.ok && (s.mode==='playback' ? EndPolicy.unchanged(s,latest) : snapshot(latest)) && (!media.ended || latest.ended===true) && Number.isInteger(check.mediaId) && latest.mediaId===check.mediaId &&
            latest.documentToken===s.playerToken && !tab.pendingUrl && tab.status==='complete' &&
            (s.mode==='playback'?nativePlayer(s,tab):nativePlayer(s,tab)?.portal) && id!==s.homeTab) {
          info.attempts++;
          info.reason='closing';
          if (s.mode==='playback') info.retryAt=now+30000;
          await record('portal-end-close',{chapterNumber:row.number,attempt:info.attempts,
            reason:info.siteComplete?'credited':'await-credit'});
          await write(s);
          if (s.mode==='playback') {
            const finalCheck=await messageTab(id,{type:'CHECK_PLAYER'});
            if (!EndPolicy.unchanged(s,finalCheck)) {
              s.observation=null;
              s.awaitingClose=false;
              s.portalEnd=null;
              return write(s);
            }
          }
          const finalTab=await chrome.tabs.get(id);
          if (!finalTab.pendingUrl && finalTab.status==='complete' && finalTab.url===tab.url &&
              !masterOff && (s.mode==='playback'?nativePlayer(s,finalTab):nativePlayer(s,finalTab)?.portal)) {
            await HunetSequence.remove(id);
            return;
          }
          info.reason='binding-changed';
        }
      } catch {
        info.reason=info.attempts>=3?'close-failed':'recheck';
      }
    }
    if (info.reason!==previous?.reason) {
      await record('portal-end-wait',{chapterNumber:row.number,reason:info.reason,attempt:info.attempts});
    }
    await write(s);
  }
  globalThis.PortalEnd={snapshot,handle};
})();
