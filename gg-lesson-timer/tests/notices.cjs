const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const root=path.join(__dirname,'..');
const script=name=>fs.readFileSync(path.join(root,name),'utf8');
{
  const events=[];let originalCalls=0;
  const window={alert:()=>{originalCalls++;},confirm:()=>{originalCalls++;return true;},dispatchEvent:e=>events.push(e)};
  const context={window,Reflect,CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}}};
  vm.runInNewContext(script('quota-alert.js'),context);
  window.alert('1일 최대 6차시 학습이 가능합니다.');
  assert.equal(events.length,0,'neutral guideline should not be mistaken for quota error');
  window.confirm('1일 학습 횟수를 초과했습니다.');
  assert.equal(events.length,1);
  assert.equal(events[0].detail.quota,true);
  assert.equal(originalCalls,2,'site alert/confirm must still be shown');
}
async function monitor(text){
  const sent=[],events=[];
  const el={textContent:text,getClientRects:()=>[{width:1}]};
  const document={body:{},documentElement:{},querySelectorAll:selector=>[el],addEventListener:()=>{}};
  const window={addEventListener:(name,cb)=>events.push({name,cb})};
  const chrome={runtime:{sendMessage:async msg=>{sent.push(msg);}}};
  const context={URL,Date,Intl,console,window,document,chrome,
    setTimeout:fn=>{fn();return 1;},MutationObserver:class{observe(){}}};
  context.globalThis=context;
  vm.runInNewContext(script('core.js'),context);
  vm.runInNewContext(script('quota-monitor.js'),context);
  await Promise.resolve();
  return sent;
}
(async()=>{
  assert.equal((await monitor('1일 최대 6차시까지 가능합니다.')).length,0);
  assert.equal((await monitor('오늘 학습 가능 차시를 초과했습니다.'))[0].type,'DAILY_LIMIT_NOTICE');
  assert.equal((await monitor('동영상을 재생할 수 없습니다.'))[0].type,'FATAL_LESSON_NOTICE');
  assert.equal((await monitor('영상 재생 시 오류 조치 방법')).length,0);
  console.log('Notice detector tests passed: neutral guidance ignored, quota/fatal notices reported, native dialogs preserved.');
})().catch(err=>{console.error(err);process.exitCode=1;});
