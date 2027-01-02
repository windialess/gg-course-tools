// One reservation per play attempt. The page revalidates the exact media
// before acting, including for the optional muted retry.
const MediaController=(()=>{
  function authorized(s,tab,c) {
    if (masterOff || s.phase!=='waiting' || s.mode!=='playback' || !s.playerToken ||
        c.documentToken!==s.playerToken || !tab || tab.id!==s.playerTab || tab.pendingUrl) return false;
    if (isNative(s)) return !s.run?.allComplete && !!nativePlayer(s,tab);
    const p=s.run?.players.at(-1);
    // Home credit may arrive before every clip is done. Keep the credit
    // intact, and allow only a proven in-lesson transition on the owned tab.
    if (p?.credited || s.run?.allComplete) {
      const q=s.content;
      if (!q || q.pending || c.navigation?.profile!=='learning-module' ||
          !Number.isInteger(c.mediaId) || q.media!==c.mediaId || q.used.includes('m'+c.mediaId) ||
          !(q.following===c.mediaId || (c.status==='ended' && c.ended &&
            c.navigation.kind==='next' && (c.advanced || s.observation?.advanced)))) return false;
    }
    return !!(p && p.index===s.index && p.tag===c.launchTag && p.token===s.playerToken &&
              PlayerSession.matches(s,p,tab,true));
  }
  async function observe(s,tab,c,now) {
    const chapterNumber=s.queue[s.index].number;
    if (s.autoPlay==='requested' || s.autoPlay==='muted-requested') {
      if (!['started','blocked','failed','muted','muted-failed'].includes(c.playResult)) return;
      if (s.autoPlay==='muted-requested' && c.playResult==='blocked') return;
      s.autoPlay=c.playResult;
      await record('auto-play',{chapterNumber,result:s.autoPlay});
    }
    const muted=s.autoPlay==='blocked' && s.allowMuted && c.canMute===true;
    const control=s.autoPlay==='failed' && c.canControl===true;
    if (s.autoPlay && !muted && !control) return;
    if (c.status==='playing' || c.status==='ended') {s.autoPlay='observed';return;}
    if (!authorized(s,tab,c) || !c.ok || !(control || muted || c.canStart) || c.status!=='paused' ||
        !Number.isInteger(c.mediaId) || now-(s.clipStartedAt??s.startedAt)>60000 ||
        c.navigation?.kind==='protected' || s.content?.pending) return;
    s.autoPlay=control?'control-requested':muted?'muted-requested':'requested';
    await write(s);
    if (masterOff) return;
    try {
      const reply=await messageTab(s.playerTab,{type:'REQUEST_PLAY',documentToken:s.playerToken,
        mediaId:c.mediaId,muted:!!muted,control},s.playerDocument);
      if (reply?.result!=='requested') s.autoPlay='skipped';
    } catch {s.autoPlay='unconfirmed';}
    await record('auto-play',{chapterNumber,result:s.autoPlay});
  }
  return {observe,authorized};
})();
