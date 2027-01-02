// Re-observe first. A single retry can nudge a player which still reports
// playing but whose clock has stopped. A user pause never enters this path.
const PlaybackRecovery=(()=>{
  async function observe(s,tab,c,now) {
    const old=s.playHealth;
    const moving=c.status==='playing' && c.paused===false && c.ended===false &&
      Number.isInteger(c.mediaId) && Number.isFinite(c.currentTime);
    if (!moving || s.content?.pending || c.navigation?.kind==='protected') {
      s.playHealth=null;
      return;
    }
    const changed=!old || old.id!==c.mediaId || c.currentTime!==old.time || now-old.checked>90000;
    if (changed) {
      s.playHealth={id:c.mediaId,time:c.currentTime,since:now,checked:now,stalled:false};
      if (old?.stalled && old.id===c.mediaId && c.currentTime>old.time)
        await record('playback-resumed',{chapterNumber:s.queue[s.index].number});
      if (!c.advanced) await chrome.alarms.create(DEADLINE,{when:now+5000});
      return;
    }
    old.checked=now;
    if (now-old.since<15000) {
      await chrome.alarms.create(DEADLINE,{when:old.since+15000});
      return;
    }
    old.stalled=true;
    // An initial request with no progress is not evidence of interrupted playback.
    if (!c.advanced && !(c.currentTime>0)) return;
    if (s.retryMedia===c.mediaId || !c.ok || !MediaController.authorized(s,tab,c)) return;
    s.retryMedia=c.mediaId;
    await write(s);
    if (masterOff) return;
    let result='unconfirmed';
    try {
      const reply=await messageTab(s.playerTab,{type:'RECHECK_PLAY',documentToken:s.playerToken,
        mediaId:c.mediaId,time:c.currentTime},s.playerDocument);
      result=reply?.result==='requested'?'requested':'skipped';
    } catch { /* Wait for the existing heartbeat. */ }
    await record('playback-stalled',{result,chapterNumber:s.queue[s.index].number});
    if (!masterOff) await chrome.alarms.create(DEADLINE,{when:now+5000});
  }
  return {observe};
})();
