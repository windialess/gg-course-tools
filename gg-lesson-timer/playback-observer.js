// Isolated world, shared by both player probes. Keep source URLs in this
// document only. The worker always re-reads the player after a wake signal.
(() => {
  const seen=new WeakMap();
  let sequence=0;
  function segment(media) {
    const doc=media.ownerDocument;
    if (!doc) return 'single';
    const groups=doc.querySelectorAll('[data-playlist],.jw-playlist,.vjs-playlist');
    if (groups.length>1) return 'unknown';
    if (!groups.length) {
      // Hidden queued clips can look like a single visible video at an end.
      return doc.querySelectorAll('video, audio').length>1 ? 'unknown' : 'single';
    }
    const items=[...groups[0].querySelectorAll('[role="option"],.vjs-playlist-item,.jw-playlist-item')];
    const selected=items.filter(item=>item.matches('[aria-selected="true"],[aria-current="true"],.vjs-selected,.jw-option-active'));
    if (selected.length!==1) return 'unknown';
    return selected[0]===items.at(-1) ? 'last' : 'more';
  }
  function inspect(media) {
    let item=seen.get(media);
    if (!item) {
      item={};
      seen.set(media,item);
      const wake=()=>chrome.runtime.sendMessage({type:'MEDIA_CHANGED'}).catch(()=>{});
      media.addEventListener?.('emptied',()=>{item.id=null;wake();});
      for (const type of ['ended','playing','pause','error']) media.addEventListener?.(type,wake);
    }
    if (!item.id || item.src!==media.currentSrc) {
      item.src=media.currentSrc;
      item.id=++sequence;
    }
    const time=media.currentTime, length=media.duration;
    const valid=Number.isFinite(time) && time>=0 && Number.isFinite(length) && length>0;
    const status=media.error ? 'error' : !valid ? 'unknown' : media.seeking ? 'buffering' :
      media.ended && time>=length-0.25 && media.played?.length>0 ? 'ended' :
      media.paused ? 'paused' : media.readyState<3 ? 'buffering' : 'playing';
    return {mediaId:item.id,status,segment:segment(media)};
  }
  globalThis.PlaybackObserver={inspect};
})();
