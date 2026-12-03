import test from 'node:test';
import assert from 'node:assert/strict';

async function harness(tag,{state={},courses,behavior='popup',intervalMinutes=3}={}) {
  const listeners={};
  const event=key=>({addListener(fn){listeners[key]=fn;}});
  const list={id:1,status:'complete',url:'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy'};
  const tabs=[list];
  const data={settings:{enabled:true,dryRun:false,intervalMinutes,autoContinue:true,resumeIncomplete:false,resumePolicyVersion:1},state};
  const attempts=[];
  const alarms=new Map();
  globalThis.chrome={
    storage:{local:{get:async keys=>Object.fromEntries(keys.map(k=>[k,structuredClone(data[k])])),set:async values=>{for(const[k,v]of Object.entries(values))data[k]=structuredClone(v);}}},
    contentSettings:{popups:{set:async()=>{},clear:async()=>{},get:async()=>({setting:'allow'})}},
    alarms:{get:async key=>alarms.get(key),clear:async key=>alarms.delete(key),create:async(key,opts)=>alarms.set(key,opts),onAlarm:event('alarm')},
    tabs:{query:async()=>structuredClone(tabs),get:async id=>structuredClone(tabs.find(t=>t.id===id)),reload:async id=>assert.equal(id,1),onCreated:event('created'),onUpdated:event('updated'),onRemoved:event('removed')},
    scripting:{executeScript:async({target,args})=>{
      assert.equal(target.tabId,1);
      if(args[0]==='click'){
        attempts.push(args[1]);
        if(attempts.length===1 && behavior==='reject')return [{result:{ok:false,error:'button changed'}}];
        if(attempts.length===1 && behavior==='throw')throw new Error('click response lost');
        if(!(attempts.length===1 && behavior==='no-popup'))tabs.push({id:100+attempts.length,url:'https://edu.gg.go.kr/front/learning/'});
        return [{result:{ok:true,clicked:true}}];
      }
      return [{result:{ok:true,matchedRows:courses.length,courses:structuredClone(courses)}}];
    }},
    runtime:{onInstalled:event('installed'),onStartup:event('startup'),onMessage:event('message')}
  };
  await import(`../background.js?recovery=${tag}`);
  await new Promise(resolve=>setImmediate(resolve));
  return {data,tabs,attempts,alarms,send:message=>new Promise(resolve=>listeners.message(message,{},resolve))};
}
const row=(name,progress=0)=>({name,progress,hasStudyButton:true});

test('arbitrary saved pause clears at startup; 3-minute monitoring still blocks a currently open classroom',async()=>{
  const h=await harness('history',{state:{paused:true,stage:'PAUSED',detail:'알 수 없는 이전 정지 기록'},courses:[row('B')]});
  assert.equal(h.data.state.paused,false);
  assert.ok(h.data.state.lastRecoveredPause);
  assert.equal(h.alarms.get('gg-classroom-monitor').periodInMinutes,3);
  h.tabs.push({id:9,url:'https://study.hunet.co.kr/Study/Main.aspx'});
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.attempts.length,0);
  assert.equal(h.data.state.paused,false);
  h.tabs.pop();
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['B']);
});

test('rejected course temporarily retries later and the next unique course runs without manual reset',async()=>{
  const h=await harness('rejected',{courses:[row('A'),row('B')],behavior:'reject'});
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.paused,false);
  assert.equal(h.data.state.stage,'RETRY_PENDING');
  assert.ok(h.data.state.retryQueue[0].notBefore >= Date.now()+359000,'3-minute mode leaves one full check for other candidates');
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['A','B']);
  assert.equal(h.data.state.paused,false);
});

test('unconfirmed click does not stop monitoring or immediately click twice; later checks move to another course',async()=>{
  const h=await harness('unconfirmed',{courses:[row('A'),row('B')],behavior:'no-popup'});
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.paused,false);
  assert.equal(h.data.state.stage,'WAIT_CLASSROOM');
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['A'],'launch grace prevents immediate duplicate');
  h.data.state.activeCourse.clickedAt=Date.now()-31000;
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['A','B']);
  assert.equal(h.data.state.retryQueue[0].name,'A');
});

test('tracked incomplete course with no classroom is parked after the transition gap without claiming completion',async()=>{
  const h=await harness('gap',{state:{activeCourse:{name:'A',clickedAt:1,seenClassroom:true,absenceSince:Date.now()-21000}},courses:[row('A',57),row('B')]});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['B']);
  assert.equal(h.data.state.completedCourses.length,0);
  assert.equal(h.data.state.retryQueue[0].name,'A');
  assert.equal(h.data.state.paused,false);
});

test('ambiguous names are skipped so another uniquely identified course can proceed',async()=>{
  const h=await harness('duplicates',{courses:[row('A'),row('A'),row('B')]});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['B']);
  assert.equal(h.data.state.paused,false);
});

test('a click exception remains pending and is rechecked instead of becoming a persistent stop',async()=>{
  const h=await harness('exception',{courses:[row('A'),row('B')],behavior:'throw'});
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.paused,false);
  assert.equal(h.data.state.stage,'RETRY_PENDING');
  assert.equal(h.data.state.activeCourse.launchUnconfirmed,true);
  h.data.state.activeCourse.clickedAt=Date.now()-31000;
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['A','B']);
});
