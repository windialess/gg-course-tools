// Observe native quota dialogs without answering, dismissing, or bypassing them.
// We emit no dialog text. The site's original dialog still appears normally.
(() => {
  const quota = text => {
    if (typeof text !== 'string') return false;
    const s = text.replace(/\s+/g,' ').slice(0,1000);
    const day = /(?:일일|1일|하루|오늘|금일|당일)/.test(s);
    const study = /(?:학습|수강|차시|강의|진도)/.test(s);
    const failed = /(?:초과|도달|소진|마감|제한(?:을|에)?\s*넘(?:었|어|음)|제한\s*범위(?:를)?\s*벗어|진도\s*체크(?:가)?\s*되지\s*않|더\s*이상[^.!?]{0,20}(?:불가|할\s*수\s*없)|모두\s*(?:사용|소진))/.test(s);
    return day && study && failed;
  };
  for (const name of ['alert','confirm']) {
    const original = window[name];
    if (typeof original !== 'function') continue;
    window[name] = function(message) {
      if (quota(message)) window.dispatchEvent(new CustomEvent('lesson-timer-quota-notice', {detail:{quota:true}}));
      if (typeof message === 'string' && /중복\s*로그인|다른\s*(?:기기|브라우저|곳|장소)에서\s*로그인|(?:로그인|접속)\s*(?:세션|시간|정보)[^.!?]{0,25}만료/.test(message.slice(0,1000))) {
        window.dispatchEvent(new CustomEvent('lesson-timer-login-notice'));
      }
      return Reflect.apply(original, this, arguments);
    };
  }
})();
