/* Shared parsing logic. This extension does not write learning progress or completion APIs. */
(() => {
  // The portal can be a redirect or a complete course home. A URL alone
  // permits displaying the panel, never launching a lesson.
  function homeRoute(raw) {
    try {
      const url = new URL(raw);
      if (url.username || url.password) return null;
      if (url.origin === 'https://smartlearning.hunet.co.kr' &&
          url.pathname === '/Home/Index_9242.aspx') return {kind:'hunet'};
      const q = url.searchParams;
      if (url.origin !== 'https://edu.gg.go.kr' || url.pathname !== '/study/main.do' ||
          !['method','cmd','atlcNo'].every(k => q.getAll(k).length === 1) ||
          q.get('method') !== 'popStartNew' || q.get('cmd') !== 'S' ||
          !/^\d+$/.test(q.get('atlcNo'))) return null;
      return {kind:'portal', enrollment:q.get('atlcNo')};
    } catch { return null; }
  }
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

  // Use the row’s existing handler without evaluating inline code or its arguments
  // only on complete portal lesson cards, with no form or external navigation.
  function portalAction(button, text) {
    if (!/누적\s*학습\s*시간/.test(text) || !/완료\s*일자/.test(text) ||
        button.disabled || button.getAttribute('aria-disabled')==='true' ||
        button.getAttribute('download')!==null || button.getAttribute('formaction')!==null) return null;
    const href=(button.getAttribute('href')||'').trim();
    const action=button.getAttribute('onclick')||'';
    if (/survey|exam|quiz|logout|delete|submit|설문|시험|평가|탈퇴|취소/i.test(action+' '+href)) return null;
    if (button.tagName==='A') {
      if (href && !/^(?:#|javascript:)/i.test(href)) {
        try {
          const target=new URL(href,'https://edu.gg.go.kr/study/main.do');
          if (target.origin!=='https://edu.gg.go.kr' || !target.pathname.startsWith('/study/') ||
              homeRoute(target.href) || button.getAttribute('target')!=='_blank') return null;
        } catch { return null; }
      }
    } else if ((button.type==='submit' && button.form) || button.type==='reset') return null;
    const inline=action || href.replace(/^javascript:/i,'');
    const name=inline.match(/^\s*(?:return\s+)?([\w$.]+)\s*\(/)?.[1] || '';
    const manualOnly=!/(?:study|learn|lrn|lesson|lecture|course|chapter|play|start|contents?|cntnts|openPop)/i.test(name);
    // Compare structural signatures only within this enrollment. No arguments.
    const simple=/^\s*(?:return\s+)?[\w$.]+\s*\([^();{}]*\)\s*;?\s*(?:return\s+false;?)?\s*$/i.test(inline);
    const shape=simple && name.length<=64 && !/^(?:eval|open|window\.open|alert|confirm|print|location|setTimeout)$/i.test(name)
      ? name.replace(/\d+/g,'#') : '';
    return {native:true, manualOnly, shape, actionKind: action ? 'inline' : /^javascript:/i.test(href) ? 'js-link' : 'control'};
  }

  const lessonButtonLabel = button => (button.tagName === 'INPUT' ? button.value : button.textContent).replace(/\s/g, '');
  const lessonButtons = row => [...row.querySelectorAll('a, button, input[type="button"], input[type="submit"]')]
    .filter(button => ['학습하기','복습하기'].includes(lessonButtonLabel(button)));

  const visible = el => el.getClientRects().length > 0 && el.checkVisibility?.({visibilityProperty:true}) !== false;
  const displayed = el => (el.innerText ?? el.textContent).replace(/\s+/g, ' ').trim();
  // Find the smallest visible container with ONE lesson number and its
  // required time. Never promote a page header, global button or multi-row list.
  function portalRows(doc) {
    const summary = displayed(doc.body);
    if (!/나의\s*학습\s*현황|나의\s*학습\s*진도|현재\s*진도율/.test(summary))
      throw Error('인재개발원 학습창에서 과정 정보를 기다리고 있습니다. 로그인이나 안내 창을 확인해 주세요.');
    const rows = new Set();
    const visited = new Set();
    const seeds = doc.querySelectorAll('a, button, input[type="button"], input[type="submit"], [role="button"], .cyberList, [data-lesson-number], tr, li, .htit, [data-chapter-label]');
    for (const seed of seeds) {
      if (!visible(seed)) continue;
      for (let row=seed; row && row !== doc.body; row=row.parentElement) {
        if (visited.has(row)) break;
        visited.add(row);
        const text=displayed(row);
        if (text.length > 2000 || (text.match(/\d+\s*차시/g)||[]).length > 1) break;
        if (!/^\d+\s*차시/.test(text) || !/학습\s*기준\s*시간/.test(text)) continue;
        rows.add(row);
        break;
      }
    }
    const list = [...rows].filter(row => ![...rows].some(other => other !== row && other.contains(row)));
    if (!list.length) throw Error('과정 홈을 확인했습니다. 차시 목록을 읽을 수 없으면 진단 파일을 저장해 주세요.');
    const count = Number(summary.match(/(?:총\s*)?(\d+)\s*차시\s*중/)?.[1]);
    if (count && count !== list.length) throw Error('전체 '+count+'차시 중 '+list.length+'개를 확인했습니다. 전체 목록이 보이는지 확인해 주세요.');
    return list;
  }

  function scan(doc, controls) {
    const route = homeRoute(doc.URL);
    const portal = route?.kind === 'portal';
    const legacy = [...doc.querySelectorAll('.cyberList')];
    const candidates = portal ? portalRows(doc) : legacy.length ? legacy : [...doc.querySelectorAll('[data-lesson-number], tr, [role="row"], li')]
      .filter(row => lessonNumber(row) &&
        (row.hasAttribute('data-lesson-number') || /학습\s*기준\s*시간/.test(row.textContent) || lessonButtons(row).length));
    const uniqueRows = candidates.filter(row => !candidates.some(other => other !== row && row.contains(other)));
    const rows = uniqueRows.map(row => {
      const number = portal ? Number(displayed(row).match(/^(\d+)\s*차시/)?.[1]) : lessonNumber(row);
      if (!Number.isSafeInteger(number) || number <= 0) throw Error('차시 번호를 확인할 수 없습니다.');
      const title = row.querySelector('.tit, [data-lesson-title]')?.textContent.trim() || number + '차시';
      const buttons = lessonButtons(row).filter(button => !portal || visible(button));
      const button = buttons.length === 1 ? buttons[0] : null;
      let launch = button && lessonLaunch(button, doc);
      const descriptions = [...row.querySelectorAll('.desc, [data-study-time]')].map(el => el.textContent.trim());
      const timing = portal ? displayed(row) : descriptions.find(value => /학습\s*기준\s*시간/.test(value)) ?? row.textContent;
      if (portal && button && !launch) launch = portalAction(button, timing);
      const rawTime = timing.match(/학습\s*기준\s*시간\s*[:：]\s*((?:\d+\s*(?:시간|분|초)\s*)+)/)?.[1];
      const completionDate = (portal ? timing : row.textContent).match(/완료\s*일자\s*[:：]\s*(\d{4}[-.]\d{2}[-.]\d{2})/)?.[1]?.replaceAll('.','-');
      const complete = !!completionDate || (!!button && lessonButtonLabel(button) === '복습하기');
      if (!launch || !rawTime) return { number, title, complete, completionDate, unsupported: true,
        reason: !button ? 'button' : !launch ? 'launch' : 'duration' };
      let seconds;
      try { seconds = duration(rawTime); }
      catch { return { number, title, unsupported: true }; }
      controls?.set(number, button);
      return { number, title, ...launch, completionDate, seconds, complete };
    });
    if (rows.some(r=>r.native) && rows.some((r,i)=>r.number!==i+1))
      throw Error('차시 목록이 연속되지 않아 실행을 보류합니다.');
    // A repeated JavaScript link on complete, numbered portal cards can
    // use an opaque function name. Never execute its source ourselves.
    if (portal) for (const row of rows) {
      if (row.manualOnly && row.shape && (row.actionKind==='js-link' ||
          (row.actionKind==='inline' && /^fn[A-Z_][a-zA-Z_#]*$/.test(row.shape) &&
           rows.length>=2 && rows.every(r=>r.complete || r.shape===row.shape))) &&
          rows.some(other=>other!==row && other.shape===row.shape && other.actionKind===row.actionKind)) {
        row.manualOnly=false;
        row.structural=true;
      }
    }
    // Completed portal rows often lose their buttons. Require independent
    // evidence of the entire sequence before accepting a single final link.
    if (portal && rows.length>1) {
      const last=rows.at(-1);
      const total=Number(displayed(doc.body).match(/(\d+)\s*차시\s*중/)?.[1]);
      if (total===rows.length && last.manualOnly && last.native && !last.complete &&
          last.actionKind==='js-link' && last.shape && last.seconds>0 &&
          rows.slice(0,-1).every(r=>r.complete && r.completionDate) &&
          !/^(?:alert|confirm|prompt|open|eval|print|fetch|setInterval|setTimeout|close|location|document|history|window|navigator)(?:\.|$)/i.test(last.shape)) {
        last.manualOnly=false;
        last.structural=true;
      }
    }
    const known = rows.filter(row => !row.unsupported && !row.native);
    if (!rows.length || new Set(rows.map(r => r.number)).size !== rows.length ||
        new Set(known.map(r => r.chapter)).size !== known.length) throw Error('차시 목록을 확인할 수 없습니다.');
    if (rows.some((r, i) => i && r.number <= rows[i - 1].number)) throw Error('차시 순서를 확인할 수 없습니다.');
    if (portal && new Set(known.map(row=>row.course).filter(Boolean)).size>1)
      throw Error('서로 다른 과정의 버튼이 있습니다. 학습창을 확인해 주세요.');
    const title = doc.title.trim();
    const fingerprint = portal ? JSON.stringify(["gg", route.enrollment]) : JSON.stringify([title, rows.map(({number, title, chapter, seconds, launchPath, course}) =>
      course ? [number, title, chapter, seconds, launchPath, course] : [number, title, chapter, seconds, launchPath])]);
    const dailyLimit = Number(doc.body.textContent.match(/1일\s*최대\s*(\d+)차시/)?.[1]) || null;
    const today = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Seoul'}).format(new Date());
    const completedToday = rows.filter(r => r.complete && r.completionDate === today).length;
    const values=new Set([...(doc.body.innerText||'').matchAll(/현재\s*진도율\s*[:：]\s*(100|[1-9]?\d)\s*%/g)].map(m=>Number(m[1])));
    return {title, fingerprint, rows, dailyLimit, completedToday,progress:values.size===1?[...values][0]:null};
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
  const dismissed=new WeakSet();
  function homeNotice(doc,allowDismiss=false) {
    const dialogs=[...doc.querySelectorAll('[role="alertdialog"], [role="dialog"], .modal, .swal2-popup, .ui-dialog, .layerPopup')]
      .filter(visible);
    if (doc.querySelector('input[type=password]')?.getClientRects().length ||
        dialogs.some(d=>isLoginNotice(d.textContent))) return 'login';
    if (dialogs.some(d=>isDailyQuotaNotice(d.textContent))) return 'quota';
    for (const d of dialogs) {
      const text=displayed(d);
      const survey=/설문/.test(text);
      const exam=/시험|평가|응시/.test(text);
      if (!survey && !exam) continue;
      if (/필수|응시한?\s*후|참여한?\s*후|해야\s*(?:만|합니다|다음|진행|학습|수료)|완료\s*후|미응시|미제출|먼저\s*(?:응시|참여|완료)|참여해\s*주세요|제출해\s*주세요/.test(text) &&
          !/선택\s*사항|나중에\s*(?:참여|하기|응시)/.test(text)) return exam?'exam':'survey';
    }
    if (!dialogs.length) return null;
    const d=dialogs[0];
    if (allowDismiss && dialogs.length===1 && /설문|이벤트|공지사항/.test(displayed(d)) &&
        !/필수|시험|평가|제출|응시|답변|진행\s*중|저장|포기/.test(displayed(d)) &&
        !d.querySelector?.('form,input,textarea,select') && !dismissed.has(d)) {
      const buttons=[...(d.querySelectorAll?.('button,[role="button"]')||[])].filter(b=>
        visible(b) && !b.disabled && b.getAttribute('aria-disabled')!=='true' && !b.form &&
        !b.getAttribute('href') && /^(?:나중에|나중에 하기|다음에|닫기)$/.test(displayed(b)));
      if (buttons.length===1) { dismissed.add(d); buttons[0].click(); return 'dismissed'; }
    }
    return 'notice';
  }

  const active = state => ['opening', 'waiting','finishing','cleaning','verifying'].includes(state?.phase);
  const format = seconds => `${Math.floor(Math.max(0, seconds) / 60)}분 ${Math.ceil(Math.max(0, seconds) % 60)}초`;
  function describe(state, now = Date.now()) {
    if (!state) return '시작할 차시를 선택해 주세요.';
    const row = state.queue?.[state.index];
    if (state.phase==='finishing') return '마지막 차시의 학습 상태를 확인하고 있습니다.';
    if (state.phase==='cleaning') return state.message || '이번 실행에서 연 강의창을 정리하고 있습니다.';
    if (state.phase==='verifying') return state.message || '과정 홈에서 실제 진도 반영을 확인하고 있습니다.';
    if (state.creditUntil) return row.number+'차시 완료 내역이 반영되기를 기다리고 있습니다.';
    if (state.phase==='waiting' && state.mode==='playback') {
      const obs=state.observation;
      if (state.playerCheckFailures) return '강의창 연결을 다시 확인하고 있습니다.';
      if (state.awaitingClose) return '강의창 정리 중';
      const prefix=row.number+'차시 · ';
      const content=state.content?.status;
      if (content==='pending') return prefix+'다음 화면으로 바뀌는지 확인 중';
      if (content==='protected') return prefix+'강의창의 안내나 필요한 응답을 확인해 주세요.';
      if (state.playHealth?.stalled) return prefix+'재생 시간이 멈춰 다시 확인 중';
      if (obs?.status==='ended' || obs?.status==='unknown') {
        if (content==='next') return prefix+'다음 콘텐츠 확인 중';
        if (content==='disabled' || content==='more') return prefix+'다음 콘텐츠 대기 중';
        if (content==='ambiguous') return prefix+'이동 버튼과 마지막 페이지를 다시 확인 중';
      }
      const paused=({'control-requested':'플레이어 재생 버튼 응답 대기 중',
        'muted-requested':'음소거로 재생 요청 중',
        'muted-failed':'음소거 재생도 시작할 수 없습니다. 강의창에서 재생을 눌러 주세요.',blocked:'자동 재생이 차단됐습니다. 강의창에서 재생을 눌러 주세요.',
        failed:'자동 재생 실패 · 강의창의 재생 버튼을 확인해 주세요.',
        requested:'재생 요청 중 · 시작되지 않으면 강의창에서 재생을 눌러 주세요.',
        unconfirmed:'재생 요청을 확인할 수 없습니다. 강의창을 확인해 주세요.'})[state.autoPlay] ||
        '일시정지 · 재생을 기다립니다.';
      const label=({playing:obs?.muted && state.autoPlay==='muted'?'음소거 재생 중 · 강의창에서 소리를 켤 수 있습니다.':obs?.advanced===false?'재생 시간 확인 중':'학습 진행 중',paused,buffering:'영상 불러오는 중',
        error:'영상 연결 확인 중',ended:obs?.segment==='more'?'다음 영상 대기 중':'재생 종료 확인 중'})[obs?.status] || '재생 상태 확인 중';
      const stamp=n=>Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0');
      const time=Number.isFinite(obs?.currentTime) && Number.isFinite(obs.duration) && obs.duration>0
        ? '\n'+stamp(obs.currentTime)+' / '+stamp(obs.duration) : '';
      return row.number+'차시 · '+label+time;
    }
    if (state.phase === 'waiting' && row?.native && state.awaitingClose) {
      const messages={
        closing:'기준시간이 지나 강의창을 닫고 진도를 확인합니다.',
        recheck:'강의창 종료 상태를 다시 확인하겠습니다.',
        'close-failed':'창을 자동으로 닫지 못했습니다. 학습을 마쳤다면 강의창만 닫아 주세요.',
        'binding-changed':'연결된 영상이나 창이 변경됐습니다. 강의창을 확인해 주세요.',
        'row-changed':'차시 목록이 변경됐습니다. 과정 홈을 확인해 주세요.'
      };
      return row.number+'차시 · '+(messages[state.portalEnd?.reason] || '학습을 마친 뒤 강의창을 닫아 주세요. 완료가 확인되면 다음 차시를 엽니다.');
    }
    if (state.phase === 'opening' && row?.native)
      return row.number+'차시 학습하기를 요청했습니다. 새 강의창과 재생 화면을 확인하고 있습니다. 창이 없으면 팝업 허용 여부를 확인해 주세요. (최대 2분)';
    if (state.phase === 'opening') return state.transition ?
      `${row.number}차시 전환 확인 중…\n60초 대기 후 최대 2회 확인합니다. (${state.transition.checks}/2회)` :
      `${row.number}차시 강의 화면을 확인하고 있습니다…\n해당 차시가 확인되면 타이머가 시작됩니다. (최대 2분)`;
    if (state.phase === 'waiting' && row?.native && !state.playerCheckFailures)
      return row.number+'차시 · 자동 닫기까지 '+format(Math.ceil((state.dueAt-now)/1000))+'\n재생 여부와 관계없이 창을 닫고 사이트에서 완료를 확인합니다.';
    if (state.phase === 'waiting') return state.playerCheckFailures ?
      `${row.number}차시 · 강의창 재확인 중` :
      `${row.number}차시 · 다음 이동까지 ${format(Math.ceil((state.dueAt - now) / 1000))}`;
    return state.message || '중지됨';
  }
  const playerInfo = value => globalThis.LessonPlayerUrl?.(value) ?? null;
  globalThis.LessonCore = {homeNotice, homeRoute, duration, scan, active, format, describe, playerInfo, isDailyQuotaNotice, isLoginNotice, isFatalPlayerNotice};
})();
