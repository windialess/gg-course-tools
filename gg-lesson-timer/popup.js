let stopKey;
let refreshing=false;
async function refresh() {
  if (refreshing) return;
  refreshing=true;
  try {
    const reply=await chrome.runtime.sendMessage({type:'POPUP_STATUS'});
    document.querySelector('#status').textContent=reply.detail;
    document.querySelector('#automatic').textContent=reply.masterOff?'전체 자동화 종료':'자동 시작 켜짐';
    document.querySelector('#status').dataset.mode=reply.mode||'';
    stopKey=reply.stopKey;
  } catch {
    document.querySelector('#automatic').textContent='연결 확인 중';
    stopKey=null;
    document.querySelector('#status').textContent='확장 프로그램과 연결할 수 없습니다.';
  } finally {
    document.querySelector('#stop').disabled=!stopKey;
    refreshing=false;
  }
}
document.querySelector('#stop').addEventListener('click',async()=>{
  if (stopKey) await chrome.runtime.sendMessage({type:'SKIP',fingerprint:stopKey});
  refresh();
});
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
