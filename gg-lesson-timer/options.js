(() => {
  const group=document.querySelector('fieldset');
  const result=document.querySelector('#result');
  const radios=[...group.querySelectorAll('input')];
  const mute=document.querySelector('#muted-start');
  if (mute?.addEventListener) {
    let rev=0;
    chrome.storage.onChanged.addListener((changes,area)=>{
      if (area==='local' && changes.allowMutedStart) {
        rev++;
        mute.checked=changes.allowMutedStart.newValue===true;
        mute.disabled=false;
      }
    });
    LessonMode.readMuted().then(value=>{
      if (!rev) {mute.checked=value;mute.disabled=false;}
    }).catch(()=>{mute.disabled=true;});
    mute.addEventListener('change',async()=>{
      const requested=mute.checked, before=rev;
      mute.disabled=true;
      try {
        await chrome.storage.local.set({allowMutedStart:requested});
        result.textContent='저장했습니다. 다음 차시부터 적용됩니다.';
      } catch {
        if (before===rev) mute.checked=!requested;
        result.textContent='저장하지 못했습니다. 다시 선택해 주세요.';
      } finally {mute.disabled=false;}
    });
  }
  let saved=null, revision=0;
  function render(mode) {
    saved=LessonMode.normalize(mode);
    for (const radio of radios) radio.checked=radio.value===saved;
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area==='local' && changes.lessonMode) {
      revision++;
      render(changes.lessonMode.newValue);
      group.disabled=false;
      result.textContent='저장된 설정은 다음 차시부터 적용됩니다.';
    }
  });
  group.addEventListener('change',async event=>{
    if (!saved || !event.target.checked || group.disabled) return;
    const mode=event.target.value, before=revision;
    group.disabled=true;
    try {
      await LessonMode.save(mode);
      if (revision===before) render(mode);
      result.textContent='저장했습니다. 다음 차시부터 적용됩니다.';
    } catch {
      render(saved);
      result.textContent='저장하지 못했습니다. 다시 선택해 주세요.';
    } finally {group.disabled=false;}
  });
  LessonMode.read().then(mode=>{
    if (revision) return;
    render(mode);
    group.disabled=false;
    result.textContent='선택하면 자동 저장되며 다음 차시부터 적용됩니다.';
  },()=>{result.textContent='설정을 읽지 못했습니다. 페이지를 새로고침해 주세요.';});
})();
