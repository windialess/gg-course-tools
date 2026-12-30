(() => {
  const nonce = crypto.randomUUID();
  const host = document.createElement('div');
  host.id = 'lesson-timer-panel';
  const shadow = host.attachShadow({mode:'closed'});
  shadow.innerHTML = `<style>
    :host { all:initial; position:fixed; left:18px; top:50%; transform:translateY(-50%); max-height:calc(100vh - 36px); overflow:auto; z-index:2147483647; }
    section {width:min(300px, calc(100vw - 80px));padding:20px;background:#fff;color:#182133;border:1px solid #dce1e8;border-radius:16px;box-shadow:0 8px 32px #15233930;font:14px/1.5 -apple-system,sans-serif}
    h2{margin:0 0 8px;font-size:18px} p{margin:8px 0} select,button{font:inherit;border-radius:8px;padding:9px;border:1px solid #ccd3df} select{width:100%;margin:8px 0;background:white} button{cursor:pointer;background:#245bd5;color:#fff} #stop{background:#fff;color:#9d2235}.secondary{margin-top:6px;background:#eef3fe;color:#1b4ab7}.secondary:disabled{opacity:.5} button:disabled{opacity:.45;cursor:default}.small{color:#576477;font-size:12px} #status{min-height:42px;white-space:pre-line}
    </style><section aria-label="차시 이동 타이머"><h2>차시 이동 타이머 <small class="small">v0.2.12 개선판</small></h2>
    <p class="small"><strong>자동 시작 켜짐</strong> · 과정 홈을 열면 자동으로 시작을 시도합니다.</p>
    <p id="status" role="status"></p>
    <div id="manual-start" hidden>
      <label for="lesson">수동으로 시작할 차시</label><select id="lesson"></select>
      <button type="button" id="start" disabled>수동 시작</button>
    </div>
    <button type="button" id="stop" hidden disabled>중지</button>
    <button id="diagnostics" class="secondary">진단 파일 저장 (JSON)</button><p class="small" id="diag-status" role="status"></p>
    <p class="small">실행 중에는 과정 홈과 강의창을 열어 두세요.</p></section>`;
  document.documentElement.append(host);
  const select = shadow.querySelector('#lesson');
  const manualStart = shadow.querySelector('#manual-start');
  const start = shadow.querySelector('#start');
  const stop = shadow.querySelector('#stop');
  const status = shadow.querySelector('#status');
  const diagButton = shadow.querySelector('#diagnostics');
  const diagStatus = shadow.querySelector('#diag-status');
  let state = null;
  let localError = '';
  let connectionError = '확장 프로그램에 연결 중입니다…';
  let connected = false;
  let invalidated = false;
  let polling = false;
  let autoStartAttempted = false;
  let starting = false;
  let dailyBlocked = false;
  let optionsKey = '';
  const snapshot = controls => LessonCore.scan(document, controls);
  function hasVisibleNotice(predicate) {
    return [...document.querySelectorAll('[role="alertdialog"], [role="dialog"], .modal, .swal2-popup, .ui-dialog, .layerPopup')]
      .some(el => el.getClientRects().length && predicate(el.textContent));
  }
  function render() {
    try {
      const data = snapshot();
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
      const canStartManually = connected && autoStartAttempted && !dailyBlocked && !running && !starting && available.length > 0;
      manualStart.hidden = !canStartManually;
      start.disabled = !canStartManually;
      select.disabled = !canStartManually;
      stop.hidden = !running;
      stop.disabled = !connected || !running;
      let detail = connectionError || localError;
      if (!detail) {
        if (dailyBlocked) detail = '이 강좌에 학습 제한 안내가 표시되어 오늘 자동 진행을 중지했습니다.';
        else if (starting) detail = '강의창을 열고 있습니다…';
        else if (running && !sameCourse) detail = '다른 강좌에서 차시 타이머가 실행 중입니다.';
        else if (sameCourse || state?.stopReason === 'login-required') detail = LessonCore.describe(state);
        else if (firstPending?.unsupported) detail = firstPending.number + '차시의 버튼 또는 기준시간을 확인할 수 없습니다. 과정 화면을 확인해 주세요.';
        else if (!available.length) detail = '미완료 차시가 없습니다.';
        else detail = autoStartAttempted ? '이어가려면 차시를 선택하고 수동 시작을 누르세요.' : '자동 시작을 준비하고 있습니다…';
      }
      if (status.textContent !== detail) status.textContent = detail;
    } catch (e) {
      manualStart.hidden = true;
      start.disabled = true;
      status.textContent = e.message;
    }
  }
  chrome.runtime.onMessage.addListener((m, _sender, respond) => {
    if (m?.type === 'DIAG_HOME') {
      let scanOk = false, rowCount = 0, data = null;
      const controls = new Map();
      try {data = snapshot(controls); scanOk = true; rowCount = data.rows.length;} catch {}
      const buttons = [...controls.values()];
      respond({scanOk, rowCount, buttonCount:buttons.length,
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
      const loginNotice = hasVisibleNotice(LessonCore.isLoginNotice);
      if (loginNotice) {respond({ok:false, reason:'login-required', error:'과정 홈 로그인 안내를 확인해 주세요.'}); return;}
      const data = snapshot(controls);
      // Detect only an explicit quota error, never the ordinary course-level guide.
      const dailyQuotaNotice = hasVisibleNotice(LessonCore.isDailyQuotaNotice);
      if (m.type === 'SCAN_LESSONS') {respond({ok:true, nonce, data:{...data,dailyQuotaNotice}}); return;}
      if (dailyQuotaNotice) {
        respond({ok:false, reason:'daily-limit', error:'오늘의 일일 학습 한도 안내를 확인했습니다.'}); return;
      }
      if (m.nonce !== nonce || m.fingerprint !== data.fingerprint) throw Error('과정 홈이 바뀌었습니다.');
      const row = data.rows.find(r => r.number === m.row.number && r.chapter === m.row.chapter);
      if (!row || row.complete || row.seconds !== m.row.seconds) throw Error('차시 상태가 바뀌었습니다. 목록을 확인한 뒤 다시 시작해 주세요.');
      const button = controls.get(row.number);
      if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true' || !button.getClientRects().length) {
        throw Error('학습하기 버튼을 찾을 수 없습니다.');
      }
      const requestId = crypto.randomUUID();
      let armed = false;
      const ack = event => {if(event.detail?.requestId === requestId) armed = true;};
      window.addEventListener('lesson-timer-new-window-armed', ack);
      window.dispatchEvent(new CustomEvent('lesson-timer-arm-new-window', {detail:{requestId, chapter:row.chapter}}));
      window.removeEventListener('lesson-timer-new-window-armed', ack);
      if (!armed) throw Error('새 창 기능을 연결하지 못했습니다. 확장 프로그램과 과정 홈을 새로고침해 주세요.');
      button.click();
      respond({ok:true});
    } catch (error) {respond({ok:false, error:error.message});}
  });
  async function startSelected() {
    const startNumber = Number(select.value);
    starting = true;
    localError = '';
    render();
    try {
      const reply = await chrome.runtime.sendMessage({type:'START', nonce, startNumber});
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
    await startSelected();
  });
  stop.addEventListener('click', async event => {
    if (!event.isTrusted) return;
    autoStartAttempted = true;
    try {const reply = await chrome.runtime.sendMessage({type:'STOP'}); state=reply.state; localError='';}
    catch {localError='확장 프로그램을 꺼서 중지해 주세요.';}
    render();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if(area==='session' && changes.lessonTimer && connected) {state=changes.lessonTimer.newValue;render();}
  });
  // One bounded request at a time: a sleeping worker may wake successfully on
  // the next poll. A replaced extension context requires a new page document.
  async function pollStatus() {
    if (polling || invalidated) return;
    polling = true;
    let timeout;
    try {
      const reply = await Promise.race([
        chrome.runtime.sendMessage({type:'STATUS',fingerprint:snapshot().fingerprint}),
        new Promise((_, reject) => {timeout=setTimeout(() => reject(Error('status timeout')),4000);})
      ]);
      if (!reply?.ok) throw Error(reply?.error || 'status unavailable');
      state = reply.state;
      dailyBlocked = !!reply.dailyBlocked;
      connected = true;
      connectionError = '';
      render();
      if (!autoStartAttempted) {
        autoStartAttempted = true;
        const data = snapshot();
        // Retry an error only once on a newly opened home document. Preserve
        // explicit user stops, active timers and completed runs in this course.
        const userStopped = state?.stopReason === 'user' || state?.message === '사용자가 중지했습니다.';
        const previousError = state?.phase === 'stopped' && !userStopped;
        const anotherCourse = state && state.fingerprint !== data.fingerprint;
        const next = data.rows.find(row => !row.complete);
        if (!dailyBlocked && !['login-required','lesson-format-unknown'].includes(state?.stopReason) && next && !next.unsupported &&
            (!state || (!LessonCore.active(state) && (anotherCourse || previousError))) && select.options.length) {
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
      render();
    }
  }
  const pollTimer = setInterval(pollStatus, 1000);
  pollStatus();
  render();
})();
