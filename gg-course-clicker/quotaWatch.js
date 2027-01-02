import { postLessonKind, isClassroomUrl, isCourseHomeUrl } from './matcher.js';
import { isQuotaNotice } from './coursePolicy.js';

export function isSessionSurvey(raw) {
  try {
    const u=new URL(raw);
    return u.origin==='https://edu.gg.go.kr' && u.pathname==='/front/survey/SurveyAction.do' &&
      u.searchParams.getAll('method').length===1 && u.searchParams.get('method')==='applyFrame';
  } catch {return false;}
}

function isSurveyAlert({url, message}) {
  if (!/^설문을제출해주세요[.!。]?$/u.test(String(message ?? '').replace(/\s+/gu, ''))) return false;
  try {
    const source = new URL(url);
    return source.origin === 'https://smartlearning.hunet.co.kr' && /^\/Home\//i.test(source.pathname);
  } catch { return false; }
}

// No Runtime/DOM/Network commands. Page events reveal native alert text.
// Only the caller may approve accepting and closing a bound quota tab.
export function createQuotaWatcher({ onLimit, onSurvey, onSession, onError, allowNext, afterNext }) {
  const watched = new Map();
  const pending = new Set();
  const handling = new Set();
  const dialogs = new Map();
  let enabled = false;

  async function watch(tab, binding) {
    if (!enabled || !binding || !((binding.kind==='survey_form' && postLessonKind(tab.pendingUrl||tab.url)==='survey_form') || isClassroomUrl(tab.pendingUrl || tab.url) || isCourseHomeUrl(tab.pendingUrl || tab.url)) || pending.has(tab.id)) return;
    if (watched.has(tab.id)) {
      const previous = watched.get(tab.id);
      if (previous.kind !== binding.kind || previous.name !== binding.name || previous.clickedAt !== binding.clickedAt) {
        watched.set(tab.id, {...binding});
      }
      return;
    }
    if (!chrome.debugger) {
      await onError(new Error('한도 안내 감지 권한이 없습니다. 확장 프로그램 권한을 확인하세요.'));
      return;
    }
    pending.add(tab.id);
    let attached = false;
    try {
      await chrome.debugger.attach({ tabId: tab.id }, '1.3');
      attached = true;
      if (!enabled) { await chrome.debugger.detach({ tabId: tab.id }); return; }
      watched.set(tab.id, { ...binding });
      await chrome.debugger.sendCommand({ tabId: tab.id }, 'Page.enable');
    } catch (error) {
      watched.delete(tab.id);
      if (attached) { try { await chrome.debugger.detach({ tabId: tab.id }); } catch {} }
      // A popup may close normally before attachment completes.
      let stillOpen = false;
      try { await chrome.tabs.get(tab.id); stillOpen = true; } catch {}
      if (stillOpen && enabled) await onError(error);
    } finally { pending.delete(tab.id); }
  }

  async function configure(value) {
    enabled = Boolean(value);
    if (!enabled) {
      const ids = [...watched.keys()];
      dialogs.clear();
      watched.clear();
      for (const tabId of ids) {
        try { await chrome.debugger.detach({ tabId }); } catch {}
      }
    }
  }

  chrome.debugger?.onEvent.addListener((source, method, params) => {
    if (method==='Page.javascriptDialogClosed') {
      dialogs.delete(source.tabId);
      return;
    }
    if (!enabled || method !== 'Page.javascriptDialogOpening' || !params ||
        !watched.has(source.tabId) || handling.has(source.tabId)) return;
    const binding = watched.get(source.tabId);
    if (params.type === 'confirm' && allowNext && binding.kind!=='course_home' &&
        binding.kind!=='survey_form' && /^다음차시를학습하시겠습니까[?？]?$/.test(String(params.message).replace(/\s+/gu,''))) {
      try { if (new URL(params.url).origin!=='https://study.hunet.co.kr') return; } catch { return; }
      const id=source.tabId;
      const ticket=Symbol();
      dialogs.set(id,ticket);
      // Decline the site's parallel launch. The timer owns the next transition.
      void (async()=>{
        try {
          if (await allowNext(id) && enabled && dialogs.get(id)===ticket && watched.has(id)) {
            await chrome.debugger.sendCommand({tabId:id},'Page.handleJavaScriptDialog',{accept:false});
            if (enabled) await afterNext?.(id);
          }
        } catch (error) { await onError(error); }
        finally { if (dialogs.get(id)===ticket) dialogs.delete(id); }
      })();
      return;
    }
    if (params.type!=='alert' || binding.kind==='timer_only') return;
    const quota = binding.kind !== 'course_home' && isClassroomUrl(params.url) && isQuotaNotice(params.message);
    const survey = binding.kind === 'course_home' && isSurveyAlert(params);
    const session=binding.kind==='survey_form' && onSession &&
      isSessionSurvey(params.url) &&
      /^현재아이디로중복로그인이존재하여이전사용자가강제로그아웃되었습니다[.!。]?$/.test(String(params.message).replace(/\s+/g,''));
    if (!session && !quota && !(survey && onSurvey)) return;
    handling.add(source.tabId);
    void (async () => {
      try {
        await (session ? onSession : quota ? onLimit : onSurvey)({ tabId: source.tabId, binding, accept: async () => {
          if (!enabled || watched.get(source.tabId) !== binding) throw new Error('안내 감지가 중지되었습니다.');
          await chrome.debugger.sendCommand({ tabId: source.tabId }, 'Page.handleJavaScriptDialog', { accept: true });
        } });
      } catch (error) { await onError(error); }
      finally { handling.delete(source.tabId); }
    })();
  });
  chrome.debugger?.onDetach.addListener((source, reason) => {
    dialogs.delete(source.tabId);
    const owned = watched.delete(source.tabId);
    if (owned && enabled && reason !== 'target_closed' && !handling.has(source.tabId)) {
      void onError(new Error('한도 안내 감지 연결이 해제됐습니다. 다음 검사에서 다시 연결합니다.'));
    }
  });
  return { configure, watch };
}
