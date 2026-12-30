/* Shared parsing logic. This extension does not write learning progress or completion APIs. */
(() => {
  function duration(text) {
    const value = text.replace(/\s/g, '');
    if (!/^(?:\d+시간)?(?:\d+분)?(?:\d+초)?$/.test(value) || !value) throw Error('학습기준시간을 읽지 못했습니다.');
    const n = unit => Number(value.match(new RegExp('(\\d+)' + unit))?.[1] || 0);
    const seconds = n('시간') * 3600 + n('분') * 60 + n('초');
    if (seconds <= 0 || seconds > 86400) throw Error('학습기준시간이 유효하지 않습니다.');
    return seconds;
  }
  function lessonNumber(row) {
    const explicit = row.getAttribute('data-lesson-number');
    const headingElement = row.querySelector('.htit, [data-chapter-label]') || row.querySelector('th, td, [role="cell"]');
    const heading = headingElement?.textContent.trim();
    const value = explicit || heading?.match(/^(\d+)\s*차시$/)?.[1] ||
      row.textContent.match(/^\s*(\d+)\s*차시(?=\s|$)/)?.[1];
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  }

  function lessonLaunch(button, doc) {
    const href = button.getAttribute('href') || '';
    const inline = button.getAttribute('onclick') || href.match(/^javascript:(.*)$/i)?.[1] || '';
    const launch = inline.match(/\bfnStudyStart2\(\s*(['"])([^'"]+)\1\s*,\s*(['"])([^'"]+)\3/);
    if (launch && /^\/(?!\/)[A-Za-z0-9_./-]+$/.test(launch[2]) && /^[A-Za-z0-9_-]{1,64}$/.test(launch[4])) {
      return { launchPath: launch[2], chapter: launch[4] };
    }
    const target = button.getAttribute('target')?.toLowerCase().trim();
    if (inline || !href || href.startsWith('#') || !target || !/^[_a-z0-9-]+$/i.test(target) ||
        ['_self','_top','_parent','_unfencedtop'].includes(target)) return null;
    try {
      const info = playerInfo(new URL(href, doc.URL).href);
      if (info && /^[A-Za-z0-9_-]{1,64}$/.test(info.chapter)) {
        return { launchPath: info.path, chapter: info.chapter, course: info.course };
      }
    } catch {}
    return null;
  }

  const lessonButtonLabel = button => (button.tagName === 'INPUT' ? button.value : button.textContent).replace(/\s/g, '');
  const lessonButtons = row => [...row.querySelectorAll('a, button, input[type="button"], input[type="submit"]')]
    .filter(button => ['학습하기','복습하기'].includes(lessonButtonLabel(button)));

  function scan(doc, controls) {
    const legacy = [...doc.querySelectorAll('.cyberList')];
    const candidates = legacy.length ? legacy : [...doc.querySelectorAll('[data-lesson-number], tr, [role="row"], li')]
      .filter(row => lessonNumber(row) &&
        (row.hasAttribute('data-lesson-number') || /학습\s*기준\s*시간/.test(row.textContent) || lessonButtons(row).length));
    const uniqueRows = candidates.filter(row => !candidates.some(other => other !== row && row.contains(other)));
    const rows = uniqueRows.map(row => {
      const number = lessonNumber(row);
      if (!number) throw Error('차시 번호를 확인할 수 없습니다.');
      const title = row.querySelector('.tit, [data-lesson-title]')?.textContent.trim() || number + '차시';
      const buttons = lessonButtons(row);
      const button = buttons.length === 1 ? buttons[0] : null;
      const launch = button && lessonLaunch(button, doc);
      const descriptions = [...row.querySelectorAll('.desc, [data-study-time]')].map(el => el.textContent.trim());
      const timing = descriptions.find(value => /학습\s*기준\s*시간/.test(value)) ?? row.textContent;
      const rawTime = timing.match(/학습\s*기준\s*시간\s*[:：]\s*((?:\d+\s*(?:시간|분|초)\s*)+)/)?.[1];
      if (!launch || !rawTime) return { number, title, unsupported: true };
      let seconds;
      try { seconds = duration(rawTime); }
      catch { return { number, title, unsupported: true }; }
      const completionDate = row.textContent.match(/완료일자\s*:\s*(\d{4}-\d{2}-\d{2})/)?.[1];
      const complete = lessonButtonLabel(button) === '복습하기';
      controls?.set(number, button);
      return { number, title, ...launch, completionDate, seconds, complete };
    });
    const known = rows.filter(row => !row.unsupported);
    if (!rows.length || new Set(rows.map(r => r.number)).size !== rows.length ||
        new Set(known.map(r => r.chapter)).size !== known.length) throw Error('차시 목록을 확인할 수 없습니다.');
    if (rows.some((r, i) => i && r.number <= rows[i - 1].number)) throw Error('차시 순서를 확인할 수 없습니다.');
    const title = doc.title.trim();
    const fingerprint = JSON.stringify([title, rows.map(({number, title, chapter, seconds, launchPath, course}) =>
      course ? [number, title, chapter, seconds, launchPath, course] : [number, title, chapter, seconds, launchPath])]);
    const dailyLimit = Number(doc.body.textContent.match(/1일\s*최대\s*(\d+)차시/)?.[1]) || null;
    const today = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Seoul'}).format(new Date());
    const completedToday = rows.filter(r => r.complete && r.completionDate === today).length;
    return {title, fingerprint, rows, dailyLimit, completedToday};
  }
  // Match an explicit *error notice*, never a neutral '1일 최대 N차시' guideline.
  function isDailyQuotaNotice(text) {
    if (typeof text !== 'string') return false;
    const t=text.replace(/\s+/g,' ').slice(0,2000);
    const day='(?:일일|1일|하루|오늘|금일|당일)';
    const study='(?:학습|수강|차시|강의|진도)';
    const error=String.raw`(?:초과|도달|소진|마감|제한(?:을|에)?\s*넘(?:었|어|음)|제한\s*범위(?:를)?\s*벗어|진도\s*체크(?:가)?\s*되지\s*않|더\s*이상[^.!?]{0,20}(?:불가|할\s*수\s*없)|(?:할\s*수\s*없|불가|제한)[^.!?]{0,18}(?:합니다|되었습니다|됩니다|습니다)|모두\s*(?:사용|소진))`;
    return new RegExp(day+'[^.!?]{0,70}'+study+'[^.!?]{0,70}'+error).test(t) ||
      new RegExp(study+'[^.!?]{0,50}'+day+'[^.!?]{0,50}'+error).test(t);
  }
  function isLoginNotice(text) {
    return typeof text === 'string' && /중복\s*로그인|다른\s*(?:기기|브라우저|곳|장소)에서\s*로그인|(?:로그인|접속)\s*(?:세션|시간|정보)[^.!?]{0,25}만료/.test(text.slice(0, 1000));
  }
  function isFatalPlayerNotice(text) {
    if (typeof text !== 'string') return false;
    const t=text.replace(/\s+/g,' ').slice(0,1500);
    return /(?:동영상|영상|플레이어|강의|콘텐츠|컨텐츠)[^.!?]{0,45}(?:재생\s*불가|재생할\s*수\s*없|불러오지\s*못|로딩\s*실패|재생\s*오류|재생\s*실패)/.test(t) ||
      /(?:오류|에러)[^.!?]{0,25}(?:발생|복구\s*불가)[^.!?]{0,30}(?:재생|플레이어)/.test(t);
  }
  const active = state => ['opening', 'waiting'].includes(state?.phase);
  const format = seconds => `${Math.floor(Math.max(0, seconds) / 60)}분 ${Math.ceil(Math.max(0, seconds) % 60)}초`;
  function describe(state, now = Date.now()) {
    if (!state) return '시작할 차시를 선택해 주세요.';
    const row = state.queue?.[state.index];
    if (state.phase === 'opening') return state.transition ?
      `${row.number}차시 전환 확인 중…\n60초 대기 후 최대 2회 확인합니다. (${state.transition.checks}/2회)` :
      `${row.number}차시 강의 화면을 확인하고 있습니다…\n해당 차시가 확인되면 타이머가 시작됩니다. (최대 2분)`;
    if (state.phase === 'waiting') return state.playerCheckFailures ?
      `${row.number}차시 · 강의창 재확인 중` :
      `${row.number}차시 · 다음 이동까지 ${format(Math.ceil((state.dueAt - now) / 1000))}`;
    return state.message || '중지됨';
  }
  const playerInfo = value => globalThis.LessonPlayerUrl?.(value) ?? null;
  globalThis.LessonCore = {duration, scan, active, format, describe, playerInfo, isDailyQuotaNotice, isLoginNotice, isFatalPlayerNotice};
})();
