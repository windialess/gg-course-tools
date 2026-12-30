const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const root=path.join(__dirname,'..');
function harness(){
  let now=Date.parse('2026-11-08T14:59:00Z'); // 23:59 KST
  class Clock extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
  const session={},local={},events=[];
  const doc={fingerprint:'fp',rows:[
    {number:11,chapter:'1100',seconds:70,complete:false},
    {number:12,chapter:'1200',seconds:70,complete:false},
  ],dailyLimit:1,completedToday:1,dailyQuotaNotice:false,title:'Example'};
  const chrome={
    storage:{session:{get:async k=>({[k]:session[k]}),set:async v=>Object.assign(session,v)},
      local:{get:async k=>Object.fromEntries((Array.isArray(k)?k:[k]).map(key=>[key,local[key]])),set:async v=>Object.assign(local,v),remove:async k=>{delete local[k]}}},
    tabs:{sendMessage:async(id,m)=>{
      if(id===10 && m.type==='SCAN_LESSONS') return {ok:true,nonce:'x',data:doc};
      if(id===10 && m.type==='OPEN_LESSON') return {ok:true};
      throw Error('unexpected tab message');
    },get:async()=>{throw Error('not present')},query:async()=>[],remove:async()=>{},
    onCreated:{addListener(){}},onRemoved:{addListener(){}}},
    alarms:{create:async()=>{},clear:async()=>{},onAlarm:{addListener(){}}},
    action:{setBadgeText:async()=>{}},
    notifications:{create:async()=>{}},
    runtime:{getManifest:()=>({version:'0.2.9'}),onMessage:{addListener(){}},onStartup:{addListener(){}}}
  };
  const ctx=vm.createContext({crypto,URL,Date:Clock,Intl,console,setTimeout,clearTimeout,chrome});
  ctx.globalThis=ctx;
  ctx.importScripts=(...names)=>names.forEach(n=>vm.runInContext(fs.readFileSync(path.join(root,n),'utf8'),ctx,{filename:n}));
  vm.runInContext(fs.readFileSync(path.join(root,'background.js'),'utf8'),ctx,{filename:'background.js'});
  return {ctx,session,local,doc,now:v=>{now=v},getNow:()=>now};
}
(async()=>{
  const h=harness();
  // Legacy globally-scoped blocks from v0.2.8 must be discarded on upgrade.
  h.local.lessonTimerDailyBlock={date:'2026-11-08',reason:'daily-limit'};
  assert.equal(await h.ctx.currentDailyBlock('fp'),null);
  assert.equal('lessonTimerDailyBlock' in h.local,false);
  assert.ok(h.local.lessonTimerDiagnosticEvents.some(x=>x.code==='daily-block-cleared'));
  // Course list completion counts are advisory even when >= nominal daily limit.
  await h.ctx.start({nonce:'x',startNumber:11},{url:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx',frameId:0,tab:{id:10}});
  assert.equal(h.session.lessonTimer.phase,'opening');
  assert.equal(h.session.lessonTimer.queue.length,2,'do not truncate queue using an unreliable count');
  assert.equal(h.local.lessonTimerDailyBlock,undefined);
  assert.ok(h.local.lessonTimerDiagnosticEvents.some(x=>x.code==='quota-estimate-ignored'));
  await h.ctx.checkAlarm();
  assert.equal(h.session.lessonTimer.phase,'opening','quota estimate alone cannot stop running timer');
  // Explicit site warning is authoritative and persists for current Seoul day.
  await h.ctx.stopForDailyLimit(h.session.lessonTimer,'site-notice');
  assert.ok(await h.ctx.currentDailyBlock('fp'));
  assert.equal((await h.ctx.currentDailyBlock('fp')).date,'2026-11-08');
  assert.equal(await h.ctx.currentDailyBlock('different-course'),null);
  // Daily reset is Asia/Seoul, not UTC.
  h.now(Date.parse('2026-11-08T15:01:00Z'));
  assert.equal(await h.ctx.currentDailyBlock('fp'),null);
  assert.equal(Object.keys(h.local.lessonTimerCourseBlocks||{}).length,0);
  assert.ok(h.local.lessonTimerDiagnosticEvents.some(x=>x.code==='daily-block-cleared'&&x.facts.reason==='new-seoul-day'));
  // Inferred quota must never set a new confirmed block.
  await h.ctx.stopForDailyLimit(null,'quota-reached');
  assert.equal(Object.keys(h.local.lessonTimerCourseBlocks||{}).length,0);
  // Test diagnostics adds only counts/dates/provenance, no names or IDs.
  const report=await h.ctx.diagnosticReport();
  assert.equal(report.schema,'lesson-timer-diagnostics-v2');
  assert.equal(report.dailyBlocked,false);
  assert.equal(report.blockScope,'current-course');
  assert.equal(report.blockedCourseCount,0);
  assert.equal(report.localDate,'2026-11-09');
  assert.equal(report.probes.home,undefined);
  assert.ok(!JSON.stringify(report).includes('Example'));
  console.log('Daily quota tests passed: legacy clearance, count-only advisory, confirmed notice, Seoul rollover, privacy.');
})().catch(e=>{console.error(e);process.exitCode=1});
