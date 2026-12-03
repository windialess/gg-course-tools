import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectCourseHome } from '../courseHome.js';
import { isCourseHomeUrl } from '../matcher.js';

test('course-home reading requires the exact origin, course title and current progress label', () => {
  globalThis.document={URL:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx',title:'강좌 A',body:{innerText:'나의 학습현황 진도율: 57% 현재 진도율 : 100% 설문하기'}};
  assert.deepEqual(inspectCourseHome('강좌 A (2026 - 2)'),{ok:true,progress:100});
  assert.equal(inspectCourseHome('강좌 B (2026 - 2)').ok,false);
  document.body.innerText='설문을 제출해 주세요. 100%';
  assert.equal(inspectCourseHome('강좌 A (2026 - 2)').ok,false,'survey notice alone is not completion evidence');
  document.querySelectorAll=()=>[{contentDocument:{URL:'https://smartlearning.hunet.co.kr/Home/Contents.aspx',body:{innerText:'현재 진도율:100%'}}}];
  assert.deepEqual(inspectCourseHome('강좌 A (2026 - 2)'),{ok:true,progress:100},'read-only same-origin frames are supported');
  document.URL='https://smartlearning.hunet.co.kr.evil.test/Home/Index_9242.aspx';
  assert.equal(inspectCourseHome('강좌 A (2026 - 2)').ok,false);
  assert.equal(isCourseHomeUrl(document.URL),false);
});

async function harness(tag,{state={},courses,home=null,debuggerEnabled=false}={}) {
  const listeners={};
  const event=name=>({addListener(fn){listeners[name]=fn;}});
  const list={id:1,status:'complete',url:'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy'};
  const tabs=[list,...(home?[home]:[])];
  const data={settings:{enabled:true,dryRun:false,intervalMinutes:0.5,autoContinue:true,resumeIncomplete:false,resumePolicyVersion:1},state};
  const clicks=[];
  let failReload=false;
  const accepted=[];
  globalThis.chrome={
    storage:{local:{get:async keys=>Object.fromEntries(keys.map(k=>[k,structuredClone(data[k])])),set:async obj=>{for(const[k,v]of Object.entries(obj))data[k]=structuredClone(v);}}},
    contentSettings:{popups:{set:async()=>{},clear:async()=>{},get:async()=>({setting:'allow'})}},
    alarms:{get:async()=>({periodInMinutes:0.5}),clear:async()=>{},create:async()=>{},onAlarm:event('alarm')},
    tabs:{query:async()=>structuredClone(tabs),get:async id=>structuredClone(tabs.find(t=>t.id===id)),reload:async id=>{assert.equal(id,1);if(failReload){failReload=false;throw new Error('학습목록 로딩이 오래 걸립니다.');}},onCreated:event('created'),onUpdated:event('updated'),onRemoved:event('removed')},
    scripting:{executeScript:async({target,func,args})=>{
      if(target.tabId!==1){
        assert.equal(target.tabId,2,'only the matching course home is read');
        assert.equal(func.name,'inspectCourseHome');
        return [{result:{ok:true,progress:100}}];
      }
      if(args[0]==='click'){
        clicks.push(args[1]);
        tabs.push({id:100+clicks.length,url:'https://edu.gg.go.kr/front/learning/'});
        return [{result:{ok:true,clicked:true}}];
      }
      return [{result:{ok:true,matchedRows:courses.length,courses:structuredClone(courses)}}];
    }},
    runtime:{onInstalled:event('installed'),onStartup:event('startup'),onMessage:event('message')}
  };
  if(debuggerEnabled)chrome.debugger={
    attach:async()=>{},detach:async()=>{},
    sendCommand:async(target,method)=>{if(method==='Page.handleJavaScriptDialog')accepted.push(target.tabId);},
    onEvent:event('native'),onDetach:event('detach')
  };
  await import(`../background.js?case=${tag}`);
  await new Promise(resolve=>setImmediate(resolve));
  const send=msg=>new Promise(resolve=>listeners.message(msg,{},resolve));
  return {data,tabs,clicks,send,listeners,accepted,failNextReload(){failReload=true;}};
}

const row=(name,progress)=>({name,progress,hasStudyButton:true});
test('provided v0.9 pause recovers, missing course is deferred, and subsequent courses keep launching', async()=>{
  const courses=[row('강좌 B',0),row('강좌 C',0)];
  const h=await harness('missing',{state:{paused:true,detail:'이전 강좌를 목록에서 유일하게 찾지 못했습니다.',activeCourse:{name:'강좌 A',clickedAt:1,seenClassroom:true}},courses});
  h.failNextReload();
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.clicks.length,0);
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.clicks,['강좌 B']);
  assert.equal(h.data.state.paused,false);
  assert.equal(h.data.state.deferredCourses[0].name,'강좌 A');
  assert.equal(h.data.state.completedCourses.length,0,'missing is not marked complete');
  courses[0].progress=100;
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.clicks,['강좌 B','강좌 C'],'continuation is not limited to the first launch');
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.clicks.length,2,'unfinished tracked target still prevents duplicate clicking');
});

test('survey alert is accepted without submitting its form; home 100% overrides stale list 57%',async()=>{
  const name='강좌 A (2026 - 2)';
  const home={id:2,url:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx',title:'강좌 A'};
  const h=await harness('survey',{state:{activeCourse:{name,clickedAt:123,seenClassroom:true}},courses:[row(name,57),row('강좌 B',0)],home,debuggerEnabled:true});
  h.listeners.native({tabId:2},'Page.javascriptDialogOpening',{type:'alert',url:home.url,message:'설문을 제출해 주세요.'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(h.accepted,[2]);
  assert.deepEqual(h.data.state.surveyPending,[name]);
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.clicks,['강좌 B']);
  assert.equal(h.data.state.completedCourses[0].source,'course_home_100');
  assert.ok(h.tabs.some(t=>t.id===2),'course home remains open');
  assert.equal(h.data.state.paused,false);
});

test('a previous course home can release its late survey alert without an active match',async()=>{
  const name='강좌 A (2026 - 2)';
  const next='강좌 B';
  const home={id:2,url:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx',title:'강좌 A'};
  const completedCourses=[{name,at:123,source:'course_home_100'}];
  const h=await harness('late-survey',{state:{completedCourses},courses:[row(next,0)],home,debuggerEnabled:true});
  const event=(overrides={})=>h.listeners.native({tabId:2},'Page.javascriptDialogOpening',{
    type:'alert',url:'https://smartlearning.hunet.co.kr/Home/Contents.aspx',message:'설문을 제출해 주세요',...overrides
  });
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  event({message:'설문을 제출하시겠습니까?'});
  event({type:'confirm'});
  event({url:'https://other.test/Home/Contents.aspx'});
  await settle();
  assert.deepEqual(h.accepted,[]);
  event();
  await settle();
  assert.deepEqual(h.accepted,[2]);
  assert.deepEqual(h.data.state.surveyPending,[name]);
  assert.equal(h.data.state.lastSurveyNotice.accepted,true);
  assert.equal(h.data.state.lastSurveyNotice.name,name);
  assert.equal(h.data.state.activeCourse,null);
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.clicks,[next]);
  event({message:'설문을\n제출해 주세요.'});
  await settle();
  assert.deepEqual(h.accepted,[2,2]);
  assert.equal(h.data.state.activeCourse.name,next);
  assert.deepEqual(h.data.state.completedCourses,completedCourses);
  assert.ok(h.tabs.some(t=>t.id===2));
});

test('a pre-click loading failure retries on the next check without permanent pause',async()=>{
  const h=await harness('loading',{courses:[row('강좌 B',0)]});
  h.failNextReload();
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.stage,'RETRY_PENDING');
  assert.equal(h.data.state.paused,false);
  assert.equal(h.clicks.length,0);
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.clicks,['강좌 B']);
});
