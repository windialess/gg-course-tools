// Only structural facts leave the isolated world. Never send button text,
// page markup, source URLs, identifiers or element references to the worker.
(() => {
  const ids=new WeakMap(), locked=new WeakSet();
  let serial=0;
  const attr=(el,k)=>el.getAttribute?.(k)||'';
  const visible=el=>!!el.getClientRects?.().length && !el.closest?.('[hidden],[inert],[aria-hidden="true"]') &&
    (!el.checkVisibility || el.checkVisibility({checkVisibilityCSS:true}));
  const protectedAreas='dialog[open],[role="dialog"],[role="alertdialog"],.modal,.swal2-popup,.ui-dialog,.layerPopup,input[type=password],input[type=radio],input[type=checkbox][required],textarea[required],.quiz,.survey,[data-quiz],[data-exam],[data-survey]';
  const excluded='form,aside,header,[role="menu"],[role="navigation"][aria-label*="강좌"],[role="dialog"],.quiz,.survey,.exam,[data-quiz],[data-survey],[data-exam],.download,.related';
  const local='[data-lesson-navigation],[data-page-navigation],.page-navigation,.page_navi,.page-nav,.paging,.pagination,.player-navigation,.learning-navigation,.btn-next-page,.next-page,[data-action="next-page"]';
  const profiles=[
    ['learning-module',u=>u.hostname==='smartlearning.hunet.co.kr' && /^\/LearningModule(?:\/|$)/i.test(u.pathname)],
    ['hunet',u=>u.hostname.endsWith('.hunet.co.kr')],
    ['portal',u=>u.hostname==='edu.gg.go.kr']
  ];
  const count=x=>/^\d{1,4}$/.test(x) && Number(x)>0?Number(x):0;
  function pageInfo(doc) {
    const pages=[];
    for(const el of doc.querySelectorAll('[data-current-page][data-total-pages],.page-count,.page-num,.page-number,.page_info,[aria-label="페이지 정보"]')){
      if(!visible(el) || el.closest?.(excluded))continue;
      const m=/^\s*(\d{1,4})\s*(?:\/|of)\s*(\d{1,4})\s*$/i.exec(el.textContent||'');
      const page=count(attr(el,'data-current-page')||m?.[1]);
      const total=count(attr(el,'data-total-pages')||m?.[2]);
      if(page && page<=total)pages.push({page,total,complete:attr(el,'data-page-complete')==='true'});
    }
    return pages;
  }
  // Some LearningModule pages have no counter or persistent disabled
  // element. Match a single local Next control under the finished video.
  // Use relative layout, never fixed screen coordinates or a pixel click.
  function belowFinishedVideo(media,button,top) {
    if (media?.tagName!=='VIDEO' || !media.ended || media.seeking || media.error ||
        !(media.played?.length>0) || !(media.duration>0) ||
        !(media.currentTime>=media.duration-0.25) || !button.ownerDocument) return false;
    let surface=media;
    if (media.ownerDocument!==button.ownerDocument) {
      if (button.ownerDocument!==top) return false;
      try {surface=media.ownerDocument?.defaultView?.frameElement;} catch {return false;}
      if (!surface || surface.ownerDocument!==top) return false;
    }
    const v=surface.getBoundingClientRect?.(),b=button.getBoundingClientRect?.();
    if (!v || !b || v.width<240 || v.height<135 || !(b.width>0 && b.height>0)) return false;
    const gap=b.top-(v.top+v.height);
    const center=(b.left+b.width/2-v.left)/v.width;
    return gap>=-4 && gap<=Math.max(160,v.height*0.85) &&
      center>=0.1 && center<=0.97 && b.width<=v.width*1.05;
  }
  function scan(media,top=document,href=location.href) {
    const profile=profiles.find(([,matches])=>matches(new URL(href)))?.[0]||'generic';
    const docs=[...new Set([top,media?.ownerDocument].filter(Boolean))];
    const pages=docs.flatMap(pageInfo);
    const {page=null,total=null,complete=false}=pages[0]||{};
    const facts={profile,page,total,complete,kind:'none',count:0,footer:false};
    const result=(kind,button=null)=>{
      if(button && !ids.has(button))ids.set(button,++serial);
      return {facts:{...facts,kind,id:button?ids.get(button):null},button};
    };
    if (/(?:quiz|survey|login|exam|submit|auth)(?:[./?_-]|$)/i.test(new URL(href).pathname)) return result('protected');
    if (pages.some(p=>p.page!==page || p.total!==total)) return result('ambiguous');
    if (docs.some(doc=>[...doc.querySelectorAll(protectedAreas)].some(visible))) return result('protected');
    const candidates=[];
    for(const doc of docs)for(const el of doc.querySelectorAll('button,a,[role="button"],[data-action="next-page"],.btn-next-page,.next-page')){
      if(!visible(el) || el.closest?.(excluded))continue;
      const labels=[attr(el,'aria-label'),attr(el,'title'),el.textContent||'',attr(el.querySelector?.('img')||{},'alt')]
        .map(x=>x.replace(/[\s›»→▶▷>]+/g,'').toLowerCase()).filter(Boolean);
      const scope=el.closest?.(local);
      const explicit=attr(el,'data-action')==='next-page';
      if(!explicit && !labels.some(t=>/^(다음(페이지|영상|화면|콘텐츠|학습)?|계속하기|next(page|video)?)$/.test(t)))continue;
      if(labels.some(t=>/차시|강좌|시험|설문|평가|제출|인증|퀴즈|종료|수강|chapter|lesson|submit|quiz|survey|exam|login/.test(t)))continue;
      const href=attr(el,'href').trim();
      if(!/^(?:#|javascript:\s*(?:void\s*\(0\))?\s*;?)?$/i.test(href) ||
         attr(el,'target') || el.hasAttribute?.('download') || el.form ||
         /submit|reset/i.test(attr(el,'type')))continue;
      const simple=labels.some(t=>/^(다음|next|다음페이지|다음영상)$/.test(t));
      const internal=explicit || (!!scope && (page!==null || labels.some(t=>/페이지|영상|화면|콘텐츠|page|video/.test(t)))) ||
        (profile==='learning-module' && (page || scope || locked.has(el)) && simple);
      const disabled=el.disabled || el.hasAttribute?.('disabled') || el.closest?.('[aria-disabled="true"],.disabled,.is-disabled') ||
        el.ownerDocument?.defaultView?.getComputedStyle?.(el)?.pointerEvents==='none';
      if (disabled && profile==='learning-module') locked.add(el);
      candidates.push({el,simple,internal:internal || (profile==='learning-module' && locked.has(el)),disabled});
    }
    facts.count=candidates.length;
    if(candidates.length>1)return result('ambiguous');
    if(!candidates.length)return result(page===null?'none':page===total?'last':'more');
    const {el,simple,internal,disabled}=candidates[0];
    if (!internal && profile==='learning-module' && !page && simple)
      facts.footer=belowFinishedVideo(media,el,top);
    if(!internal && !facts.footer)return result('ambiguous');
    if(page && page===total)return result(disabled?'last':'ambiguous');
    return result(disabled?'disabled':'next',el);
  }
  const sent=new Set();
  function advance(msg,token,read) {
    if (!token || token!==msg.documentToken) return 'skipped';
    let media;
    const c=read(el=>{media=el;});
    const {facts:n,button}=scan(media);
    if (!button || n.kind!=='next' || n.id!==msg.buttonId ||
        n.page!==msg.page || n.total!==msg.total || (c.mediaId??null)!==msg.mediaId) return 'skipped';
    const video=c.ok && media && c.status==='ended' && c.ended===true &&
      ['more','last','single'].includes(c.segment) && c.duration>0 && c.currentTime>=c.duration-0.25;
    const sheet=!media && c.signal==='player-not-found' && c.mediaCount===0 && c.frameCount===0 &&
      n.complete && n.page>0 && n.page<n.total;
    const key=video?'m'+c.mediaId:'p'+n.page;
    if (!(video || sheet) || sent.has(key) || typeof button.click!=='function') return 'skipped';
    sent.add(key);
    button.click();
    return 'clicked';
  }
  globalThis.NavigationDetector={scan,advance};
})();
