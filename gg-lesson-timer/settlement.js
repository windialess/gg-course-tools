// Executed only on the timer's serialized queue. Heartbeat is retained until
// the terminal write so worker suspension can resume an unfinished pass.
(() => {
  const active = s => ['finishing','cleaning','verifying'].includes(s?.phase);
  const api={
    get:id=>chrome.tabs.get(id), probe:id=>messageTab(id,{type:'CHECK_PLAYER'}),
    remove:id=>chrome.tabs.remove(id), log:(...args)=>record(...args)
  };
  async function tidyPrevious(s) {
    if (!s.run || s.phase!=='waiting') return;
    if (await PlayerSession.sweep(s,api)==='login') return pauseForLogin(s);
    await write(s);
  }
  async function scan(s) {
    try {
      const home=await messageTab(s.homeTab,{type:'SCAN_LESSONS',readOnly:true});
      if (home?.reason==='login-required') return 'login';
      if (home?.ok && home.data.fingerprint!==s.fingerprint) return 'changed';
      PlayerSession.observe(s,home);
    } catch { /* Recheck after the site has saved and refreshed the home. */ }
  }
  async function begin(s) {
    s.phase='finishing';
    s.run.checks=0;
    s.run.nextAt=null;
    s.dueAt=null;
    await write(s);
    await record('settle-start',{count:PlayerSession.pending(s.run).length});
    return resume(s);
  }
  async function resume(s) {
    const run=s.run;
    if (run.nextAt>Date.now()) return;
    const gate=await scan(s);
    if (gate==='login') return pauseForLogin(s);
    if (gate==='changed') return finish(s,'과정 홈이 변경되어 창 정리를 중지했습니다.','stopped',false);
    s.phase='cleaning';
    await write(s);
    PlayerSession.reconcile(run,await chrome.tabs.query({}));
    if (await PlayerSession.sweep(s,api,true)==='login') return pauseForLogin(s);
    s.phase='verifying';
    await write(s);
    const after=await scan(s);
    if (after==='login') return pauseForLogin(s);
    if (after==='changed') return finish(s,'과정 홈이 변경되어 진도 확인을 중지했습니다.','stopped',false);
    PlayerSession.reconcile(run,await chrome.tabs.query({}));
    const left=PlayerSession.pending(run).length;
    await record('settle-check',{attempt:run.checks+1,count:left,result:run.allComplete?'credited':'unconfirmed'});
    if (!left && s.blockedChapterNumber && !run.allComplete) {
      run.nextAt=null;
      return finish(s,s.blockedChapterNumber+'차시 실행 방법을 확인해 주세요.','stopped',false,'lesson-format-unknown');
    }
    if (!left && run.allComplete) {
      run.nextAt=null;
      return finish(s,'과정 홈에서 진도 완료를 확인하고 강의창 정리를 마쳤습니다. 설문·시험과 수료 여부는 별도로 확인해 주세요.','done',false);
    }
    const wait=[30,60,180][run.checks++];
    if (!wait) {
      run.nextAt=null;
      if (left) return finish(s,'강의창 '+left+'개를 안전하게 정리하지 못했습니다. 학습 저장 여부를 확인한 후 남은 강의창을 닫아 주세요.','stopped',false,'cleanup-blocked');
      return finish(s,'창 정리는 끝났지만 진도 완료를 확인하지 못했습니다. 과정 홈에서 확인해 주세요.','stopped',false,'check-completion');
    }
    s.phase=left?'cleaning':'verifying';
    s.lastBeat=Date.now();
    run.nextAt=s.lastBeat+wait*1000;
    s.message=(left?'강의창 '+left+'개 정리 대기':'진도 반영 대기')+' · '+wait+'초 후 재확인 ('+run.checks+'/3)';
    await write(s);
    await chrome.alarms.create(DEADLINE,{when:run.nextAt});
  }
  globalThis.Settlement={active,begin,resume,tidyPrevious};
})();
