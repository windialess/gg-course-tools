// Read only this course's home page. Never click survey/timer/lesson controls.
export function inspectCourseHome(expectedName) {
  const url = new URL(document.URL);
  if (url.origin !== 'https://smartlearning.hunet.co.kr' || !/^\/Home\/Index_9242\.aspx$/i.test(url.pathname)) {
    return {ok:false};
  }
  const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
  const name = clean(expectedName).replace(/\s*\(\d{4}\s*-\s*\d+\)$/, '').trim();
  const title = clean(document.title).replace(/ - (?:Google )?Chrome$/, '').trim();
  if (!name || title !== name) return {ok:false};
  const texts = [];
  const seen = new Set();
  function read(doc, depth = 0) {
    if (!doc || seen.has(doc) || depth > 3 || seen.size >= 12) return;
    try {
      if (new URL(doc.URL).origin !== url.origin) return;
      seen.add(doc);
      texts.push(doc.body?.innerText || '');
      for (const frame of doc.querySelectorAll?.('iframe, frame') || []) {
        try { read(frame.contentDocument, depth + 1); } catch {}
      }
    } catch {}
  }
  read(document);
  const text = clean(texts.join(' '));
  const matches = [...text.matchAll(/현재\s*진도율\s*[:：]\s*(100|[1-9]?\d)\s*%/g)];
  const values = [...new Set(matches.map(match => Number(match[1])))];
  if (values.length !== 1) return {ok:false};
  return {ok:true, progress:values[0]};
}

// Self-contained read-only probe for chrome.scripting.executeScript.
// Return a category only. The course number and page text stay in the tab.
export function inspectPortalScreen() {
  const url=new URL(document.URL);
  const q=url.searchParams;
  if (url.origin!=='https://edu.gg.go.kr' || url.pathname!=='/study/main.do' ||
      url.username || url.password ||
      !['method','cmd','atlcNo'].every(k=>q.getAll(k).length===1) ||
      q.get('method')!=='popStartNew' || q.get('cmd')!=='S' || !/^\d+$/.test(q.get('atlcNo'))) return null;
  const text=document.body?.innerText?.replace(/\s+/g,' ') || '';
  if (!/나의\s*학습\s*현황|나의\s*학습\s*진도|현재\s*진도율/.test(text) ||
      !/\d+\s*차시/.test(text) || !/학습\s*기준\s*시간/.test(text)) return null;
  return 'portal_home';
}

// Serialized into a home in the isolated world. The signal is advisory:
// never infer a completed course or close a tab based on panel state.
export function readHomeFlow(expectedName) {
  const u=new URL(document.URL);
  const portal=u.origin==='https://edu.gg.go.kr' && u.pathname==='/study/main.do' &&
    u.searchParams.get('method')==='popStartNew' && u.searchParams.get('cmd')==='S';
  const hunet=u.origin==='https://smartlearning.hunet.co.kr' && u.pathname==='/Home/Index_9242.aspx';
  if (!portal && !hunet) return null;
  const root=document.getElementById?.('lesson-timer-panel');
  const flow=root?.dataset?.ggFlow;
  const text=(document.body?.innerText||'').replace(/\s+/g,' ');
  const name=(expectedName||'').replace(/\s*\(\d{4}\s*-\s*\d+\)$/, '').trim();
  const matches=!!name && (text.includes(name) || document.title===name);
  const values=new Set([...text.matchAll(/현재\s*진도율\s*[:：]\s*(100|[1-9]?\d)\s*%/g)].map(m=>Number(m[1])));
  const complete=values.size===1 && values.has(100);
  const loggedOut=document.querySelector?.('input[type=password]')?.getClientRects().length ||
    [...(document.querySelectorAll?.('[role=dialog], [role=alertdialog], .modal, .layerPopup')||[])]
      .some(el=>el.getClientRects().length && /중복\s*로그인|세션.{0,15}만료/.test(el.textContent));
  if (loggedOut) return {flow:'login'};
  if (!['running','checking','stopped','ready','login','survey','exam','quota','done','credit','retry','video','unsupported'].includes(flow)) return null;
  return {flow,matches,complete};
}
