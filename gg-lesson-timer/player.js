// A player is only confirmed by actual media/known player controls or a
// recognizable media frame. A URL alone is never enough to start the timer.
(() => {
  // Broad manifest match is intentional. Ignore learning lists and every page
  // that does not have a validated Hunet course/chapter player URL.
  const currentLesson = globalThis.LessonCore?.playerInfo(location.href);
  if (!currentLesson) return;
  const token = crypto.randomUUID();
  const launchTag=/^lesson_timer_([a-f0-9]{32})$/.exec(globalThis.name)?.[1];
  let reported = false;
  function inspectPlayback(select) {
    const documents = [document];
    const visibleMedia = [];
    for (const doc of documents) {
      for (const element of doc.querySelectorAll('video, audio')) {
        const bounds=element.getBoundingClientRect?.();
        if (!bounds || bounds.width===0 || bounds.height===0 || element.readyState<1 || element.error ||
            !Number.isFinite(element.duration) || element.duration<=0) continue;
        visibleMedia.push(element);
      }
      for (const frame of doc.querySelectorAll('iframe[src], frame[src]')) {
        if (documents.length>=8) break;
        try {
          const bounds=frame.getBoundingClientRect();
          const nested=frame.contentDocument;
          if (bounds.width>=240 && bounds.height>=135 && nested && !documents.includes(nested)) documents.push(nested);
        } catch { /* Frame playback is unavailable outside this document's origin. */ }
      }
    }
    if (visibleMedia.length!==1) return {};
    const media=visibleMedia[0];
    select?.(media);
    return {...PlaybackObserver.inspect(media),ended:media.ended===true,paused:media.paused===true,
      currentTime:media.currentTime,duration:media.duration};
  }
  const knownFrames = new Set(['/Study/Module/Main.aspx','/Mov/Player/Default.aspx','/Study/Mov/JWplayer.aspx']);
  function probe() {
    const dialogs = [...document.querySelectorAll('[role="alertdialog"], [role="dialog"], .modal, .swal2-popup, .ui-dialog, .layerPopup')];
    if (document.querySelector('input[type=password]') ||
        dialogs.some(dialog => dialog.getClientRects().length && LessonCore.isLoginNotice(dialog.textContent))) {
      return {ok:false, signal:'login', mediaCount:0, frameCount:0};
    }
    const media = [...document.querySelectorAll('video, audio, embed, object')];
    const frames = [...document.querySelectorAll('iframe[src], frame[src]')];
    if (media.length) return {ok:true, signal:'media', mediaCount:media.length, frameCount:frames.length};
    for (const frame of frames) {
      try {
        const u = new URL(frame.getAttribute('src'), location.href);
        const info = LessonCore.playerInfo(u.href);
        if (info?.course === currentLesson.course && info.chapter === currentLesson.chapter) {
          const rect = frame.getBoundingClientRect();
          if (rect.width >= 320 && rect.height >= 180) return {ok:true, signal:'matching-frame', mediaCount:0, frameCount:frames.length};
        }
        if (u.origin === location.origin && (knownFrames.has(u.pathname) || frame.name === 'main' && u.pathname !== '/' && !/\/(Controls|Security|Login)\//i.test(u.pathname))) {
          return {ok:true, signal:'known-frame', mediaCount:0, frameCount:frames.length};
        }
      } catch {}
    }
    // The LearningModule template may render the video in an iframe hosted
    // separately. Require a sizable visible video frame, not a hidden tracker.
    if (/^\/LearningModule(?:\/|$)/i.test(location.pathname)) {
      const sizable = frames.find(f => {
        const r=f.getBoundingClientRect();
        return r.width >= 320 && r.height >= 180 && !/login|security/i.test(f.getAttribute('src') || '');
      });
      if (sizable) return {ok:true, signal:'visible-frame', mediaCount:0, frameCount:frames.length};
    }
    const controls = document.querySelector('.jwplayer, .video-js, .plyr, .vjs-control-bar, .jw-controls, [data-player]');
    if (controls && controls.getBoundingClientRect().width >= 200) return {ok:true, signal:'player-controls', mediaCount:0, frameCount:frames.length};
    return {ok:false, signal:'player-not-found', mediaCount:0, frameCount:frames.length};
  }
  function snapshot(select) {
    let media;
    const data={...probe(),...inspectPlayback(el=>{media=el;select?.(el);})};
    data.navigation=globalThis.NavigationDetector?.scan(media).facts;
    return {...data,launchTag,documentToken:token};
  }
  chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type==='NEXT_CONTENT')
      return respond({result:NavigationDetector.advance(message,token,snapshot)});
    if (message?.type==='REQUEST_PLAY' || message?.type==='RECHECK_PLAY') {
      const result=PlaybackObserver.request(message,token,snapshot);
      return respond({result});
    }
    if (['CHECK_PLAYER','DIAG_PLAYER'].includes(message?.type)) respond(snapshot());
  });
  let attempts = 0;
  async function report() {
    if (reported) return;
    const check = probe();
    if (check.ok) {
      try {await chrome.runtime.sendMessage({type:'PLAYER_READY', launchTag, signal:check.signal, documentToken:token}); reported = true;} catch {}
    } else if (check.signal === 'login') {
      try {await chrome.runtime.sendMessage({type:'LOGIN_NOTICE',source:'player-probe'}); reported = true;} catch {}
    } else if (attempts % 5 === 0) {
      chrome.runtime.sendMessage({type:'PLAYER_PROBE', signal:check.signal, frameCount:check.frameCount}).catch(() => {});
    }
    if (!reported && ++attempts < 65) setTimeout(report, 2000);
  }
  document.addEventListener?.('loadedmetadata',()=>{
    if (reported) chrome.runtime.sendMessage({type:'MEDIA_CHANGED'}).catch(()=>{});
  },true);
  report();
})();
