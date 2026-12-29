import test from 'node:test';
import assert from 'node:assert/strict';

async function harness(tag,{state={},courses,behavior='popup',intervalMinutes=3,settings={}}={}) {
  const listeners={};
  const event=key=>({addListener(fn){listeners[key]=fn;}});
  const list={id:1,status:'complete',url:'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy'};
  const tabs=[list];
  const data={settings:{enabled:true,dryRun:false,intervalMinutes,autoContinue:true,resumeIncomplete:false,...settings},state};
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

test('v0.11 diagnostic upgrades false and launches 12% from an all-partial list',async()=>{
  const courses=[row('매너',12),row('기획력',6),row('Photoshop',35),row('리더십',63)];
  const h=await harness('partial-upgrade',{courses,state:{activeCourse:null,paused:false}});
  assert.equal(h.data.settings.resumeIncomplete,true);
  assert.equal(h.data.settings.resumePolicyVersion,1);
  assert.equal(h.data.settings.enabled,true);
  assert.equal('dryRun' in h.data.settings,false);
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['매너']);
  assert.equal(h.data.state.activeCourse.startProgress,12);
  assert.equal(h.data.state.stage,'WAIT_CLASSROOM');
  assert.equal(h.data.state.paused,false);
});

test('explicit opt-out persists across startup and explains why partial courses are excluded',async()=>{
  const h=await harness('partial-optout',{courses:[row('진행 중',35)]});
  await h.send({type:'SET_SETTINGS',enabled:true,resumeIncomplete:false,intervalMinutes:3});
  await import('../background.js?recovery=optout-restart');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.data.settings.resumeIncomplete,false);
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,[]);
  assert.equal(h.data.state.stage,'NO_TARGET');
  assert.match(h.data.state.detail,/중간 진도 강좌 1개.*꺼져/);
  await h.send({type:'SET_SETTINGS',enabled:true,resumeIncomplete:true,intervalMinutes:3});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['진행 중']);
});

test('upgrade stops preview scheduling and preserves daily exclusions',async()=>{
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date());
  const h=await harness('partial-excluded',{courses:[row('한도',12),row('이어서',6),row('완료',100)],
    settings:{dryRun:true},state:{dailyExclusions:[{name:'한도',date}]}});
  assert.equal(h.data.settings.enabled,false);
  assert.equal(h.alarms.has('gg-classroom-monitor'),false);
  assert.equal('dryRun' in h.data.settings,false);
  await h.send({type:'PREVIEW'});
  assert.deepEqual(h.attempts,[]);
  assert.match(h.data.state.detail,/이어서.*6%/);
  await h.send({type:'SET_SETTINGS',enabled:true,intervalMinutes:3});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['이어서']);
});
