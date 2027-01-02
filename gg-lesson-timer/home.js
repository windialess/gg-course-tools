(() => {
  const route = LessonCore.homeRoute(document.URL);
  if (!route) return;
  const portal = route.kind === 'portal';
  const nonce = crypto.randomUUID();
  const host = document.createElement('div');
  host.id = 'lesson-timer-panel';
  const shadow = host.attachShadow({mode:'closed'});
  shadow.innerHTML = `<style>
    :host { all:initial; position:fixed; left:18px; top:50%; transform:translateY(-50%); max-height:calc(100vh - 36px); overflow:auto; z-index:2147483647; }
    section {width:min(300px, calc(100vw - 80px));padding:20px;background:#fff;color:#182133;border:1px solid #dce1e8;border-radius:16px;box-shadow:0 8px 32px #15233930;font:14px/1.5 -apple-system,sans-serif}
    h2{margin:0 0 8px;font-size:18px} #summary{color:#15549e;font-weight:600}
    #fold{float:right;padding:2px 7px;font-size:12px;background:white;color:#344663}
    section.folded{width:auto;padding:10px} .folded h2{display:inline;margin-right:12px;font-size:14px} p{margin:8px 0} select,button{font:inherit;border-radius:8px;padding:9px;border:1px solid #ccd3df} select{width:100%;margin:8px 0;background:white} button{cursor:pointer;background:#245bd5;color:#fff} #stop{background:#fff;color:#9d2235}.secondary{margin-top:6px;background:#eef3fe;color:#1b4ab7}.secondary:disabled{opacity:.5} button:disabled{opacity:.45;cursor:default}.small{color:#576477;font-size:12px} #status{min-height:42px;white-space:pre-line}
    #current-mode{font-weight:600;color:#11664d}
    #current-mode.timer{color:#2158a1}
    #progress{width:100%;accent-color:#11664d}
    </style><section aria-label="GG 차시 도우미"><button id="fold" aria-expanded="true" aria-controls="body">접기</button><h2>GG 차시 도우미 <small class="small">0.7.2 개발판</small></h2>
    <div id="body"><p id="summary"></p><p id="current-mode"></p>
    <progress id="progress" hidden aria-label="영상 재생 위치"></progress>
    <p id="status" role="status"></p>
    <details id="manual-start" hidden><summary>고급 설정 · 직접 시작</summary>
      <label for="lesson">수동으로 시작할 차시</label><select id="lesson"></select>
      <button type="button" id="start" disabled>수동 시작</button>
    </details>
    <button type="button" id="stop" hidden disabled>현재 작업 중지</button>
    <button id="diagnostics" class="secondary">진단 파일 저장 (JSON)</button><p class="small" id="diag-status" role="status"></p>
    <p class="small">실행 중에는 과정 홈과 강의창을 열어 두세요.</p></div></section>`;
  document.documentElement.append(host);
  const fold = shadow.querySelector('#fold');
  fold.addEventListener('click', () => {
    const hidden = shadow.querySelector('section').classList.toggle('folded');
    shadow.querySelector('#body').hidden = hidden;
    fold.textContent = hidden ? '펼치기' : '접기';
    fold.setAttribute('aria-expanded', String(!hidden));
  });
  const summary = shadow.querySelector('#summary');
  const provider = portal ? '인재개발원' : '휴넷';
  const select = shadow.querySelector('#lesson');
  const manualStart = shadow.querySelector('#manual-start');
  const start = shadow.querySelector('#start');
  const stop = shadow.querySelector('#stop');
  const status = shadow.querySelector('#status');
  const diagButton = shadow.querySelector('#diagnostics');
  const diagStatus = shadow.querySelector('#diag-status');
  let state = null;
  let masterOff=false;
  let localError = '';
  let connectionError = '확장 프로그램에 연결 중입니다…';
  let connected = false;
  let invalidated = false;
  let polling = false;
  let autoStartAttempted = false;
  let starting = false;
  let dailyBlocked = false;
  let dailyBlockSource = null;
  let optionsKey = '';
  let parked = '';
  let recoveryAt=0, recoveryReason='', recoverySent=false, recoveryCancelled=false;
  const recoverable=['retry','video','credit','unsupported'];
  async function recover(data) {
    if (!recoveryAt || recoverySent || recoveryCancelled || Date.now()<recoveryAt ||
        !connected || starting || LessonCore.active(state) || notice() || dailyBlocked) return;
    recoverySent=true;
    try {
      const reply=await chrome.runtime.sendMessage({type:'RECOVER_HOME',nonce,
        fingerprint:data.fingerprint,reason:recoveryReason});
      if (!reply?.ok || masterOff || recoveryCancelled || starting || LessonCore.active(state) || notice() || dailyBlocked) return;
      const fresh=snapshot();
      if (fresh.fingerprint===data.fingerprint &&
          fresh.rows.find(r=>!r.complete)?.number===reply.number) location.reload();
    } finally { recoveryAt=0; }
  }
  const pendingSince = Date.now();
  const labels = {
    exam:'시험·평가 확인이 필요합니다. 직접 응시한 뒤 다시 열어 주세요.',
    survey:'설문 확인이 필요합니다. 직접 처리한 뒤 다시 열어 주세요.',
    login:'로그인 상태를 확인해 주세요. 자동 실행을 기다립니다.',
    notice:'열린 안내 창을 확인해 주세요.',
    quota:'이 강좌의 일일 학습 제한을 확인했습니다.',
    unsupported:'이 강좌는 자동 진행을 보류했습니다. 차시 목록과 버튼을 확인해 주세요.'
  };
  function publish(reason, current=null) {
    if (!host.dataset) return;
    // Preserve the old guard for mixed installations. The new fields are
    // advisory, with no tab IDs, launch tags, course keys or document tokens.
    const busy=['transitioning','finishing','cleaning','verifying','cleanup_blocked'].includes(reason);
    host.dataset.ggFlow=busy?'running':reason;
    host.dataset.ggStage=reason;
    host.dataset.ggQuotaSource=dailyBlocked ? dailyBlockSource||'' : '';
    if (connected) host.dataset.ggUpdated=String(Date.now());
    host.dataset.ggRun=current?.run?.id || '';
    host.dataset.ggRemaining=String(current?.run?.players.filter(p=>!p.closed).length || 0);
    host.dataset.ggChapter=String(current?.queue?.[current.index]?.number || 0);
  }
  const notice = (dismiss=false) => LessonCore.homeNotice(document,dismiss);

  const snapshot = controls => {
    const current = LessonCore.homeRoute(document.URL);
    if (current?.kind !== route.kind || current.enrollment !== route.enrollment)
      throw Error('과정이 바뀌었습니다. 학습창을 새로고침해 주세요.');
    return LessonCore.scan(document, controls);
  };
  function hasVisibleNotice(predicate) {
    return [...document.querySelectorAll('[role="alertdialog"], [role="dialog"], .modal, .swal2-popup, .ui-dialog, .layerPopup')]
      .some(el => el.getClientRects().length && predicate(el.textContent));
  }
  function render(current) {
    try {
      const indicator=shadow.querySelector('#current-mode');
      const bar=shadow.querySelector('#progress');
      bar.hidden=true;
      indicator.textContent=masterOff?'':'자동 시작 켜짐';
      indicator.className='';
      if (masterOff) {
        recoveryAt=0;autoStartAttempted=true;parked='skipped';
        stop.hidden=manualStart.hidden=true;start.disabled=stop.disabled=true;
        summary.textContent='전체 자동화 종료'; status.textContent='학습 매니저에서 감시 주기를 선택하면 다시 탐색합니다.';
        publish('skipped');return;
      }
      const data = current || snapshot();
      summary.textContent = provider + ' 과정 홈 · ' + data.rows.length + '개 차시 확인';
      const firstPending = data.rows.find(row => !row.complete);
      const available = data.rows.filter(row => !row.complete && !row.unsupported);
      const key = JSON.stringify(available);
      if (key !== optionsKey) {
        const previous = select.value;
        select.replaceChildren(...available.map(row => {
          const option = document.createElement('option'); option.value = row.number;
          option.textContent = `${row.number}차시 · ${row.title} (${LessonCore.format(row.seconds)})`; return option;
        }));
        if (available.some(r => String(r.number) === previous)) select.value = previous;
        optionsKey = key;
      }
      const running = LessonCore.active(state);
      const sameCourse = !!state && state.fingerprint === data.fingerprint;
      if (running && sameCourse) {
        const mode=state.mode==='playback'?'재생 연동':'시간 연동';
        indicator.className=state.mode||'timer';
        indicator.textContent=mode+' · '+(state.queue?.[state.index]?.number??'–')+'차시 / 전체 '+data.rows.length+'차시';
        const obs=state.observation;
        if (state.mode==='playback' && obs?.page && state.content?.total)
          indicator.textContent+=' · '+obs.page+'/'+state.content.total+'쪽';
        if (state.mode==='playback' && state.phase==='waiting' && !state.creditUntil &&
            Number.isFinite(obs?.currentTime) && Number.isFinite(obs.duration) && obs.duration>0) {
          bar.max=obs.duration;bar.value=obs.currentTime;bar.hidden=false;
        }
      }
      const gate=notice();
      let flow='ready';
      if (gate==='login') flow='login';
      else if (sameCourse && ['skipped','global-stop'].includes(state.stopReason)) {
        recoveryCancelled=true;recoveryAt=0;parked='skipped';flow='skipped';
      }
      else if (sameCourse && state.stopReason==='user') flow='stopped';
      else if (sameCourse && state.stopReason==='cleanup-blocked') flow='cleanup_blocked';
      else if (running && sameCourse && ['finishing','cleaning','verifying'].includes(state.phase)) flow=state.phase;
      else if (running && sameCourse && state.transition) flow='transitioning';
      else if (running && sameCourse || starting) flow='running';
      else if (dailyBlocked || gate==='quota') flow='quota';
      else if (gate==='survey' || gate==='exam') flow=gate;
      else if (sameCourse && state.stopReason==='login-required') flow='retry';
      else if (gate) flow='notice';
      else if (sameCourse && state.phase==='done' || !firstPending) flow='done';
      else if (sameCourse && state.stopReason==='check-completion') flow='credit';
      else if (sameCourse && state.stopReason==='lesson-format-unknown') flow='unsupported';
      else if (sameCourse && ['exam','survey'].includes(state.stopReason)) flow=state.stopReason;
      else if (sameCourse && state.stopReason==='video') flow='video';
      else if (sameCourse && state.stopReason==='existing-window') flow='retry';
      else if (sameCourse && state.stopReason==='error' || localError) flow='retry';
      else if (firstPending?.unsupported || firstPending?.manualOnly) flow='unsupported';
      if (['survey','exam','quota','done','retry','video','credit'].includes(flow)) {
        parked=flow;
        autoStartAttempted=true;
      }
      if (['unsupported','notice'].includes(flow) && Date.now()-pendingSince>=30000) parked='unsupported';
      if (parked && ['ready','notice','unsupported'].includes(flow)) flow=parked;
      if (parked) autoStartAttempted=true;
      if (!recoverySent && !recoveryCancelled && !running && !gate && !dailyBlocked &&
          firstPending && recoverable.includes(parked) && flow===parked && !starting) {
        if (!recoveryAt) { recoveryAt=Date.now()+15000; recoveryReason=flow; }
      } else if (!recoverySent) recoveryAt=0;
      publish(recoveryAt ? 'checking' : recoveryCancelled && !running ? 'skipped' : (flow==='unsupported' || flow==='notice') && !parked ? 'checking' : flow,sameCourse?state:null);
      const canStartManually = !gate && connected && (autoStartAttempted || firstPending?.manualOnly) && !dailyBlocked && !running && !starting && available.length > 0;
      manualStart.hidden = !canStartManually;
      start.disabled = !canStartManually;
      select.disabled = !canStartManually;
      stop.hidden = !recoveryAt && (!running || !sameCourse);
      stop.disabled = !recoveryAt && (!connected || !running || !sameCourse);
      let detail = (gate && !running && flow!=='cleanup_blocked' && labels[gate]) || connectionError || localError;
      if (!detail) {
        if (parked==='unsupported' && firstPending?.manualOnly && canStartManually)
          detail=firstPending.number+'차시의 실행 방식을 확인할 수 없습니다. 아래 수동 시작을 눌러 주세요.';
        else if (parked && labels[parked] && !sameCourse && !running) detail=labels[parked];
        else if (dailyBlocked) detail = dailyBlockSource==='course-completion-count'
          ? '과정 홈의 오늘 완료 차시 수가 표시된 한도에 도달했습니다. 내일 다시 확인할 수 있습니다.'
          : '이 강좌에 학습 제한 안내가 표시되어 오늘 자동 진행을 중지했습니다.';
        else if (starting) detail = '강의창을 열고 있습니다…';
        else if (running && !sameCourse) detail = '다른 강좌에서 차시 도우미가 실행 중입니다.';
        else if (firstPending?.manualOnly && !running && !sameCourse) detail = firstPending.number + '차시를 선택하고 아래 수동 시작을 직접 눌러 주세요. 해당 차시의 학습하기 버튼을 한 번 누릅니다.';
        else if (firstPending?.reason === 'launch' && !running) detail = firstPending.number + '차시의 실행 방식을 확인할 수 없습니다. 해당 차시 옆 학습하기를 직접 눌러 주세요. 차시 도우미는 대기합니다.';
        else if (sameCourse) detail = LessonCore.describe(state);
        else if (firstPending?.unsupported) detail = firstPending.number + '차시의 버튼 또는 기준시간을 확인할 수 없습니다. 과정 화면을 확인해 주세요.';
        else if (!available.length) detail = '미완료 차시가 없습니다.';
        else detail = autoStartAttempted ? '이어가려면 차시를 선택하고 수동 시작을 누르세요.' : '자동 시작을 준비하고 있습니다…';
      }
      if (recoveryAt) detail='자동 복구 중 · '+Math.max(0,Math.ceil((recoveryAt-Date.now())/1000))+'초 후 과정 홈과 진도를 다시 확인합니다.';
      else if (recoveryCancelled && !running) detail='현재 작업 중지 · 감시 중이면 다른 강좌를 확인합니다.';
      else if (recoverySent && !running && !gate && recoverable.includes(flow)) detail='재확인 대기 · 자동 감시가 켜져 있으면 다른 강좌도 확인합니다.';
      if (status.textContent !== detail) status.textContent = detail;
    } catch (e) {
      const gate=notice();
      if (['survey','exam','quota'].includes(gate)) parked=gate;
      if ((!gate || gate==='notice') && Date.now()-pendingSince>=60000 && !LessonCore.active(state)) parked='unsupported';
      if (parked) autoStartAttempted=true;
      publish(gate==='login'?'login':LessonCore.active(state)?'running':gate==='notice' ? parked || 'checking' : gate || parked || 'checking');
      summary.textContent = provider + ' · 화면 확인 중';
      stop.hidden = true;
      stop.disabled = true;
      manualStart.hidden = true;
      start.disabled = true;
      status.textContent = labels[gate] || e.message;
    }
  }
  chrome.runtime.onMessage.addListener((m, _sender, respond) => {
    if (m?.type === 'HOME_CONTEXT') {
      let fingerprint = null;
      try { fingerprint = snapshot().fingerprint; } catch {}
      respond({ fingerprint, detail: status.textContent, summary: summary.textContent });
      return;
    }
    if (m?.type === 'DIAG_HOME') {
      let scanOk = false, rowCount = 0, data = null;
      const controls = new Map();
      try {data = snapshot(controls); scanOk = true; rowCount = data.rows.length;} catch {}
      const buttons = [...controls.values()];
      respond({scanOk, rowCount, provider:route.kind,
        structuralCount:data?.rows.filter(r=>r.structural).length ?? 0,
        manualOnlyCount:data?.rows.filter(r=>r.manualOnly).length ?? 0,
        nativeButtonCount:data?.rows.filter(r=>r.native).length ?? 0,
        unknownLaunchCount:data?.rows.filter(r=>r.reason==='launch' || r.manualOnly).length ?? 0,
        frameCount:document.querySelectorAll('iframe,frame').length,
        buttonCount:buttons.length,
        visibleButtonCount:buttons.filter(b => !!b.getClientRects().length).length,
        dailyLimit:scanOk ? data.dailyLimit : null,
        completedToday:scanOk ? data.completedToday : null,
        visibleQuotaNotice:hasVisibleNotice(LessonCore.isDailyQuotaNotice),
        loginNotice:hasVisibleNotice(LessonCore.isLoginNotice),
        unsupportedCount:data?.rows.filter(row => row.unsupported).length ?? 0});
      return;
    }
    if (!['SCAN_LESSONS','OPEN_LESSON'].includes(m?.type)) return;
    try {
      const controls = new Map();
      const loginNotice = hasVisibleNotice(LessonCore.isLoginNotice) || !!document.querySelector('input[type=password]')?.getClientRects().length;
      if (loginNotice) {respond({ok:false, reason:'login-required', error:'과정 홈 로그인 안내를 확인해 주세요.'}); return;}
      const gate=notice(!m.readOnly);
      if (gate && gate!=='quota' && !(m.readOnly && ['survey','exam'].includes(gate))) {
        respond({ok:false,reason:gate,error:labels[gate] || '안내 창이 닫히는 중입니다.'});
        return;
      }
      const data = snapshot(controls);
      // Detect only an explicit quota error, never the ordinary course-level guide.
      const dailyQuotaNotice = hasVisibleNotice(LessonCore.isDailyQuotaNotice);
      if (m.type === 'SCAN_LESSONS') {respond({ok:true, nonce, data:{...data,dailyQuotaNotice}}); return;}
      if (dailyQuotaNotice) {
        respond({ok:false, reason:'daily-limit', error:'오늘의 일일 학습 한도 안내를 확인했습니다.'}); return;
      }
      if (masterOff || m.nonce !== nonce || m.fingerprint !== data.fingerprint) throw Error('과정 홈이 바뀌었습니다.');
      if (m.limitByCount && data.dailyLimit && data.completedToday >= data.dailyLimit) {
        respond({ok:false,reason:'daily-count'});
        return;
      }
      const row = data.rows.find(r => r.number === m.row.number && r.chapter === m.row.chapter);
      if (!row || row.complete || row.seconds !== m.row.seconds) throw Error('차시 상태가 바뀌었습니다. 목록을 확인한 뒤 다시 시작해 주세요.');
      const button = controls.get(row.number);
      if (!button || row.unsupported || button.disabled || button.getAttribute('aria-disabled') === 'true' || !button.getClientRects().length) {
        throw Error('학습하기 버튼을 찾을 수 없습니다.');
      }
      // Keep the portal's native popup behaviour. The Hunet window hook is
      // intentionally only registered on the Hunet home.
      if (portal) {
        if (row.native !== m.row.native || row.shape !== m.row.shape || row.manualOnly !== m.row.manualOnly || row.actionKind !== m.row.actionKind ||
            row.launchPath !== m.row.launchPath || row.course !== m.row.course)
          throw Error('차시 실행 정보가 변경됐습니다. 다시 확인해 주세요.');
        button.click();
        respond({ok:true});
        return;
      }
      // Direct anchors bypass window.open. Only change the pre-validated
      // target for the duration of this click, preserving the site's URL.
      if (row.course && button.tagName==='A' && /^[a-f0-9]{32}$/.test(m.launchTag)) {
        const target=button.getAttribute('target');
        try {
          button.setAttribute('target','lesson_timer_'+m.launchTag);
          button.click();
        } finally {button.setAttribute('target',target);}
        respond({ok:true});
        return;
      }
      const requestId = crypto.randomUUID();
      let armed = false;
      const ack = event => {if(event.detail?.requestId === requestId) armed = true;};
      window.addEventListener('lesson-timer-new-window-armed', ack);
      window.dispatchEvent(new CustomEvent('lesson-timer-arm-new-window', {detail:{requestId, chapter:row.chapter,launchTag:m.launchTag}}));
      window.removeEventListener('lesson-timer-new-window-armed', ack);
      if (!armed) throw Error('새 창 기능을 연결하지 못했습니다. 확장 프로그램과 과정 홈을 새로고침해 주세요.');
      button.click();
      respond({ok:true});
    } catch (error) {respond({ok:false, error:error.message});}
  });
  async function startSelected(manual=false) {
    recoveryAt=0; recoverySent=false; recoveryCancelled=false;
    parked='';
    publish('running');
    const startNumber = Number(select.value);
    starting = true;
    localError = '';
    render();
    try {
      const reply = await chrome.runtime.sendMessage({type:'START', nonce, startNumber, manual});
      if (!reply?.ok) throw Error(reply?.error || '시작 응답을 확인할 수 없습니다.');
      state = reply.state;
    } catch(e) {localError = e.message || '연결 오류입니다. 과정 홈을 새로고침해 주세요.';}
    finally {starting = false; render();}
  }
  diagButton.addEventListener('click', async event => {
    if (!event.isTrusted) return;
    diagButton.disabled = true; diagStatus.textContent = '진단 파일을 준비하고 있습니다…';
    try {
      const reply = await chrome.runtime.sendMessage({type:'DOWNLOAD_DIAGNOSTICS'});
      diagStatus.textContent = reply?.ok ? '저장 위치를 선택해 주세요. (로그인 정보는 제외됩니다.)' :
        (reply?.error || '저장에 실패했습니다. 확장 프로그램 아이콘에서도 시도할 수 있습니다.');
    } catch {diagStatus.textContent = '확장 프로그램 연결에 실패했습니다. Chrome 확장 프로그램 메뉴에서 시도해 주세요.';}
    finally {diagButton.disabled = false;}
  });
  start.addEventListener('click', async event => {
    if (!event.isTrusted || start.disabled) return;
    await startSelected(true);
  });
  stop.addEventListener('click', async event => {
    if (!event.isTrusted || stop.disabled) return;
    recoveryCancelled=true; recoveryAt=0; parked='skipped';autoStartAttempted=true;
    if (!LessonCore.active(state)) {render();return;}
    autoStartAttempted = true;
    try {const reply = await chrome.runtime.sendMessage({type:'SKIP',nonce,fingerprint:state?.fingerprint}); state=reply.state; localError='';}
    catch {localError='확장 프로그램을 꺼서 중지해 주세요.';}
    render();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if(area==='local' && changes.masterOff) {masterOff=!!changes.masterOff.newValue;render();}
    if(area==='session' && changes.lessonTimer && connected) {state=changes.lessonTimer.newValue;render();}
  });
  // One bounded request at a time: a sleeping worker may wake successfully on
  // the next poll. A replaced extension context requires a new page document.
  async function pollStatus() {
    if (polling || invalidated) return;
    polling = true;
    let timeout, redraw;
    try {
      const requested = snapshot();
      const reply = await Promise.race([
        chrome.runtime.sendMessage({type:'STATUS',nonce,fingerprint:requested.fingerprint}),
        new Promise((_, reject) => {timeout=setTimeout(() => reject(Error('status timeout')),4000);})
      ]);
      if (!reply?.ok) throw Error(reply?.error || 'status unavailable');
      const data = autoStartAttempted ? requested : snapshot();
      if (data.fingerprint !== requested.fingerprint) return;
      state = reply.state;
      masterOff=!!reply.masterOff;
      if (masterOff) return;
      if (dailyBlocked && !reply.dailyBlocked && parked==='quota') parked='credit';
      dailyBlocked = !!reply.dailyBlocked;
      dailyBlockSource = reply.dailyBlockSource;
      connected = true;
      connectionError = '';
      redraw = data;
      if (recoveryAt) await recover(data);
      const checkingCredit = (state?.phase==='waiting' && state.creditUntil) ||
        (state?.phase==='verifying' && state.run?.sequential && Date.now()>=state.run.nextAt);
      if (checkingCredit && state.fingerprint===data.fingerprint)
        await chrome.runtime.sendMessage({type:'RECHECK_CREDIT',nonce});
      if (LessonCore.active(state)) autoStartAttempted=true;
      if (!masterOff && !recoveryCancelled && !autoStartAttempted && !parked && !LessonCore.active(state)) {
        const gate=notice(!dailyBlocked && state?.stopReason!=='user');
        if (gate) return;
        render(data);
        if (parked) return;
        const first=data.rows.find(row=>!row.complete);
        if ((first?.unsupported || first?.manualOnly) && Date.now()-pendingSince<30000) {
          autoStartAttempted=false;
          return;
        }
        autoStartAttempted = true;
        // Retry an error only once on a newly opened home document. Preserve
        // explicit user stops, active timers and completed runs in this course.
        const userStopped = state?.stopReason === 'user' || state?.message === '사용자가 중지했습니다.';
        const previousError = state?.phase === 'stopped' && !userStopped;
        const anotherCourse = state && state.fingerprint !== data.fingerprint;
        const next = data.rows.find(row => !row.complete);
        if (!dailyBlocked && (anotherCourse || !['login-required','lesson-format-unknown','check-completion','existing-window','cleanup-blocked'].includes(state?.stopReason)) && next && !next.unsupported && !next.manualOnly &&
            (!state || (!LessonCore.active(state) && (anotherCourse || previousError))) && select.options.length) {
          redraw = null;
          select.value=String(next.number);
          await startSelected();
        }
      }
    } catch (error) {
      connected = false;
      if (/extension context invalidated/i.test(error?.message || '')) {
        invalidated = true;
        clearInterval(pollTimer);
        connectionError = '확장 프로그램 업데이트로 이 페이지의 연결이 종료됐습니다. 과정 홈을 한 번 새로고침하거나 다시 열어 주세요.';
      } else {
        connectionError = '확장 프로그램 응답을 기다리는 중입니다. 자동으로 다시 연결합니다.';
      }
    } finally {
      clearTimeout(timeout);
      polling = false;
      render(redraw);
    }
  }
  const pollTimer = setInterval(pollStatus, 1000);
  pollStatus();
  render();
})();
