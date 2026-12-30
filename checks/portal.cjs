// Offline native-portal check. The synthetic course posts its first credit
// only after window.closed, and the next row must not launch before then.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const ext=path.resolve(__dirname,'..','gg-lesson-timer');
const home='https://edu.gg.go.kr/study/main.do?method=popStartNew&cmd=S&atlcNo=1234567';
const player='https://edu.gg.go.kr/study/player.do?atlcNo=1234567&lessonNo=';
const course=`<title>모의 과정</title><p>나의 학습현황 현재 진도율 : 0% (5차시 중 0차시 완료)</p>
${[1,2,3,4,5].map(n=>`<section>0${n}차시 예시 학습기준시간 : 1초 누적학습시간 : 완료일자 : <a id="l${n}" href="javascript:fnOpenStudy('${n}')">학습하기</a></section>`).join('')}
<script>
window.events=[];
// The page owns the handlers. No injected JS URL or changes to CSP.
document.querySelectorAll('a').forEach((a,i)=>a.addEventListener('click',event=>{
  event.preventDefault();
  fnOpenStudy(String(i+1));
}));
function fnOpenStudy(n) {
  events.push('open-'+n);
  const tab=window.open('${player}'+n,'_blank');
  if(n==='1') {
    const timer=setInterval(()=>{
      if(!tab.closed) return;
      clearInterval(timer);
      events.push('closed');
      setTimeout(()=>{events.push('credit');document.getElementById('l1').textContent='복습하기'},1200);
    },100);
  }
}
</script>`;
// Generate a deterministic test pattern before opening the player. A real-time
// canvas capture can emit a zero-byte recording in a background tab.
const clip=require('node:child_process').execFileSync('ffmpeg',[
  '-loglevel','error','-f','lavfi','-i','testsrc2=s=320x180:r=10:d=2',
  '-an','-c:v','libvpx','-f','webm','pipe:1'
]);
const lesson=`<video width=640 height=360 muted autoplay src="data:video/webm;base64,${clip.toString('base64')}"></video>`;
(async()=>{
  const c=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',executablePath:process.env.TEST_CHROME || undefined,
    args:['--disable-extensions-except='+ext,'--load-extension='+ext,'--disable-background-networking']});
  try {
    let fixture=course;
    await c.route('**/*',r=>{
      const url=r.request().url();
      if(url!==home && !url.startsWith(player))return r.abort();
      return r.fulfill({body:'<meta charset=utf-8>'+(url===home?fixture:lesson),contentType:'text/html'});
    });
    c.on('page',p=>p.on('pageerror',err=>console.log('page error',err.message)));
    const page=await c.newPage();
    page.on('console',msg=>console.log('console',msg.text()));
    page.on('pageerror',err=>console.log('error',err.message));
    const children=[];
    page.on('popup',child=>children.push(child));
    await page.goto(home);
    for(let i=0;i<22;i++) {
      await page.waitForTimeout(2000);
      const state=await page.evaluate(()=>({events:window.events,phase:document.getElementById('lesson-timer-panel')?.dataset.ggStage}));
      console.log(state);
      if(i===12 && state.events.length===1) {
        const w=c.serviceWorkers()[0];
        console.log(await w.evaluate(async()=>{
          const s=(await chrome.storage.session.get('lessonTimer')).lessonTimer;
          return {phase:s?.phase,children:s?.nativeChildren?.length,reason:s?.stopReason,end:s?.portalEnd};
        }));
      }
      if(i===4 && state.events.length===0)break;
      if(state.events.includes('open-2'))break;
    }
    assert.deepEqual(await page.evaluate(()=>window.events),['open-1','closed','credit','open-2']);
    const second=children[1] || await page.waitForEvent('popup',{timeout:5000});
    await second.waitForURL(player+'2',{timeout:5000});
    const popup=await c.newPage();
    await popup.goto(c.serviceWorkers()[0].url().replace('background.js','popup.html'));
    await popup.evaluate(async()=>{
      const {lessonTimer}=await chrome.storage.session.get('lessonTimer');
      await chrome.runtime.sendMessage({type:'STOP',fingerprint:lessonTimer.fingerprint});
      const stopped=await chrome.storage.session.get('lessonTimer');
      if(stopped.lessonTimer.stopReason!=='user')throw Error('STOP did not take effect');
    });
    await popup.close();
    await second.close();
    await page.waitForTimeout(2500);
    assert.deepEqual(await page.evaluate(()=>window.events),['open-1','closed','credit','open-2']);
    fixture=course.replace('0% (5차시 중 0차시 완료)','40% (5차시 중 2차시 완료)')
      .replace('학습하기','복습하기').replace('학습하기','복습하기');
    await page.reload();
    await page.waitForFunction(()=>window.events.includes('open-3'),null,{timeout:10000});
    assert.deepEqual(await page.evaluate(()=>window.events),['open-3']);
    console.log('PASS: media end, delayed credit, stop, automatic restart on reload.');
  } finally {await c.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
