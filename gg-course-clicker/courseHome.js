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
