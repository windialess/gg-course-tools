// A Hunet lesson is closed and credited before the next lesson is opened.
(() => {
  const closeDelays = [30, 60, 180];
  const creditDelays = [3, 10, 30, 60, 180];
  const api = {
    get: id => chrome.tabs.get(id),
    probe: id => messageTab(id, {type:'CHECK_PLAYER'}),
    async remove(id) {
      if (masterOff) throw Error('stopped');
      let timeout;
      try {
        await Promise.race([chrome.tabs.remove(id), new Promise((_,reject)=>{
          timeout=setTimeout(()=>reject(Error('close-timeout')),10000);
        })]);
      } finally {clearTimeout(timeout);}
    },
    log: (...args) => record(...args)
  };

  function quota(data, date) {
    const limit = data?.dailyLimit;
    if (!Number.isSafeInteger(limit) || limit <= 0) return null;
    const count = data.rows.filter(row => row.complete && row.completionDate === date).length;
    return count >= limit && count === data.completedToday ? {count, limit} : null;
  }

  async function readHome(s, readOnly = false) {
    try {
      return await messageTab(s.homeTab, {type:'SCAN_LESSONS', readOnly});
    } catch {
      return null;
    }
  }

  async function refresh(s) {
    return PlayerSession.observe(s, await readHome(s, true));
  }

  function active(s) {
    return s?.run?.sequential && Settlement.active(s);
  }

  async function begin(s, check) {
    const player = s.run.players.at(-1);
    if (!player || player.tab !== s.playerTab || player.index !== s.index)
      throw Error('실행 창 기록을 확인할 수 없습니다.');
    if (!player.elapsed) await record(s.mode==='playback'?'playback-ended':'timer-elapsed', {chapterNumber:player.number});
    if (player.deadline) player.deadline=Math.max(player.deadline,s.dueAt);
    player.elapsed = true;
    if (s.mode==='playback') await armCleanup(s);
    player.playback = PlayerSession.playback(check);
    return settle(s, true);
  }

  async function settle(s, closePlayer = false) {
    s.phase = closePlayer ? 'cleaning' : 'verifying';
    s.run.checks = 0;
    s.run.nextAt = null;
    s.dueAt = null;
    s.message = closePlayer ? '강의창 정리 중' : '사이트 진도 반영을 확인하고 있습니다.';
    await write(s);
    return resume(s);
  }

  async function resume(s) {
    const run = s.run;
    const player = run.players.at(-1);
    if (!player || player.index !== s.index) throw Error('현재 차시 기록을 확인할 수 없습니다.');
    if (run.nextAt > Date.now()) return;

    const home = await readHome(s);
    if (home?.reason === 'login-required') return pauseForLogin(s);
    if (['survey','exam'].includes(home?.reason)) return finish(s, home.error, 'stopped', false, home.reason);
    if (home?.ok && home.data.fingerprint !== s.fingerprint)
      return finish(s, '과정 홈이 변경되어 다음 차시를 보류했습니다.', 'stopped', false, 'check-completion');
    if (home?.data?.dailyQuotaNotice) return stopForDailyLimit(s, 'home-notice');

    PlayerSession.observe(s, home);
    const tabs = await chrome.tabs.query({});
    PlayerSession.reconcile(run, tabs);
    if (!player.closed && s.phase === 'cleaning' && home?.ok) {
      const result = await PlayerSession.close(s, player, api);
      if (result === 'login') return pauseForLogin(s);
      if (result === 'reobserve') {
        await chrome.alarms.clear(CLEANUP_WATCH);
        player.elapsed=false;
        player.deadline=null;
        s.phase='waiting';
        s.observation=null;
        s.lastBeat=Date.now();
        await write(s);
        return;
      }
      // Verify credit in a new read after unloading. The pre-close page
      // may still show the old completion state or daily count.
      if (player.closed) {
        s.phase = 'verifying';
        s.playerTab = null;
        run.checks = 0;
        await write(s);
        return resume(s);
      }
    }
    if (player.closed) {
      s.phase = 'verifying';
      s.playerTab = null;
      const credited = home?.ok && (home.data.progress === 100 ||
        home.data.rows.some(row => row.number === player.number && row.complete &&
          (!row.chapter || row.chapter === player.chapter)));
      if (credited) return advance(s, home, player);
      if (home?.ok && quota(home.data, todaySeoul())) return stopForDisplayedLimit(s, home.data);
    }

    const delays = player.closed ? creditDelays : closeDelays;
    const wait = delays[run.checks++] ?? (player.closed ? null : 180);
    if (!wait) {
      run.nextAt = null;
      return finish(s, '사이트 진도가 아직 반영되지 않았습니다. 과정 홈에서 차시 완료를 확인해 주세요.', 'stopped', false, 'check-completion');
    }
    run.nextAt = Date.now() + wait * 1000;
    s.message = (player.closed ? '사이트 진도 반영 대기' : '강의창 종료 재확인') + ' · ' + wait + '초 후 재검사';
    await write(s);
    await chrome.alarms.create(DEADLINE, {when:run.nextAt});
  }

  async function advance(s, home, player) {
    const {data} = home;
    await record('hunet-credit-confirmed', {chapterNumber:player.number});
    s.run.nextAt = null;
    if (s.run.allComplete)
      return finish(s, '과정 홈에서 진도 완료를 확인했습니다. 설문·시험과 수료 여부는 별도로 확인해 주세요.', 'done', false);
    if (quota(data, todaySeoul())) return stopForDisplayedLimit(s, data);
    const remaining = data.rows.filter(row => !row.complete);
    const next = remaining[0];
    if (!next || next.number <= player.number || next.unsupported || next.manualOnly || !next.chapter ||
        !Number.isInteger(next.seconds) || next.seconds <= 0)
      return finish(s, '과정 홈에서 남은 차시를 확인한 뒤 수동으로 시작해 주세요.', 'stopped', false, 'check-completion');
    if (await currentDailyBlock(s.fingerprint))
      return finish(s, '오늘 이 강좌의 학습 한도에 도달했습니다.', 'stopped', false, 'daily-limit');
    const unsupported = remaining.findIndex(row => row.unsupported || row.manualOnly);
    const supported = unsupported < 0 ? remaining : remaining.slice(0, unsupported);
    s.index++;
    s.queue = s.queue.slice(0, s.index).concat(supported);
    s.nonce = home.nonce;
    await openCurrent(s);
  }

  globalThis.HunetSequence = {active, begin, settle, resume, refresh, quota, remove:api.remove};
})();
