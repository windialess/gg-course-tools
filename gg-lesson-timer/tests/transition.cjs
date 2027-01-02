const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const root=path.join(__dirname,'..');
function createHarness(){
  let now=1700000000000;
  class Clock extends Date {constructor(...args){super(...(args.length ? args : [now]));} static now(){return now;}}
  const session={},local={lessonMode:'timer'},logs=[],removed=[];
  const tabs={20:{id:20,url:'https://study.hunet.co.kr/Study/Main.aspx?courseCd=TEST&chapterNo=0101',openerTabId:10}};
  let playerCheck;
  const alarms=new Map();
  const chrome={
    storage:{session:{get:async k=>({[k]:session[k]}),set:async obj=>Object.assign(session,obj)},
      local:{get:async k=>Object.fromEntries((Array.isArray(k)?k:[k]).map(key=>[key,local[key]])),set:async obj=>Object.assign(local,obj),remove:async k=>{delete local[k];}}},
    tabs:{sendMessage:async (id,msg)=>{
      if (id===10 && msg.type==='OPEN_LESSON') return {ok:true};
      if (id===10 && msg.type==='SCAN_LESSONS') return {ok:true,nonce:'x',data:{fingerprint:'fp',dailyQuotaNotice:false,dailyLimit:null,completedToday:0}};
      if (id===20 && msg.type==='CHECK_PLAYER' && playerCheck) return playerCheck;
      throw Error('no tab response');
    },query:async()=>[],get:async id=>{if(!tabs[id]) throw Error('closed');return tabs[id];},
    remove:async id=>{removed.push(id);delete tabs[id];},onCreated:{addListener(){}},onRemoved:{addListener(){}}},
    alarms:{create:async(n,opts)=>{alarms.set(n,opts);},clear:async n=>{alarms.delete(n);},onAlarm:{addListener(){}}},
    action:{setBadgeText:async()=>{}},
    notifications:{create:async()=>{}},
    runtime:{getManifest:()=>({version:'0.2.9'}),onMessage:{addListener(){}},onStartup:{addListener(){}}}
  };
  const context=vm.createContext({URL,Date:Clock,Intl,console,setTimeout,clearTimeout,chrome});
  context.globalThis=context;
  context.importScripts=(...names)=>{for(const name of names){vm.runInContext(fs.readFileSync(path.join(root,name),'utf8'),context,{filename:name});}};
  vm.runInContext(fs.readFileSync(path.join(root,'background.js'),'utf8'),context,{filename:'background.js'});
  return {context,session,local,logs,removed,alarms,setNow(value){now=value;},getNow(){return now;},chrome,tabs,
    setPlayerCheck(value){playerCheck=value;}};
}
(async()=>{
  const h=createHarness();
  const state={phase:'waiting',title:'test',fingerprint:'fp',homeTab:10,
    course:'TEST',nonce:'x',queue:[{number:1,chapter:'0101',seconds:60},{number:2,chapter:'0102',seconds:60}],
    index:1,playerTab:20,playerDocument:'old',playerToken:'old-token',lastBeat:h.getNow()};
  await h.context.openCurrent(state);
  assert.equal(h.session.lessonTimer.transition.checks,0);
  assert.equal(h.session.lessonTimer.dueAt,h.getNow()+60000);
  // The player was not recognized. Do not close on the initial wait alone.
  h.setNow(h.getNow()+60000);
  await h.context.checkAlarm();
  assert.equal(h.session.lessonTimer.phase,'opening');
  assert.equal(h.session.lessonTimer.transition.checks,1);
  assert.deepEqual(h.removed,[]);
  assert.equal(h.session.lessonTimer.dueAt,h.getNow()+30000);
  // Second recheck: stop, record an error, close only the previously verified player.
  h.setNow(h.getNow()+30000);
  await h.context.checkAlarm();
  assert.equal(h.session.lessonTimer.phase,'stopped');
  assert.equal(h.session.lessonTimer.stopReason,'error');
  assert.deepEqual(h.removed,[20]);
  const events=h.local.lessonTimerDiagnosticEvents;
  assert.deepEqual(Array.from(events.filter(e=>e.code==='transition-recheck').map(e=>e.facts.attempt)),[1,2]);
  assert.ok(events.some(e=>e.code==='close-player' && e.facts.result==='ok'));
  // Only the warned course is paused, not the entire training portal.
  const h2=createHarness();
  await h2.context.stopForDailyLimit(null,'site-notice',null,'course-fingerprint-a');
  assert.ok(await h2.context.currentDailyBlock('course-fingerprint-a'));
  assert.equal(await h2.context.currentDailyBlock('course-fingerprint-b'),null);
  const h3=createHarness();
  const stateDone={phase:'waiting',title:'demo',queue:[{number:1,chapter:'0101',seconds:5}],index:0,homeTab:10,
    playerTab:20,course:'TEST',notificationSentAt:1};
  await h3.context.finish(stateDone,'시간이 지났습니다.','done');
  assert.equal(h3.session.lessonTimer.stopReason,'timer-ended');
  assert.equal(h3.session.lessonTimer.phase,'done');
  assert.equal(h3.session.lessonTimer.playerClosed,true);
  const h4=createHarness();
  const originalDue=h4.getNow()+60000;
  h4.session.lessonTimer={phase:'waiting',fingerprint:'fp',homeTab:10,course:'TEST',nonce:'x',
    queue:[{number:1,chapter:'0101',seconds:60},{number:2,chapter:'0102',seconds:60}],index:0,
    playerTab:20,playerToken:'original',playerVerifiedAt:h4.getNow(),lastBeat:h4.getNow(),dueAt:originalDue};
  h4.setNow(h4.getNow()+20000);
  await h4.context.checkAlarm();
  assert.equal(h4.session.lessonTimer.playerCheckFailures,1);
  h4.tabs[20].url='https://study.hunet.co.kr/Player/Watch?course_code=TEST&chapter_number=0101';
  h4.setPlayerCheck({ok:true,documentToken:'reloaded',signal:'media'});
  h4.setNow(h4.getNow()+10000);
  await h4.context.checkAlarm();
  assert.equal(h4.session.lessonTimer.phase,'waiting');
  assert.equal(h4.session.lessonTimer.playerToken,'reloaded');
  assert.equal(h4.session.lessonTimer.dueAt,originalDue+30000);
  assert.equal(h4.alarms.get('lesson-deadline').when,originalDue+30000);
  h4.tabs[20].url='https://study.hunet.co.kr/Player/Watch?course_code=OTHER&chapter_number=0101';
  await h4.context.checkAlarm();
  assert.equal(h4.session.lessonTimer.playerCheckFailures,1,'another course cannot inherit the timer');
  h4.tabs[20].url='https://study.hunet.co.kr/Player/Watch?courseCode=TEST&chapterNumber=0101';
  h4.setPlayerCheck({ok:false,signal:'login'});
  await h4.context.checkAlarm();
  assert.equal(h4.session.lessonTimer.stopReason,'login-required');
  assert.deepEqual(h4.removed,[],'login warning stays available to the user');
  const h5=createHarness();
  h5.tabs[10]={id:10,url:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx?token=private'};
  h5.chrome.tabs.query=async()=>Object.values(h5.tabs);
  h5.chrome.tabs.sendMessage=async(_id,message)=>{
    assert.equal(message.type,'DIAG_HOME');
    return {scanOk:false,unsupportedCount:2,loginNotice:true,privateField:'private'};
  };
  const report=await h5.context.diagnosticReport();
  assert.equal(report.state,null);
  assert.equal(report.visibleLearningTabs.homeCount,1);
  assert.equal(report.probes.home.unsupportedCount,2);
  assert.equal(report.probes.home.loginNotice,true);
  assert.equal(JSON.stringify(report).includes('token=private'),false);
  console.log('Transition regression tests passed: 60s wait, two checks, safe close, quota persistence, timer-only completion.');
})().catch(err=>{console.error(err);process.exitCode=1;});
