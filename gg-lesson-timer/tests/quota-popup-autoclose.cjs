const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root=path.join(__dirname,'..');
const source=name=>fs.readFileSync(path.join(root,name),'utf8');
const message='금일 학습할 수 있는 제한을 넘었으므로 진도체크가 되지 않습니다.';

// The exact new site warning must be recognized in both worlds, without
// treating neutral daily-limit policy text as an error.
{
  const context={URL, Date, Intl,console};context.globalThis=context;
  vm.runInNewContext(source('core.js'),context);
  assert.equal(context.LessonCore.isDailyQuotaNotice(message),true);
  assert.equal(context.LessonCore.isDailyQuotaNotice('1일 최대 6차시 학습이 가능합니다.'),false);
  const events=[];
  const window={alert(){},confirm(){return true},dispatchEvent:e=>events.push(e)};
  vm.runInNewContext(source('quota-alert.js'),{window,Reflect,CustomEvent:class {constructor(type,opts){this.type=type;this.detail=opts.detail}}});
  window.alert(message);
  assert.equal(events.length,1);
  assert.equal(events[0].detail.quota,true);
}

function harness(){
  const session={},local={},calls=[];
  const listeners={};
  const known='https://study.hunet.co.kr/Study/WMain.aspx?courseCd=course1&chapterNo=6';
  const home='https://smartlearning.hunet.co.kr/Home/Index_9242.aspx';
  const list='https://smartlearning.hunet.co.kr/Home/Index_9242.aspx?courseCd=course1&chapterNo=6';
  const tabs={11:{id:11,url:home},22:{id:22,url:known,openerTabId:null},33:{id:33,url:list,openerTabId:11}};
  const chrome={
    storage:{session:{get:async k=>({[k]:session[k]}),set:async v=>Object.assign(session,v)},
      local:{get:async k=>Object.fromEntries((Array.isArray(k)?k:[k]).map(key=>[key,local[key]])),set:async v=>Object.assign(local,v),remove:async k=>{delete local[k]}}},
    tabs:{get:async id=>{if(!tabs[id]) throw Error('no tab');return tabs[id]},remove:async id=>{calls.push(['remove',id]);delete tabs[id]},
      query:async()=>[],sendMessage:async()=>({ok:true}),onCreated:{addListener(){}},onRemoved:{addListener(){}}},
    alarms:{create:async()=>{},clear:async()=>{},onAlarm:{addListener(){}}},
    action:{setBadgeText:async()=>{}},notifications:{create:async()=>{}},
    runtime:{getManifest:()=>({version:'0.2.9'}),onMessage:{addListener(fn){listeners.message=fn}},onStartup:{addListener(){}}}
  };
  const ctx=vm.createContext({URL,Date,Intl,console,setTimeout,clearTimeout,chrome});ctx.globalThis=ctx;
  ctx.importScripts=(...files)=>files.forEach(file=>vm.runInContext(source(file),ctx,{filename:file}));
  vm.runInContext(source('background.js'),ctx,{filename:'background.js'});
  async function dispatch(tabId,type='DAILY_LIMIT_NOTICE',src='native-dialog'){
    return await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('message timeout')),2000);
      listeners.message({type,source:src},{tab:tabs[tabId],url:tabs[tabId]?.url,frameId:0},result=>{clearTimeout(timer);resolve(result)});
    });
  }
  return {ctx,local,session,calls,tabs,home,known,dispatch};
}
(async()=>{
  // A quota alert may occur AFTER the timer finished, so do not require an
  // active state in order to close its exact player tab.
  const h=harness();
  h.session.lessonTimer={phase:'done',queue:[{chapter:'6',number:6}],index:0,course:'course1',fingerprint:'coursefp',homeTab:11,playerTab:null};
  await h.dispatch(22);
  assert.deepEqual(h.calls,[['remove',22]]);
  assert.ok(await h.ctx.currentDailyBlock('coursefp'));
  assert.ok(h.local.lessonTimerDiagnosticEvents.some(e=>e.code==='quota-player-closed'));
  assert.equal(h.session.lessonTimer.phase,'done');

  // A learning-list/course-home URL must never be closed even when the same
  // keys (courseCd, chapterNo) are present.
  const list=harness();
  list.session.lessonTimer={phase:'done',queue:[{chapter:'6',number:6}],index:0,homeTab:11};
  await list.dispatch(33);
  assert.deepEqual(list.calls,[]);
  assert.equal(Object.keys(list.local.lessonTimerCourseBlocks||{}).length,0);
  // A trusted home notice while running remains a stop, but does not close
  // the home tab itself or open a new course.
  const active=harness();
  active.session.lessonTimer={phase:'opening',queue:[{chapter:'6',number:6}],index:0,homeTab:11,fingerprint:'home-fingerprint',playerTab:null,
    createdTabIds:[],stopReason:null};
  await active.dispatch(11);
  assert.deepEqual(active.calls,[]);
  assert.equal(active.session.lessonTimer.phase,'stopped');
  assert.ok(await active.ctx.currentDailyBlock('home-fingerprint'));
  console.log('Quota popup auto-close tests passed: exact warning, inactive player, list exclusion, active home stop.');
})().catch(e=>{console.error(e);process.exitCode=1});
