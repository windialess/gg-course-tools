// A narrow quota-error observer. Reads *visible dialogs only*, never submits
// answers, changes progress, or treats a course list as a lecture player.
(() => {
  let sent = false;
  let scheduled = false;
  async function report(source) {
    if (sent) return;
    sent = true;
    try {
      await chrome.runtime.sendMessage({type:'DAILY_LIMIT_NOTICE',source});
    } catch {sent = false;}
  }
  window.addEventListener('lesson-timer-quota-notice', event => {
    if (event.detail?.quota === true) report('native-dialog');
  });
  function inspect() {
    scheduled = false;
    if (sent || !document.body) return;
    const dialogs = document.querySelectorAll(
      '[role="alertdialog"], [role="dialog"], .modal, .swal2-popup, .ui-dialog, .layerPopup'
    );
    for (const el of dialogs) {
      if (!el.getClientRects().length) continue;
      if (LessonCore.isDailyQuotaNotice(el.textContent)) {report('visible-dialog');return;}
      if (LessonCore.isFatalPlayerNotice(el.textContent)) {
        sent = true;
        chrome.runtime.sendMessage({type:'FATAL_LESSON_NOTICE',source:'visible-dialog'}).catch(()=>{sent=false;});
        return;
      }
    }
  }
  function schedule() {
    if (!scheduled && !sent) {scheduled=true;setTimeout(inspect, 500);}
  }
  const observe = () => {
    schedule();
    if (document.documentElement) new MutationObserver(schedule).observe(document.documentElement,
      {subtree:true,childList:true,characterData:true,attributes:false});
  };
  if (document.documentElement) observe();
  else document.addEventListener('DOMContentLoaded',observe,{once:true});
})();
