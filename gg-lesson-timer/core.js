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
  function scan(doc) {
    const rows = [...doc.querySelectorAll('.cyberList')].map(row => {
      const number = Number(row.querySelector('.htit')?.textContent.trim().match(/^(\d+)차시$/)?.[1]);
      const title = row.querySelector('.tit')?.textContent.trim();
      const button = row.querySelector('a.goStudy');
      const label = button?.textContent.trim();
      const timing = [...row.querySelectorAll('.desc')].map(el => el.textContent.trim()).find(t => t.includes('학습기준시간'));
      const launch = button?.getAttribute('onclick')?.match(/fnStudyStart2\(\s*(['"])([^'"]+)\1\s*,\s*(['"])([^'"]+)\3/);
      const launchPath = launch?.[2];
      const chapter = launch?.[4];
      if (!number || !title || !chapter || !timing || !['학습하기', '복습하기'].includes(label)) throw Error(`${number || '?'}차시의 버튼 또는 기준시간을 읽지 못했습니다.`);
      if (!/^\/(?!\/)[A-Za-z0-9_./-]+$/.test(launchPath || '')) throw Error(`${number}차시의 강의창 형식은 아직 지원하지 않습니다.`);
      const completionDate = row.textContent.match(/완료일자\s*:\s*(\d{4}-\d{2}-\d{2})/)?.[1];
      return {number, title, chapter, launchPath, completionDate, seconds: duration(timing.split(':').slice(1).join(':')), complete: label === '복습하기'};
    });
    if (!rows.length || new Set(rows.map(r => r.number)).size !== rows.length || new Set(rows.map(r => r.chapter)).size !== rows.length) throw Error('차시 목록을 확인할 수 없습니다.');
    if (rows.some((r, i) => i && r.number <= rows[i - 1].number)) throw Error('차시 순서를 확인할 수 없습니다.');
    const title = doc.title.trim();
    const fingerprint = JSON.stringify([title, rows.map(({number, title, chapter, seconds, launchPath}) => [number, title, chapter, seconds, launchPath])]);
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
    if (state.phase === 'waiting') return `${row.number}차시 · 다음 이동까지 ${format(Math.ceil((state.dueAt - now) / 1000))}`;
    return state.message || '중지됨';
  }
  // Route-independent player detection: require a Hunet HTTPS host AND both
  // existing course/chapter query keys; exclude learning lists and admin pages.
  // No course/user/query values are persisted to diagnostic files.
  function isListPagePath(pathname) {
    let pathnameDecoded;
    try { pathnameDecoded = decodeURIComponent(pathname); } catch { return true; }
    const parts = pathnameDecoded.toLowerCase().split('/').filter(Boolean);
    if (!parts.length) return true;
    const forbidden = new Set([
      'home', 'homepage', 'coursehome', 'courselist', 'learninglist',
      'index_9242', 'learninghome', 'mylearning', 'studyhome', 'dashboard',
      'studylist', 'classlist', 'lecturelist', 'myclass', 'mycourse',
      'mypage', 'catalog', 'login', 'logout', 'signon', 'account',
      'notice', 'board', 'survey', 'exam', 'test', 'result', 'certificate'
    ]);
    return parts.some(part => forbidden.has(part.split('.')[0]));
  }
  function playerInfo(value) {
    try {
      const u = new URL(value);
      const host = u.hostname.toLowerCase();
      if (u.protocol !== 'https:' || !(host === 'hunet.co.kr' || host.endsWith('.hunet.co.kr'))) return null;
      if (isListPagePath(u.pathname)) return null;
      const params = new Map([...u.searchParams].map(([k, v]) => [k.toLowerCase().replaceAll('_', ''), v]));
      const chapter = params.get('chapterno');
      const course = params.get('coursecd');
      // URL similarity alone is insufficient: both identifiers must be present.
      if (!chapter || !course || chapter.length > 64 || course.length > 128) return null;
      return {chapter, course, host, path: u.pathname};
    } catch { return null; }
  }
  globalThis.LessonCore = {duration, scan, active, format, describe, playerInfo, isListPagePath, isDailyQuotaNotice, isFatalPlayerNotice};
})();
