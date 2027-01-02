// Isolated world, shared by both player probes. Keep source URLs in this
// document only. The worker always re-reads the player after a wake signal.
(() => {
  const seen=new WeakMap();
  let sequence=0;
  let attempted=false, interacted=false;
  const wake=()=>chrome.runtime.sendMessage({type:'MEDIA_CHANGED'}).catch(()=>{});
  // Record a user pause even when it happens before the first worker probe.
  if (typeof document!=='undefined') {
    for (const type of ['play','pause']) document.addEventListener?.(type,e=>{
      if (e.target?.matches?.('video, audio')) interacted=true;
    },true);
  }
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
      media.addEventListener?.('pause',()=>{item.paused=true;});
      media.addEventListener?.('emptied',()=>{item.id=null;wake();});
      for (const type of ['ended','playing','pause','error']) media.addEventListener?.(type,wake);
    }
    if (!item.id || item.src!==media.currentSrc) {
      item.result=undefined;
      item.src=media.currentSrc;
      item.id=++sequence;
    }
    const time=media.currentTime, length=media.duration;
    const valid=Number.isFinite(time) && time>=0 && Number.isFinite(length) && length>0;
    const status=media.error ? 'error' : !valid ? 'unknown' : media.seeking ? 'buffering' :
      media.ended && time>=length-0.25 && media.played?.length>0 ? 'ended' :
      media.paused ? 'paused' : media.readyState<3 ? 'buffering' : 'playing';
    const part=segment(media);
    const canStart=!attempted && !interacted && !item.paused && status==='paused' &&
      !media.ended && media.played?.length===0 && time<length && part==='single' &&
      media.readyState>=1 && typeof media.play==='function';
    return {mediaId:item.id,status,segment:part,canStart,playResult:item.result};
  }
  function request(message,token,scan) {
    if (!token || message.documentToken!==token || attempted) return 'skipped';
    let target;
    const check=scan(media=>{target=media;});
    if (!check.ok || !target || !check.canStart || check.mediaId!==message.mediaId) return 'skipped';
    if (target.checkVisibility && !target.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})) return 'skipped';
    for (const doc of new Set([document,target.ownerDocument].filter(Boolean))) {
      if (doc.querySelector('input[type=password]') ||
          [...doc.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], .modal, .swal2-popup, .ui-dialog, .layerPopup')]
            .some(el=>el.getClientRects().length)) return 'skipped';
    }
    const item=seen.get(target);
    attempted=true;
    // Never block the worker on a browser permission prompt or a background tab.
    const finish=result=>{if(item.id===message.mediaId){item.result=result;wake();}};
    const fail=err=>finish(err?.name==='NotAllowedError'?'blocked':'failed');
    try { Promise.resolve(target.play()).then(()=>finish('started'),fail); }
    catch (err) {fail(err);}
    return 'requested';
  }
  globalThis.PlaybackObserver={inspect,request};
})();
