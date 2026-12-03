const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const dir=path.join(__dirname,'..');
const storage=(target)=>({
  get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,target[k]])),
  set:async values=>Object.assign(target,values),
  remove:async key=>{delete target[key]}
});
const state={phase:'waiting',title:'course-two',fingerprint:'course-two-fp',course:'course2',
  queue:[{number:3,chapter:'03',seconds:400}],index:0,homeTab:2,playerTab:44,
  lastBeat:Date.now()};
const one='https://study.hunet.co.kr/Study/WMain.aspx?courseCd=course1&chapterNo=05';
const two='https://study.hunet.co.kr/Study/WMain.aspx?courseCd=course2&chapterNo=03';
const tabs={11:{id:11,url:one},44:{id:44,url:two,openerTabId:2}};
const session={lessonTimer:state},local={},closed=[],events={};
const chrome={
  storage:{session:storage(session),local:storage(local)},
  tabs:{get:async id=>{if (!tabs[id])throw Error('closed');return tabs[id]},remove:async id=>{closed.push(id);delete tabs[id]},query:async()=>[],sendMessage:async()=>({ok:true}),onCreated:{addListener(){}},onRemoved:{addListener(){}}},
  alarms:{create:async()=>{},clear:async()=>{},onAlarm:{addListener(fn){events.alarm=fn}}},
  action:{setBadgeText:async()=>{}},notifications:{create:async()=>{}},
  runtime:{getManifest:()=>({version:'0.2.9'}),onMessage:{addListener(fn){events.message=fn}},onStartup:{addListener(){}}}
};
const ctx=vm.createContext({URL,Date,Intl,console,chrome,setTimeout,clearTimeout});ctx.globalThis=ctx;
ctx.importScripts=(...names)=>names.forEach(n=>vm.runInContext(fs.readFileSync(path.join(dir,n),'utf8'),ctx,{filename:n}));
vm.runInContext(fs.readFileSync(path.join(dir,'background.js'),'utf8'),ctx,{filename:'background.js'});
const dispatch=(message,tab)=>new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('timeout')),2000);
  events.message(message,{tab,url:tab.url,frameId:0},r=>{clearTimeout(timer);resolve(r)});
});
(async()=>{
  // A server notice on an unrelated known player can close THAT player, but
  // cannot stop the simultaneously running, different course.
  await dispatch({type:'DAILY_LIMIT_NOTICE',source:'native-dialog'},tabs[11]);
  assert.deepEqual(closed,[11]);
  assert.equal(session.lessonTimer.phase,'waiting');
  assert.equal(Object.keys(local.lessonTimerCourseBlocks||{}).length,0);
  // If this current course gets its own notice, it is paused until day rollover.
  await dispatch({type:'DAILY_LIMIT_NOTICE',source:'native-dialog'},tabs[44]);
  assert.equal(session.lessonTimer.phase,'stopped');
  assert.ok(await ctx.currentDailyBlock('course-two-fp'));
  assert.equal(await ctx.currentDailyBlock('course-one-fp'),null);
  const report=await ctx.diagnosticReport();
  assert.equal(report.dailyBlocked,true);
  assert.equal(report.blockScope,'current-course');
  assert.equal(report.blockedCourseCount,1);
  assert.ok(!JSON.stringify(report).includes('course-two-fp'));
  assert.ok(!JSON.stringify(report).includes('course2'));
  console.log('Course-scope tests passed: unrelated player safety, course-scoped blocking, diagnostic privacy.');
})().catch(err=>{console.error(err);process.exitCode=1});
