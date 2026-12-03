// Installed in each same-origin player frame before the site's scripts run.
// Only the explicitly requested resume question is answered automatically.
(() => {
  const original = window.confirm;
  const expected = '마지막시청하셨던위치부터재생하시겠습니까';
  function resumeConfirm(message) {
    if (typeof message === 'string') {
      const normalized = message.replace(/\s+/gu, '').replace(/[?？.!。]/gu, '');
      if (normalized === expected) return true;
    }
    return Reflect.apply(original, this, arguments);
  }
  window.confirm = resumeConfirm;
})();
