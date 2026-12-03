import { isClassroomUrl, isCourseHomeUrl } from './matcher.js';
import { isQuotaNotice } from './coursePolicy.js';

function isSurveyAlert({url, message}) {
  if (!/^설문을제출해주세요[.!。]?$/u.test(String(message ?? '').replace(/\s+/gu, ''))) return false;
  try {
    const source = new URL(url);
    return source.origin === 'https://smartlearning.hunet.co.kr' && /^\/Home\//i.test(source.pathname);
  } catch { return false; }
}

// No Runtime/DOM/Network commands. Page events reveal native alert text.
// Only the caller may approve accepting and closing a bound quota tab.
export function createQuotaWatcher({ onLimit, onSurvey, onError }) {
  const watched = new Map();
  const pending = new Set();
  const handling = new Set();
  let enabled = false;

  async function watch(tab, binding) {
    if (!enabled || !binding || !(isClassroomUrl(tab.pendingUrl || tab.url) || isCourseHomeUrl(tab.pendingUrl || tab.url)) || pending.has(tab.id)) return;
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
      watched.clear();
      for (const tabId of ids) {
        try { await chrome.debugger.detach({ tabId }); } catch {}
      }
    }
  }

  chrome.debugger?.onEvent.addListener((source, method, params) => {
    if (!enabled || method !== 'Page.javascriptDialogOpening' || params?.type !== 'alert' ||
        !watched.has(source.tabId) || handling.has(source.tabId)) return;
    const binding = watched.get(source.tabId);
    const quota = binding.kind !== 'course_home' && isClassroomUrl(params.url) && isQuotaNotice(params.message);
    const survey = binding.kind === 'course_home' && isSurveyAlert(params);
    if (!quota && !(survey && onSurvey)) return;
    handling.add(source.tabId);
    void (async () => {
      try {
        await (quota ? onLimit : onSurvey)({ tabId: source.tabId, binding, accept: async () => {
          if (!enabled || watched.get(source.tabId) !== binding) throw new Error('안내 감지가 중지되었습니다.');
          await chrome.debugger.sendCommand({ tabId: source.tabId }, 'Page.handleJavaScriptDialog', { accept: true });
        } });
      } catch (error) { await onError(error); }
      finally { handling.delete(source.tabId); }
    })();
  });
  chrome.debugger?.onDetach.addListener((source, reason) => {
    const owned = watched.delete(source.tabId);
    if (owned && enabled && reason !== 'target_closed' && !handling.has(source.tabId)) {
      void onError(new Error('한도 안내 감지 연결이 해제됐습니다. 감시를 중지한 후 다시 켜주세요.'));
    }
  });
  return { configure, watch };
}
