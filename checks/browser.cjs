// Optional offline integration test. Use a fresh Playwright Chromium profile.
// Every navigation is fulfilled from these fixtures. No live accounts needed.
const {chromium}=require('playwright');
const path=require('node:path');
const assert=require('node:assert/strict');
const dirs=['gg-lesson-timer','gg-course-clicker'].map(d=>path.resolve(__dirname,'..',d)).join(',');
const listURL='https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy';
const homeURL='https://smartlearning.hunet.co.kr/Home/Index_9242.aspx';
const survey='https://edu.gg.go.kr/front/survey/SurveyAction.do?method=applyFrame';
const player='https://study.hunet.co.kr/Study/WMain.aspx?courseCd=TEST&chapterNo=';
const frame='https://study.hunet.co.kr/Study/Module/Main.aspx';
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
const clip=require('node:child_process').execFileSync('ffmpeg',[
  '-loglevel','error','-f','lavfi','-i','testsrc2=s=320x180:r=10:d=2','-an','-c:v','libvpx','-f','webm','pipe:1'
]);
const video=`<video width=480 height=270 muted autoplay src="data:video/webm;base64,${clip.toString('base64')}"></video>`;
const rows=[5,6,7,8,9,10,11,12].map(i=>{
  const chapter=String(i).padStart(2,'0');
  return `<section class="cyberList" data-lesson-number="${i}">${i}차시 학습기준시간 : 1초 완료일자 : <span id="date-${chapter}"></span>
  <button id="button-${chapter}" onclick="fnStudyStart2('/Study/WMain.aspx','${chapter}')">학습하기</button></section>`;
}).join('');
const home=`<title>예시 과정</title><p id=p>현재 진도율 : 33%</p><p>1일 최대 4차시</p>${rows}
<script>
window.lessonEvents=[];
let credited=0;
function fnStudyStart2(path,chapter){
  lessonEvents.push('open-'+chapter);
  const tab=window.open('${player}'+chapter,'lecture','width=600,height=500');
  const interval=setInterval(()=>{
    if (!tab.closed) return;
    clearInterval(interval);
    lessonEvents.push('close-'+chapter);
    setTimeout(()=>{
      document.getElementById('date-'+chapter).textContent='${today}';
      document.getElementById('button-'+chapter).textContent='복습하기';
      document.querySelector('#p').textContent='현재 진도율 : '+Math.floor((4+ ++credited)*100/12)+'%';
      lessonEvents.push('credit-'+chapter);
    },1200);
  },100);
  if(chapter==='08')window.open('${survey}','survey');
}
</script>`;
const list=`<table><tr><th>과정명</th><th>학습현황</th><th>구분</th><th>학습하기</th></tr>`+
['예시 과정','다음 과정'].map((name,i)=>`<tr><td>${name}</td><td>${i?0:50}%</td><td>사이버교육</td><td><button onclick="window.open('${homeURL}?${i}')">학습하기</button></td></tr>`).join('')+'</table>';
(async()=>{
  const c=await chromium.launchPersistentContext('',{headless:true,channel:'chromium',
    executablePath:process.env.TEST_CHROME || undefined,
    args:['--disable-extensions-except='+dirs,'--load-extension='+dirs,'--disable-background-networking']});
  try {
    const visited=[];
    await c.route('**/*',async r=>{
      const u=r.request().url();
      const body=u===listURL?list:u===homeURL+"?warmup"?home.replaceAll("학습하기","복습하기"):u===homeURL+'?0'?home:u===homeURL+'?1'?'<title>다음 과정</title>':u.startsWith(player)?'<iframe src="'+frame+(u.endsWith('05')?'?paused':'')+'" width="540" height="380"></iframe>':
        u===frame+'?paused'?video.replace(' autoplay',''):u===frame?video:u===survey?'설문':null;
      if (!body) return r.abort();
      visited.push(u); console.log('fixture',u);
      await r.fulfill({body:'<meta charset=utf-8>'+body,contentType:'text/html'});
    });
    const page=await c.newPage();await page.goto(listURL);
    const warmup=await c.newPage(); await warmup.goto(homeURL+"?warmup");await warmup.waitForTimeout(1500);await warmup.close();
    for(let i=0;i<50 && c.serviceWorkers().length<2;i++)await page.waitForTimeout(200);
    const workers=c.serviceWorkers();
    for (const worker of workers) console.log("loaded",await worker.evaluate(()=>chrome.runtime.getManifest().version));
    assert.equal(workers.length,2);
    const roles=await Promise.all(workers.map(w=>w.evaluate(()=>chrome.runtime.getManifest().permissions.includes('scripting'))));
    const clicker=workers[roles.indexOf(true)];
    const popup=await c.newPage();
    await popup.goto(clicker.url().replace('background.js','popup.html'));
    const send=msg=>popup.evaluate(m=>chrome.runtime.sendMessage(m),msg);
    await send({type:'SET_SETTINGS',enabled:true,autoContinue:true,intervalMinutes:0.5,startNow:true});
    let first;
    for (let i=0;i<48 && !first;i++) {
      first=c.pages().find(p=>p.url()===player+'05');
      if (!first) await page.waitForTimeout(250);
    }
    assert.ok(first, 'the fifth lesson opened');
    const firstVideo=first.frameLocator('iframe').locator('video');
    await firstVideo.waitFor();
    assert.equal(await firstVideo.evaluate(v=>v.paused && v.currentTime===0),true);
    await first.waitForEvent('close',{timeout:45000});
    let status;
    for(let i=0;i<32;i++){
      await page.waitForTimeout(5000);
      status=await send({type:'GET_STATUS'});
      console.log(status.state.stage,status.runtime.classroomCount,status.runtime.timerReports.map(v=>[v.flow,v.chapter,v.remaining]));
      if(visited.includes(homeURL+'?1'))break;
    }
    assert.deepEqual(visited.filter(u=>u.startsWith(player)),[5,6,7,8].map(n=>player+'0'+n));
    const ran=await c.pages().find(p=>p.url()===homeURL+'?0').evaluate(()=>window.lessonEvents);
    assert.deepEqual(ran,['05','06','07','08'].flatMap(n=>['open-'+n,'close-'+n,'credit-'+n]));
    assert.equal(status.state.dailyExclusions.find(row=>row.name==='예시 과정')?.reason,'course_completion_count');
    assert.equal(visited.filter(u=>u===homeURL+'?1').length,1);
    assert.ok(c.pages().some(p=>p.url()===survey));
    assert.ok(!c.pages().some(p=>p.url().startsWith(player)));
    console.log('PASS: four sequential credits, no ninth lesson, survey kept, second course launched once.');
  } finally {await c.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
