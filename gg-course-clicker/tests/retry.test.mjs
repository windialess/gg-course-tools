import test from 'node:test';
import assert from 'node:assert/strict';

test('failed zero-progress launch can retry once in MAIN; progress and classroom block retry', async () => {
  const listeners = {};
  const event = key => ({addListener(fn){listeners[key]=fn;}});
  const list = {id:11,url:'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy',status:'complete'};
  const tabs = [list];
  const data = {
    settings:{enabled:true,dryRun:false,intervalMinutes:0.5},
    state:{paused:true,stage:'CLICK_UNCONFIRMED',activeCourse:{name:'강좌 A',seenClassroom:false,clickedAt:Date.now()}}
  };
  let progress = 0;
  let clicks = 0;
  const policy = [];
  globalThis.chrome = {
    contentSettings:{popups:{set:async args=>policy.push(args),clear:async()=>{},get:async()=>({setting:'allow'})}},
    storage:{local:{
      get:async keys=>Object.fromEntries(keys.map(k=>[k,structuredClone(data[k])])),
      set:async obj=>{for(const [k,v] of Object.entries(obj))data[k]=structuredClone(v);}
    }},
    alarms:{get:async()=>({periodInMinutes:0.5}),clear:async()=>{},create:async()=>{},onAlarm:event('alarm')},
    tabs:{query:async()=>structuredClone(tabs),get:async()=>list,reload:async id=>assert.equal(id,11),
      onCreated:event('created'),onUpdated:event('updated'),onRemoved:event('removed')},
    scripting:{executeScript:async ({target,world,args})=>{
      assert.equal(target.tabId,11);
      if(args[0]==='click'){
        assert.equal(world,'MAIN');
        assert.equal(args[1],'강좌 A');
        assert.ok(policy.some(p=>p.primaryPattern==='https://edu.gg.go.kr/*'));
        clicks++;
        // The classroom can briefly appear before the scan saves its final state.
        listeners.created({id:78,url:'https://study.hunet.co.kr/Study/Main.aspx?private=ignored'});
        listeners.removed(78);
        tabs.push({id:99,url:'https://edu.gg.go.kr/front/learning/'});
        return [{result:{ok:true,clicked:true}}];
      }
      assert.equal(world,'ISOLATED');
      return [{result:{ok:true,matchedRows:1,courses:[{name:'강좌 A',progress,hasStudyButton:true}]}}];
    }},
    runtime:{onInstalled:event('installed'),onStartup:event('startup'),onMessage:event('message')}
  };
  await import('../background.js');
  const send=msg=>new Promise(resolve=>listeners.message(msg,{},resolve));
  assert.equal((await send({type:'RETRY_FAILED'})).ok,true);
  assert.equal(clicks,1);
  assert.equal(data.state.stage,'WAIT_CLASSROOM');
  assert.equal(data.state.paused,false);
  assert.equal(data.state.activeCourse.seenClassroom,true, 'brief classroom event survives scan state writes');
  data.state.activeCourse.seenClassroom=false;
  // An already confirmed first popup must not be re-clicked.
  assert.equal((await send({type:'RETRY_FAILED'})).ok,true);
  assert.equal(clicks,1);
  data.state.paused=true;
  progress=12;
  assert.equal((await send({type:'RETRY_FAILED'})).ok,true);
  assert.equal(clicks,1);
  progress=0;
  data.state.activeCourse.seenClassroom=true;
  assert.equal((await send({type:'RETRY_FAILED'})).ok,true);
  assert.equal(clicks,1);
  tabs.push({id:77,url:'https://study.hunet.co.kr/Study/WMain.aspx?private=ignored'});
  await send({type:'RETRY_FAILED'});
  assert.equal(data.state.stage,'CLASSROOM_OPEN');
  assert.equal(clicks,1);
});
