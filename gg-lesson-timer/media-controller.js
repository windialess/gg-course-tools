// One reservation per play attempt. The page revalidates the exact media
// before acting, including for the optional muted retry.
const MediaController=(()=>{
  async function observe(s,tab,c,now) {
    const chapterNumber=s.queue[s.index].number;
    if (s.autoPlay==='requested' || s.autoPlay==='muted-requested') {
      if (!['started','blocked','failed','muted','muted-failed'].includes(c.playResult)) return;
      if (s.autoPlay==='muted-requested' && c.playResult==='blocked') return;
      s.autoPlay=c.playResult;
      await record('auto-play',{chapterNumber,result:s.autoPlay});
    }
    const muted=s.autoPlay==='blocked' && s.allowMuted && c.canMute===true;
    if (s.autoPlay && !muted) return;
    if (c.status==='playing' || c.status==='ended') {s.autoPlay='observed';return;}
    if (masterOff || !c.ok || !(muted || c.canStart) || c.status!=='paused' ||
        !Number.isInteger(c.mediaId) || !s.playerToken || c.documentToken!==s.playerToken ||
        !tab || tab.pendingUrl || now-(s.clipStartedAt??s.startedAt)>60000 || s.run?.allComplete) return;
    if (isNative(s)) {
      if (!nativePlayer(s,tab)) return;
    } else {
      const p=s.run?.players.at(-1);
      if (!p || p.credited || p.index!==s.index || p.tag!==c.launchTag ||
          !PlayerSession.matches(s,p,tab,true)) return;
    }
    s.autoPlay=muted?'muted-requested':'requested';
    await write(s);
    if (masterOff) return;
    try {
      const reply=await messageTab(s.playerTab,{type:'REQUEST_PLAY',documentToken:s.playerToken,
        mediaId:c.mediaId,muted:!!muted},s.playerDocument);
      if (reply?.result!=='requested') s.autoPlay='skipped';
    } catch {s.autoPlay='unconfirmed';}
    await record('auto-play',{chapterNumber,result:s.autoPlay});
  }
  return {observe};
})();
