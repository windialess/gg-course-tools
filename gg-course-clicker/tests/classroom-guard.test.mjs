import test from 'node:test';
import assert from 'node:assert/strict';

async function harness(tag,{state={},courses,behavior='popup',intervalMinutes=3,extraTabs=[],lateOpen=false,stallReadOnce=false}={}) {
  const listeners={};
  const event=key=>({addListener(fn){listeners[key]=fn;}});
  const list={id:1,status:'complete',url:'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy'};
  const tabs=[list,...structuredClone(extraTabs)];
  const data={settings:{enabled:true,dryRun:false,intervalMinutes,autoContinue:true,resumeIncomplete:true,resumePolicyVersion:1},state};
  const attempts=[];
  const alarms=new Map();
  globalThis.chrome={
    storage:{local:{get:async keys=>Object.fromEntries(keys.map(k=>[k,structuredClone(data[k])])),set:async values=>{for(const[k,v]of Object.entries(values))data[k]=structuredClone(v); if(lateOpen && values.state?.stage==='CLICK_ATTEMPT' && !tabs.some(t=>t.id===99))tabs.push({id:99,url:playerUrls[0]});}}},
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
      if (stallReadOnce) {
        stallReadOnce = false;
        return new Promise(() => {});
      }
      return [{result:{ok:true,matchedRows:courses.length,courses:structuredClone(courses)}}];
    }},
    runtime:{onInstalled:event('installed'),onStartup:event('startup'),onMessage:event('message')}
  };
  await import(`../background.js?recovery=${tag}`);
  await new Promise(resolve=>setImmediate(resolve));
  return {data,tabs,attempts,alarms,listeners,send:message=>new Promise(resolve=>listeners.message(message,{},resolve))};
}
const row=(name,progress=0)=>({name,progress,hasStudyButton:true});


import { isClassroomUrl, isTrackedClassroom, pendingLearningTabs, describeLearningTabs } from '../matcher.js';
import { detectTabEffect } from '../popupEffect.js';
const home={id:2,title:'과정 홈',url:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx'};
const playerUrls=[
  'https://smartlearning.hunet.co.kr/LearningModule?course_cd=private&chapter_no=0101',
  'https://smartlearning.hunet.co.kr/LearningModule/?CourseCd=private&ChapterNo=0101',
  'https://study.hunet.co.kr/Study/Module/Main.aspx?courseCd=private',
  'https://study.hunet.co.kr/Mov/Player/Default.aspx',
  'https://study.hunet.co.kr/Study/Other.aspx',
  'https://study.hunet.co.kr/PlayerV2/Start.aspx?Course_CD=private&Chapter_NO=0101'
];

test('all timer player route families block; list/home/survey and lookalike hosts do not',()=>{
  for(const url of playerUrls) assert.equal(isClassroomUrl(url),true,url);
  for(const url of [home.url,'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy',
    'https://smartlearning.hunet.co.kr/Survey/Index.aspx',
    'https://smartlearning.hunet.co.kr/LearningModuleFake',
    'https://study.hunet.co.kr.evil.test/Study/Main.aspx',
    'https://fake-study.hunet.co.kr/Study/Main.aspx',
    'http://study.hunet.co.kr/Study/Main.aspx']) assert.equal(isClassroomUrl(url),false,url);
});

test('only blank children of learning windows hold clicks, including descendants',()=>{
  const tabs=[home,{id:3,openerTabId:2,url:'about:blank'},{id:4,openerTabId:3},
    {id:5,url:'about:blank'},{id:6,openerTabId:2,url:'https://smartlearning.hunet.co.kr/Survey/Index.aspx'}];
  assert.deepEqual(pendingLearningTabs(tabs),[3,4]);
});

test('diagnostic player metadata excludes query strings, titles and foreign URLs',()=>{
  const result=describeLearningTabs([{id:1,title:'private-person',url:playerUrls[0]},
    {id:2,url:'https://study.hunet.co.kr/Study/123456/secret.aspx?token=private'},
    {id:3,url:'https://example.org/private'}]);
  const encoded=JSON.stringify(result);
  for(const value of ['private','123456','token','example.org'])assert.equal(encoded.includes(value),false);
  assert.equal(result[0].kind,'classroom');
  assert.equal(result[1].path,'[other-path]');
});

test('the portal launcher holds new clicks without being counted as a classroom', async () => {
  const path='https://edu.gg.go.kr/study/main.do?method=popStartNew&cmd=S&atlcNo=';
  const launchers=[{id:6,openerTabId:1,url:path+'111'},{id:7,url:path+'222'}];
  assert.deepEqual(pendingLearningTabs(launchers),[6,7]);
  assert.deepEqual(pendingLearningTabs([{id:8,url:path.replace('cmd=S','cmd=X')+'111'}]),[]);
  assert.equal(isTrackedClassroom(launchers[0],new Set([6])),false);
  const metadata=describeLearningTabs(launchers);
  assert.equal(metadata[0].kind,'course_launcher');
  assert.equal(metadata[0].path,'/study/main.do');
  assert.equal(JSON.stringify(metadata).includes('atlcNo'),false);
  const h=await harness('course-entry',{courses:[row('A')],extraTabs:launchers});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,[]);
  assert.equal(h.data.state.stage,'WAIT_CLASSROOM');
  assert.match(h.data.state.detail,/강좌 진입창/);
});

const eventNotice = {id:8,openerTabId:2,url:'https://edu.gg.go.kr/hrd/front/EhrdAction.do?method=mobRecommPop&pUserId=private'};
const surveyForm = {id:9,openerTabId:2,url:'https://edu.gg.go.kr/front/survey/SurveyAction.do?method=applyFrame'};

test('post-lesson windows are identified without counting as a launch',()=>{
  assert.deepEqual(describeLearningTabs([eventNotice,surveyForm]).map(tab=>tab.kind),['event_notice','survey_form']);
  assert.equal(JSON.stringify(describeLearningTabs([eventNotice])).includes('private'),false);
  assert.equal(detectTabEffect([home],[home,eventNotice,surveyForm],1).changed,false);
  assert.equal(isTrackedClassroom(eventNotice,new Set([eventNotice.id])),false);
});

test('the last classroom closing schedules a follow-up and verifies completion with event and survey windows present',async()=>{
  const courses=[row('A',89),row('B',0)];
  const player={id:3,openerTabId:2,url:playerUrls[0]};
  const h=await harness('completion-follow-up',{
    state:{classroomTabIds:[3],activeCourse:{name:'A',clickedAt:1,seenClassroom:true}},
    courses,extraTabs:[home,player,eventNotice,surveyForm]
  });
  h.tabs.splice(h.tabs.findIndex(tab=>tab.id===3),1);
  h.listeners.removed(3);
  await new Promise(resolve=>setImmediate(resolve));
  const name='gg-classroom-completion-check';
  assert.equal(h.alarms.get(name).delayInMinutes,0.5);
  assert.ok(h.data.state.activeCourse.absenceSince);
  assert.equal(h.data.state.completedCourses.length,0);
  courses[0].progress=100;
  await h.listeners.alarm({name});
  assert.deepEqual(h.attempts,['B']);
  assert.equal(h.data.state.completedCourses[0].source,'list_100');
  assert.ok(h.tabs.some(tab=>tab.id===8) && h.tabs.some(tab=>tab.id===9));
});

test('a stalled read of the list releases the scan for the next check',async()=>{
  const h=await harness('list-read-stalled',{courses:[row('A',0)],stallReadOnce:true});
  const stalled=await h.send({type:'RUN_ONCE'});
  assert.equal(stalled.ok,false);
  assert.deepEqual(h.attempts,[]);
  assert.match(h.data.state.lastAutomaticError.detail,/학습목록 읽기 응답 시간 초과/);
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['A']);
});

test('unrecognized player routes block repeated partial launches across worker restart',async()=>{
  const h=await harness('player-existing',{extraTabs:[home,{id:3,url:playerUrls[0]}],courses:[row('A',12),row('B',6)],
    state:{activeCourse:{name:'A',startProgress:12,clickedAt:1,seenClassroom:false}}});
  for(const url of playerUrls){
    h.tabs.find(t=>t.id===3).url=url;
    await h.send({type:'RUN_ONCE'});
    assert.equal(h.data.state.stage,'CLASSROOM_OPEN');
  }
  assert.deepEqual(h.attempts,[]);
  const status=await h.send({type:'GET_STATUS'});
  assert.equal(status.runtime.classroomCount,1);
  assert.equal(status.runtime.learningTabs.find(t=>t.tabId===3).kind,'classroom');
  await import('../background.js?recovery=guard-restart');
  await new Promise(resolve=>setImmediate(resolve));
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,[]);
});

test('blank in-flight player prevents stale active tracking from launching another course',async()=>{
  const h=await harness('player-pending',{extraTabs:[home,{id:3,openerTabId:2,url:'about:blank'}],courses:[row('A',12),row('B',6)],
    state:{activeCourse:{name:'A',startProgress:12,clickedAt:1,seenClassroom:false}}});
  await h.send({type:'RUN_ONCE'});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,[]);
  assert.equal(h.data.state.stage,'WAIT_CLASSROOM');
  assert.equal(h.data.state.activeCourse.name,'A');
  assert.equal(h.data.state.activeCourse.seenClassroom,false);
  assert.equal((await h.send({type:'GET_STATUS'})).runtime.pendingPlayerCount,1);
});

test('home/survey permit a launch; actual player holds the next click until it closes',async()=>{
  const h=await harness('player-home-survey',{extraTabs:[home,{id:8,openerTabId:2,url:'https://smartlearning.hunet.co.kr/Survey/Index.aspx'}],courses:[row('A',12),row('B',6)]});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['A']);
  h.tabs.push({id:9,url:playerUrls[0]});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['A']);
  assert.equal(h.data.state.stage,'CLASSROOM_OPEN');
  h.tabs.splice(h.tabs.findIndex(t=>t.id===9),1);
  h.data.state.activeCourse.absenceSince=Date.now()-21000;
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['A','B']);
});

test('player appearing during click preparation cancels dispatch and tentative tracking',async()=>{
  const h=await harness('player-late',{lateOpen:true,courses:[row('A',12),row('B',6)]});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,[]);
  assert.equal(h.data.state.stage,'CLASSROOM_OPEN');
  assert.equal(h.data.state.activeCourse,null);
  assert.match(h.data.state.lastClickDiagnostic.result,/취소/);
});

test('a fully rendered portal home holds new clicks and is not a loading player', async () => {
  const url='https://edu.gg.go.kr/study/main.do?cmd=S&atlcNo=7654321&method=popStartNew';
  const h=await harness('portal-home',{courses:[row('A')],extraTabs:[{id:9,url,status:'complete',openerTabId:1}]});
  const execute=chrome.scripting.executeScript;
  let text='나의 학습현황 01차시 학습기준시간 : 2분53초 누적학습시간 : 2초 학습하기';
  chrome.scripting.executeScript=async request=>{
    if (request.target.tabId!==9) return execute(request);
    assert.equal(request.world,'ISOLATED');
    const probe=Function('document','return ('+request.func.toString()+')()');
    return [{result:probe({URL:url,body:{innerText:text}})}];
  };
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.stage,'PORTAL_HOME');
  const {runtime}=await h.send({type:'GET_STATUS'});
  assert.equal(runtime.pendingPlayerCount,0);
  assert.equal(runtime.portalHomeCount,1);
  assert.equal(runtime.learningTabs.find(t=>t.tabId===9).kind,'portal_home');
  assert.equal(JSON.stringify(runtime).includes('7654321'),false);
  text='이동 중';
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.stage,'WAIT_CLASSROOM');
  assert.deepEqual(h.attempts,[]);
});

test('a parked assessment releases only its own course and never covers a running player or login',async()=>{
  const url='https://edu.gg.go.kr/study/main.do?cmd=S&atlcNo=999&method=popStartNew';
  const h=await harness('hold-portal',{courses:[row('A'),row('B')],state:{
    activeCourse:{name:'A',homeId:9,clickedAt:Date.now(),startProgress:0}
  },extraTabs:[{id:9,url,status:'complete',openerTabId:1}]});
  let flow='login';
  const execute=chrome.scripting.executeScript;
  chrome.scripting.executeScript=async req=>{
    if(req.target.tabId!==9)return execute(req);
    const probe=Function('document','return ('+req.func.toString()+')()');
    return [{result:probe({URL:url,body:{innerText:'A 나의 학습현황 01차시 학습기준시간 : 3분'},getElementById:()=>({dataset:{ggFlow:flow}})})}];
  };
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.stage,'LOGIN_REQUIRED');
  flow='exam';
  h.tabs.push({id:10,openerTabId:9,url:'https://edu.gg.go.kr/study/view.do'});
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,[]);
  h.tabs.pop();
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.attempts,['B']);
  assert.equal(h.data.state.requiredTasks[0].kind,'exam');
  assert.equal(h.data.state.completedCourses.length,0);
});

test('100% home and survey, 3 residual Hunet windows and a missing row: wait, then launch exactly one next course',async()=>{
  const name='강좌 A (2026 - 71)';
  const h=await harness('handoff',{courses:[row('B'),row('C')],state:{
    activeCourse:{name,homeId:2,clickedAt:1,seenClassroom:true}
  },extraTabs:[{...home,title:'강좌 A',status:'complete',openerTabId:1},
    {id:3,openerTabId:2,url:'https://edu.gg.go.kr/front/survey/SurveyAction.do?method=applyFrame'},
    ...[4,5,6].map(id=>({id,openerTabId:2,url:'https://study.hunet.co.kr/Study/Main.aspx',status:'complete'}))]});
  const panel={ggFlow:'running',ggStage:'cleaning',ggRun:crypto.randomUUID(),ggUpdated:String(Date.now()),ggRemaining:'3',ggChapter:'8'};
  const execute=chrome.scripting.executeScript;
  chrome.scripting.executeScript=async req=>{
    if(req.target.tabId!==2)return execute(req);
    const probe=Function('document','args','return ('+req.func.toString()+')(...args)');
    return [{result:probe({URL:home.url,title:'강좌 A',body:{innerText:'현재 진도율 : 100%'},getElementById:()=>({dataset:panel})},req.args)}];
  };
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.handoff.progress,100);
  assert.equal(h.data.state.handoff.remaining,3);
  assert.equal(h.data.state.handoff.run,panel.ggRun);
  assert.match(h.data.state.detail,/100%.*3개/);
  assert.deepEqual(h.attempts,[]);
  h.tabs.splice(-3);
  panel.ggStage='verifying';
  await h.send({type:'RUN_ONCE'});assert.deepEqual(h.attempts,[]);
  panel.ggStage=panel.ggFlow='done';panel.ggRemaining='0';
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.completedCourses[0].source,'course_home_100');
  assert.equal(h.tabs.find(t=>t.id===3).openerTabId,2);
});

test('explicit current skip goes to B and leaves A pending instead of counting it done',async()=>{
 const url='https://edu.gg.go.kr/study/main.do?cmd=S&atlcNo=999&method=popStartNew';
 const h=await harness('v2-skip',{courses:[row('A'),row('B')],state:{
   activeCourse:{name:'A',homeId:9,clickedAt:Date.now(),startProgress:0}
 },extraTabs:[{id:9,url,status:'complete',openerTabId:1}]});
 const execute=chrome.scripting.executeScript;
 chrome.scripting.executeScript=async req=>req.target.tabId===9?
   [{result:req.func.name==='readHomeFlow'?{flow:'skipped',matches:true,progress:0}:'portal_home'}]:execute(req);
 await h.send({type:'RUN_ONCE'});
 assert.deepEqual(h.attempts,['B']);
 assert.equal(h.data.state.retryQueue[0].name,'A');
 assert.equal(h.data.state.completedCourses.length,0);
});
