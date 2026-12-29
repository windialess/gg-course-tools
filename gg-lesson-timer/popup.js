async function refresh() {
  try {
    const reply=await chrome.runtime.sendMessage({type:'STATUS'});
    document.querySelector('#status').textContent=reply.dailyBlocked ? '현재 추적 중인 강좌에 학습 제한 안내가 표시되어 오늘 진행이 중지됐습니다.' : reply.state ? LessonCore.describe(reply.state) : '휴넷 과정 홈을 열어 주세요.';
    document.querySelector('#stop').disabled=!LessonCore.active(reply.state);
  } catch {document.querySelector('#status').textContent='연결할 수 없습니다. 확장 프로그램을 꺼서 중지해 주세요.';}
}
document.querySelector('#stop').addEventListener('click', async () => {await chrome.runtime.sendMessage({type:'STOP'});await refresh();});
refresh(); setInterval(refresh,1000);

document.querySelector('#test-notification').addEventListener('click', async () => {
  const result=await chrome.runtime.sendMessage({type:'TEST_NOTIFICATION'});
  document.querySelector('#notification-status').textContent=result.ok ? '테스트 알림을 보냈습니다. 소리는 운영체제 설정을 따릅니다.' : result.error;
});

document.querySelector('#diagnostics').addEventListener('click', async () => {
  const button = document.querySelector('#diagnostics');
  const status = document.querySelector('#diagnostics-status');
  button.disabled = true; status.textContent = '진단 파일을 준비하고 있습니다…';
  try {
    const reply = await chrome.runtime.sendMessage({type:'DOWNLOAD_DIAGNOSTICS'});
    status.textContent = reply?.ok ? '저장 위치를 선택해 주세요.' :
      (reply?.error || '진단 파일 저장에 실패했습니다.');
  } catch {status.textContent = '확장 프로그램과 연결할 수 없습니다.';}
  button.disabled = false;
});
