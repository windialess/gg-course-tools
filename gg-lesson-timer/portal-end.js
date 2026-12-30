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
    const row=s.queue[s.index];
    const current=home.data.rows.find(r=>r.number===row.number);
    const previous=s.portalEnd;
    const media=snapshot(check);
    const info=s.portalEnd={media,siteComplete:!!current?.complete,
      attempts:previous?.attempts||0,reason:'waiting-video',
      lastProgressAt:!previous || media?.currentSeconds!==previous.media?.currentSeconds
        ? now : previous.lastProgressAt};
    s.awaitingClose=true;
    if (!current || (!current.native && !current.complete)) info.reason='row-changed';
    else if (!media) info.reason='manual';
    else if (!media.ended) {
      if (media.paused) info.reason='paused';
      else if (now-info.lastProgressAt>=180000) info.reason='stalled';
    } else if (info.attempts>=3) info.reason='close-failed';
    else {
      // Recheck the exact video, top-level document and tab after the prior
      // asynchronous storage writes. Never infer an end from time alone.
      info.reason='binding-changed';
      try {
        const id=s.playerTab;
        const latest=await messageTab(id,{type:'CHECK_PLAYER'});
        if (latest?.signal==='login') return pauseForLogin(s);
        const tab=await chrome.tabs.get(id);
        if (latest?.ok && snapshot(latest)?.ended && Number.isInteger(check.mediaId) && latest.mediaId===check.mediaId &&
            latest.documentToken===s.playerToken && !tab.pendingUrl && tab.status==='complete' &&
            nativePlayer(s,tab)?.portal && id!==s.homeTab) {
          info.attempts++;
          info.reason='closing';
          await record('portal-end-close',{chapterNumber:row.number,attempt:info.attempts,
            reason:info.siteComplete?'credited':'await-credit'});
          await write(s);
          const finalTab=await chrome.tabs.get(id);
          if (!finalTab.pendingUrl && finalTab.status==='complete' && finalTab.url===tab.url &&
              nativePlayer(s,finalTab)?.portal) {
            await chrome.tabs.remove(id);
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
