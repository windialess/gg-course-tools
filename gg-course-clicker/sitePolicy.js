// This extension owns just one popup exception. Clearing it reveals the user's
// previous setting; it does not replace the user's other popup preferences.
const LIST_PATTERN = 'https://edu.gg.go.kr/*';
const LIST_ORIGIN = 'https://edu.gg.go.kr/';

export async function readPopupPolicy() {
  if (!chrome.contentSettings?.popups) return 'unavailable';
  const result = await chrome.contentSettings.popups.get({ primaryUrl: LIST_ORIGIN });
  return result.setting;
}

export async function syncPopupPolicy(settings) {
  if (!settings.enabled || settings.dryRun) {
    if (chrome.contentSettings?.popups) await chrome.contentSettings.popups.clear({ scope: 'regular' });
    return;
  }
  if (!chrome.contentSettings?.popups) {
    throw new Error('팝업 설정 권한이 없습니다. 확장 프로그램을 새로고침하고 추가 권한을 허용하세요.');
  }
  await chrome.contentSettings.popups.set({ primaryPattern: LIST_PATTERN, setting: 'allow', scope: 'regular' });
  if (await readPopupPolicy() !== 'allow') {
    throw new Error('학습목록 사이트의 팝업이 차단되어 있습니다. Chrome 관리 정책 또는 다른 확장 프로그램의 설정을 확인하세요.');
  }
}
