// Isolated world, shared by both player probes. Keep source URLs in this
// document only. The worker always re-reads the player after a wake signal.
(() => {
  const seen=new WeakMap();
  let sequence=0;
  const touched=new WeakSet();
  const wake=()=>chrome.runtime.sendMessage({type:'MEDIA_CHANGED'}).catch(()=>{});
  // Record a user pause even when it happens before the first worker probe.
  if (typeof document!=='undefined') {
    for (const type of ['play','pause']) document.addEventListener?.(type,e=>{
      if (e.target?.matches?.('video, audio')) touched.add(e.target);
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
  // After a non-permission failure only, allow one known play overlay in
  // this exact player's container. Never search the whole page for "play".
  function playControl(media) {
    const shell=media.closest?.('.video-js,.plyr,.jwplayer');
    if (!shell || shell.querySelectorAll('video,audio').length!==1) return null;
    const controls=[...shell.querySelectorAll('button.vjs-big-play-button,button.plyr__control--overlaid[data-plyr="play"],.jw-display-icon-container .jw-icon-display')]
      .filter(el=>el.getClientRects().length && !el.disabled && !el.closest('form,[aria-disabled="true"],[hidden],[inert]') &&
        /^(play( video)?|재생|동영상 재생)$/i.test((el.getAttribute('aria-label')||el.title||el.textContent||'').trim()));
    return controls.length===1?controls[0]:null;
  }
  function inspect(media) {
    let item=seen.get(media);
    if (!item) {
      item={};
      seen.set(media,item);
      media.addEventListener?.('pause',()=>{item.paused=true;});
      media.addEventListener?.('seeking',()=>{item.last=null;});
      media.addEventListener?.('timeupdate',()=>{
        if (item.advanced || media.seeking || media.paused || item.src!==media.currentSrc) return;
        if (item.last!=null && media.currentTime>item.last && media.played?.length) {
          item.advanced=true;
          wake();
        }
        item.last=media.currentTime;
      });
      media.addEventListener?.('emptied',()=>{item.id=null;wake();});
      for (const type of ['ended','playing','pause','error']) media.addEventListener?.(type,wake);
    }
    if (!item.id || item.src!==media.currentSrc) {
      if (item.src!==undefined && item.src!==media.currentSrc) touched.delete(media);
      Object.assign(item,{attempted:false,retried:false,paused:false,advanced:false,last:null,result:undefined});
      item.src=media.currentSrc;
      item.id=++sequence;
    }
    const time=media.currentTime, length=media.duration;
    const valid=Number.isFinite(time) && time>=0 && Number.isFinite(length) && length>0;
    const status=media.error ? 'error' : !valid ? 'unknown' : media.seeking ? 'buffering' :
      media.ended && time>=length-0.25 && media.played?.length>0 ? 'ended' :
      media.paused ? 'paused' : media.readyState<3 ? 'buffering' : 'playing';
    const part=segment(media);
    const eligible=!touched.has(media) && !item.paused && status==='paused' &&
      !media.ended && media.played?.length===0 && time<length && part!=='unknown' &&
      media.readyState>=1 && typeof media.play==='function';
    return {mediaId:item.id,status,segment:part,canStart:eligible && !item.attempted,
      canControl:eligible && item.result==='failed' && !!playControl(media),
      canMute:eligible && item.result==='blocked' && !media.muted && media.tagName==='VIDEO',
      advanced:item.advanced,muted:!!media.muted,playResult:item.result};
  }
  function request(message,token,scan) {
    if (!token || message.documentToken!==token) return 'skipped';
    let target;
    const check=scan(media=>{target=media;});
    const retry=message.type==='RECHECK_PLAY';
    const control=!retry && message.control===true;
    const muted=!control && !retry && message.muted===true;
    const eligible=retry ? check.status==='playing' && !check.ended && !check.paused &&
      !target?.seeking && target?.currentTime===message.time && !seen.get(target)?.retried :
      control?check.canControl:muted?check.canMute:check.canStart;
    if (!check.ok || !target || !eligible || check.navigation?.kind==='protected' || check.mediaId!==message.mediaId) return 'skipped';
    if (target.checkVisibility && !target.checkVisibility({checkVisibilityCSS:true,checkOpacity:true})) return 'skipped';
    for (const doc of new Set([document,target.ownerDocument].filter(Boolean))) {
      if (doc.querySelector('input[type=password]') ||
          [...doc.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], .modal, .swal2-popup, .ui-dialog, .layerPopup')]
            .some(el=>el.getClientRects().length)) return 'skipped';
    }
    const item=seen.get(target);
    if (control) {
      const button=playControl(target);
      if (!button) return 'skipped';
      item.result='control-requested';
      button.click();
      return 'requested';
    }
    if (retry) {
      item.retried=true;
      try { Promise.resolve(target.play()).then(wake,wake); } catch {return 'skipped';}
      return 'requested';
    }
    item.attempted=true;
    item.result='pending';
    if (muted) target.muted=true;
    // Never block the worker on a browser permission prompt or a background tab.
    const finish=result=>{if(item.id===message.mediaId){item.result=result;wake();}};
    const fail=err=>{
      if (muted && item.id===message.mediaId && target.paused && item.src===target.currentSrc) target.muted=false;
      finish(muted?'muted-failed':err?.name==='NotAllowedError'?'blocked':'failed');
    };
    try { Promise.resolve(target.play()).then(()=>finish(muted?'muted':'started'),fail); }
    catch (err) {fail(err);}
    return 'requested';
  }
  globalThis.PlaybackObserver={inspect,request};
})();
