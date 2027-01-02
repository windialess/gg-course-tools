// Top-level probe with an explicit, worker-authorized first play request. Only the worker can request a check for the
// newly opened child of a validated portal lesson. No URL or text is exported.
(() => {
  const url=new URL(location.href);
  if (url.origin!=='https://edu.gg.go.kr' || !url.pathname.startsWith('/study/') ||
      url.searchParams.get('method')==='popStartNew') return;
  const token=crypto.randomUUID();
  function probe(select) {
    let playback={},target;
    let mediaCount=0, frameCount=0, ended=false, signal='player-not-found';
    const docs=[document];
    for (const doc of docs) {
      const dialogs=doc.querySelectorAll('[role="dialog"], [role="alertdialog"], .modal, .layerPopup, .ui-dialog, .swal2-popup');
      const dialog=[...dialogs].find(el=>el.getClientRects().length);
      if (doc.querySelector('input[type=password]')?.getClientRects().length ||
          (dialog && /로그인|세션\s*만료/.test(dialog.textContent)))
        return {ok:false,signal:'login'};
      if (dialog) return {ok:false,signal:'dialog'};
      for (const video of doc.querySelectorAll('video')) {
        const rect=video.getBoundingClientRect();
        if (rect.width<240 || rect.height<135 || video.error || video.readyState<1) continue;
        mediaCount++;
        target=video;select?.(video);
        ended=video.ended===true;
        playback={...PlaybackObserver.inspect(video),paused:video.paused,currentTime:video.currentTime,duration:video.duration};
        signal='portal-video';
      }
      for (const frame of doc.querySelectorAll('iframe,frame')) {
        frameCount++;
        const rect=frame.getBoundingClientRect();
        if (rect.width<240 || rect.height<135 || docs.length>=8) continue;
        try {
          const inner=frame.contentDocument;
          if (inner && !docs.includes(inner)) docs.push(inner);
        } catch { /* Cross-origin frames cannot confirm playback. */ }
      }
    }
    return {ok:mediaCount===1,signal,mediaCount,frameCount,ended,navigation:globalThis.NavigationDetector?.scan(target).facts,...(mediaCount===1?playback:{})};
  }
  chrome.runtime.onMessage.addListener((message,_sender,respond)=>{
    if (message?.type==='NEXT_CONTENT')
      return respond({result:NavigationDetector.advance(message,token,probe)});
    if (message?.type==='REQUEST_PLAY' || message?.type==='RECHECK_PLAY')
      return respond({result:PlaybackObserver.request(message,token,probe)});
    if (['CHECK_PLAYER','DIAG_PLAYER'].includes(message?.type)) respond({...probe(),documentToken:token});
  });
  let announced=false;
  const ready=()=>chrome.runtime.sendMessage({type:'PORTAL_PLAYER_LOADED'}).catch(()=>{});
  // Media in a nested frame may appear after the outer document is loaded.
  function retry(i=0) {
    const delays=[1000,1000,2000,3000,3000,3000,3000,3000,3000,3000,3000];
    if (announced || i>=delays.length) return;
    setTimeout(()=>{
      const check=probe();
      if (check.ok || check.signal==='login') { announced=true; ready(); }
      else retry(i+1);
    },delays[i]);
  }
  document.addEventListener('loadedmetadata',ready,{capture:true,once:true});
  ready();
  if (typeof setTimeout==="function") retry();
})();
