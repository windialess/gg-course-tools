// One state per lesson in storage.session. Never click from a timer callback
// in the page. A follow-up alarm must go through the whole worker check again.
const ContentSequence=(()=>{
  const wait=async(now,ms)=>chrome.alarms.create(DEADLINE,{when:now+ms});
  function documentPage(c) {
    const n=c?.navigation;
    return c?.signal==='player-not-found' && c.mediaCount===0 && c.frameCount===0 &&
      n?.complete===true && n.page>0 && n.page<n.total && n.kind==='next';
  }
  // Some LearningModule transitions replace the document, restarting the
  // media counter at 1. A different token alone never proves continuation.
  async function reconnect(s,tab,c,now) {
    const q=s.content, start=q?.pending, p=s.run?.players.at(-1);
    if (masterOff || s.mode!=='playback' || !s.run?.sequential || !start?.clicked ||
        start.profile!=='learning-module' || now-start.at<0 || now-start.at>60000 ||
        !s.playerDocument || !s.playerToken || !p?.owned || p.token!==s.playerToken ||
        p.tab!==s.playerTab || p.index!==s.index || p.elapsed || !p.tag || p.tag!==c?.launchTag ||
        !PlayerSession.matches(s,p,tab,true) || tab.status!=='complete' ||
        !/^https:\/\/smartlearning\.hunet\.co\.kr\/LearningModule\/?(?:[?#]|$)/i.test(tab.url) ||
        !c.ok || !c.documentToken || c.documentToken===s.playerToken ||
        !Number.isInteger(c.mediaId) || c.navigation?.profile!=='learning-module' ||
        !['none','more','last','disabled','next'].includes(c.navigation.kind) ||
        !['paused','playing','buffering'].includes(c.status) || c.ended ||
        !Number.isFinite(c.duration) || c.duration<=0 || !Number.isFinite(c.currentTime) ||
        c.currentTime<0 || c.currentTime>=c.duration || c.segment==='unknown') return null;
    const nextPage=start.page>0 && c.navigation.page===start.page+1 && c.navigation.total===start.total;
    if (!nextPage && !(Number.isFinite(start.duration) && Math.abs(c.duration-start.duration)>=1)) return null;
    try {
      const frame=await chrome.webNavigation.getFrame({tabId:tab.id,frameId:0});
      if (!frame?.documentId || frame.documentId===s.playerDocument || frame.url!==tab.url ||
          frame.errorOccurred || frame.documentLifecycle!=='active') return null;
      const fresh=await messageTab(tab.id,{type:'CHECK_PLAYER'},frame.documentId);
      const latest=await chrome.tabs.get(tab.id);
      if (masterOff || !fresh?.ok || fresh.documentToken!==c.documentToken || fresh.launchTag!==p.tag ||
          fresh.mediaId!==c.mediaId || fresh.duration!==c.duration || fresh.ended ||
          !['paused','playing','buffering'].includes(fresh.status) ||
          fresh.navigation?.profile!==c.navigation.profile || fresh.navigation.kind!==c.navigation.kind ||
          fresh.navigation.page!==c.navigation.page || fresh.navigation.total!==c.navigation.total ||
          latest?.url!==tab.url || !PlayerSession.matches(s,p,latest,true)) return null;
      s.playerDocument=frame.documentId;
      s.playerToken=p.token=fresh.documentToken;
      q.used=[];q.internalKey=null;q.skippedKey=null;
      start.rebound=true;
      await record('content-reconnected',{chapterNumber:p.number,count:q.moves});
      return fresh;
    } catch {return null;}
  }
  async function observe(s,tab,c,now) {
    const n=c.navigation || {kind:'none'};
    const q=s.content??={moves:0,used:[]};
    const media=Number.isInteger(c.mediaId)?c.mediaId:null;
    const page=n.page??null;
    const key=media!==null?'m'+media:page?'p'+page:null;
    const newClip=media!==null && q.media!=null && (q.media!==media || q.pending?.rebound);
    if (newClip) q.following=null;
    if (media!==null) {
      if (newClip) {
        s.playHealth=null;
        s.retryMedia=null;
        s.autoPlay=null;
        s.clipStartedAt=now;
        s.observation=null;
        q.candidate=null;
      }
      q.media=media;
    }
    if (q.pending) {
      const start=q.pending;
      const changed=start.rebound || media!==null && media!==start.media && media!==start.previousMedia ||
        (documentPage(c) && start.page && page>start.page && n.total===start.total);
      if (!changed) {
        q.status='pending';
        if (now-start.at<12000) await wait(now,3000);
        return;
      }
      q.pending=null;
      q.candidate=null;
      if (start.clicked && start.profile==='learning-module' && media!==null &&
          c.navigation?.profile==='learning-module' && !q.used.includes(key)) q.following=media;
      await record('content-changed',{count:q.moves});
    }
    // A numbered sequence cannot become a single clip merely because its
    // page marker temporarily disappeared. Previously used screens stay held.
    if (page && n.total && !q.total) q.total=n.total;
    if (q.total && n.total && n.total!==q.total) {q.status='ambiguous';q.candidate=null;return;}
    if (q.total && !page || key && q.used.includes(key)) {
      q.status='ambiguous';q.candidate=null;return;
    }
    q.status=n.kind;
    if (n.kind!=='none' && n.kind!=='last' && n.kind!=='protected') q.internalKey=key;
    if (n.kind==='none' && key && key===q.internalKey) q.status='ambiguous';
    const video=c.ok && c.status==='ended' && c.ended && ['single','more','last'].includes(c.segment) &&
      Number.isFinite(c.duration) && c.duration>0 && c.currentTime>=c.duration-0.25;
    const sheet=documentPage(c) && q.moves>0;
    if (!(video || sheet) || n.kind!=='next' || !key || !Number.isInteger(n.id)) {
      q.candidate=null;
      return;
    }
    if (!MediaController.authorized(s,tab,c) || q.moves>=100 || (q.skippedKey===key && q.skips>=2)) {q.status='ambiguous';return;}
    const identity=[key,n.id,page,n.total].join('/');
    if (q.candidate?.identity!==identity) {
      q.candidate={identity,since:now};
      await wait(now,3000);
      return;
    }
    const elapsed=now-q.candidate.since;
    if (elapsed<3000) {await wait(now,3000-elapsed);return;}
    q.pending={media,previousMedia:q.media,page,total:n.total,at:now,
      duration:c.duration,profile:n.profile,clicked:false};
    q.moves++;
    q.used.push(key);
    q.status='pending';
    q.candidate=null;
    s.observation=null;
    await write(s);
    if (masterOff) return;
    let result='unconfirmed';
    try {
      const reply=await messageTab(s.playerTab,{type:'NEXT_CONTENT',documentToken:s.playerToken,
        mediaId:media,page,total:n.total,buttonId:n.id},s.playerDocument);
      if (reply?.result==='clicked') {
        result='clicked';
        q.pending.clicked=true;
      }
      if (reply?.result==='skipped') {
        // The renderer explicitly confirmed that it did not dispatch.
        result='skipped';q.moves--;q.pending=null;q.used.pop();
        q.skips=q.skippedKey===key?q.skips+1:1;
        q.skippedKey=key;
      }
    } catch { /* A missing reply cannot authorize another click. */ }
    await record('content-next',{chapterNumber:s.queue[s.index].number,count:q.moves,result});
    if (!masterOff) await wait(now,1500);
  }
  return {observe,documentPage,reconnect};
})();
