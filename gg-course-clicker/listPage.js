/**
 * This pure (self-contained) function is serialized by chrome.scripting.executeScript.
 * It only runs on edu.gg.go.kr, never in Hunet or in either learning popup.
 * It never changes progress or session values.
 * action === 'preview': read only; action === 'click': exactly one row's study button.
 */
export function inspectListDocument(action, expectedName = '', expectedProgress = 0) {
  const here = new URL(document.URL);
  if (here.origin !== 'https://edu.gg.go.kr' ||
      here.pathname !== '/front/mycampus/MyhomeAction.do' ||
      here.searchParams.get('method') !== 'listStudy') {
    return { ok: false, error: '학습목록 문서가 아니므로 실행하지 않습니다.' };
  }
  const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
  };
  const actionable = (element) => {
    if (!element) return false;
    const text = clean(element.tagName === 'INPUT' ? element.value : element.textContent);
    return text === '학습하기' && visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true';
  };

  // Header positions are identified by text rather than fixed column numbers.
  // A table without all three headers is intentionally ignored.
  if (visible(document.querySelector?.('input[type=password]')) ||
      [...document.querySelectorAll('[role=dialog], [role=alertdialog], .modal, .layerPopup')].some(el=>
        visible(el) && /중복\s*로그인|세션.{0,15}만료|로그인.{0,12}필요/.test(el.textContent)))
    return {ok:false,loginRequired:true,error:'로그인 상태를 확인해 주세요.'};
  const tables = Array.from(document.querySelectorAll('table'));
  const recognized = [];
  for (const table of tables) {
    const headings = Array.from(table.querySelectorAll('tr')).find(row => {
      const th = Array.from(row.querySelectorAll('th'));
      return th.some(c => clean(c.textContent) === '과정명') &&
        th.some(c => clean(c.textContent) === '학습현황') &&
        th.some(c => clean(c.textContent) === '학습하기');
    });
    if (!headings) continue;
    const headers = Array.from(headings.querySelectorAll('th')).map(x => clean(x.textContent));
    const titleI = headers.indexOf('과정명');
    const progressI = headers.indexOf('학습현황');
    const studyI = headers.indexOf('학습하기');
    const categoryI = headers.indexOf('구분');
    if (Math.min(titleI, progressI, studyI) < 0) continue;

    for (const tr of table.querySelectorAll('tr')) {
      const cells = Array.from(tr.children).filter(n => n.tagName === 'TD');
      if (cells.length <= Math.max(titleI, progressI, studyI)) continue;
      const name = clean(cells[titleI].innerText || cells[titleI].textContent);
      const categoryCell = categoryI >= 0 ? cells[categoryI] : null;
      const category = categoryCell ? clean(categoryCell.innerText || categoryCell.textContent) : '';
      const categoryKnown = Boolean(category);
      const isMicrolearning = category.replace(/\s/g, '').includes('마이크로러닝');
      const progressText = clean(cells[progressI].innerText || cells[progressI].textContent).replace(/\s/g, '');
      const match = progressText.match(/^(100|[1-9]?\d)%$/);
      if (!name || !match) continue;
      const controls = Array.from(cells[studyI].querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"]'));
      const buttons = controls.filter(actionable);
      // Restrict classification to status cells. Titles and ordinary action
      // buttons such as 평가하기 / 설문하기 are not blocking requirements.
      const status=cells.filter((_,i)=>i!==titleI && i!==categoryI)
        .map(el=>clean(el.innerText||el.textContent)).join(' ');
      const required=/(?:시험|평가)\s*(?:응시\s*)?(?:필수|필요|후\s*학습\s*가능)|미응시로\s*학습\s*불가/.test(status) ? 'exam' :
        /설문\s*(?:참여|제출|완료|응답)?\s*(?:필수|필요|후\s*학습\s*가능)/.test(status) ? 'survey':null;
      recognized.push({
        required,
        name,
        category,
        categoryKnown,
        isMicrolearning,
        progress: Number(match[1]),
        hasStudyButton: buttons.length === 1,
        _button: buttons.length === 1 ? buttons[0] : null
      });
    }
  }

  const courses = recognized.map(({_button,required,...course}) => required?{...course,required}:course);
  if (action !== 'click') {
    return { ok: true, courses, recognizedTables: tables.length, matchedRows: courses.length };
  }

  const matching = recognized.filter(c => !c.required && c.name === expectedName && c.progress === expectedProgress &&
    Number.isInteger(expectedProgress) && expectedProgress >= 0 && expectedProgress < 100 && c.hasStudyButton && c.categoryKnown && !c.isMicrolearning);
  if (matching.length !== 1) {
    return { ok: false, error: `대상 강좌의 이름과 진도율이 검사 결과와 일치하지 않습니다 (${matching.length}건)` };
  }
  const button = matching[0]._button;
  if (!visible(button) || !actionable(button)) return { ok: false, error: '학습하기 버튼이 비활성 상태입니다.' };
  // Background permits popups only for this list origin before this one click.
  const tag = button.tagName.toUpperCase();
  const href = (button.getAttribute('href') || '').trim();
  const hrefType = !href ? '없음' : /^javascript:/i.test(href) ? 'JavaScript' : href.startsWith('#') ? '페이지 내부' : /^https?:/i.test(href) ? '웹 주소' : '기타';
  const inlineOnclick = Boolean(button.getAttribute('onclick'));
  button.click();
  // This confirms a synthetic DOM click was dispatched, NOT that a browser popup opened.
  return { ok: true, clicked: true, name: matching[0].name, control: { tag, hrefType, inlineOnclick, world: 'MAIN' } };
}
