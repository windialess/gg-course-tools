import test from 'node:test';
import assert from 'node:assert/strict';
import { QUOTA_NOTICE, koreaDate } from '../coursePolicy.js';

const playerUrl = 'https://smartlearning.hunet.co.kr/LearningModule';
const courseHome = {id:2,title:'직접 연 강좌',url:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx'};
const player = {id:3,openerTabId:2,url:playerUrl};
const courses = [
  {name:'직접 연 강좌 (2026 - 1)',progress:30,hasStudyButton:true},
  {name:'다른 강좌 (2026 - 1)',progress:25,hasStudyButton:true}
];

async function fixture(tag, { savedCourses = courses, dryRun = false, initiallyOpen = true } = {}) {
  const handlers = {};
  const event = name => ({addListener(fn) { handlers[name] = fn; }});
  const list = {id:1,status:'complete',url:'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy'};
  const tabs = initiallyOpen ? [list,{...courseHome},{...player}] : [list,{...courseHome}];
  const data = {settings:{enabled:true,dryRun,intervalMinutes:0.5,resumeIncomplete:true,autoContinue:true},
    state:{lastCourses:savedCourses,activeCourse:null}};
  const attached = [];
  const accepted = [];
  const removed = [];
  const clicked = [];
  globalThis.chrome = {
    storage:{local:{get:async keys=>Object.fromEntries(keys.map(k=>[k,structuredClone(data[k])])),
      set:async values=>Object.assign(data,structuredClone(values))}},
    contentSettings:{popups:{set:async()=>{},clear:async()=>{},get:async()=>({setting:'allow'})}},
    alarms:{get:async()=>({periodInMinutes:0.5}),clear:async()=>{},create:async()=>{},onAlarm:event('alarm')},
    tabs:{query:async()=>structuredClone(tabs),get:async id=>structuredClone(tabs.find(t=>t.id===id)),
      reload:async id=>assert.equal(id,1),remove:async id=>{
        removed.push(id);
        tabs.splice(tabs.findIndex(t=>t.id===id),1);
        handlers.detach({tabId:id},'target_closed');
        handlers.removed(id);
      },onCreated:event('created'),onUpdated:event('updated'),onRemoved:event('removed')},
    scripting:{executeScript:async({target,args})=>{
      assert.equal(target.tabId,1);
      if(args[0]==='click') {
        clicked.push(args[1]);
        tabs.push({id:4,title:'다른 강좌',url:playerUrl});
        return [{result:{ok:true,clicked:true}}];
      }
      return [{result:{ok:true,matchedRows:savedCourses.length || courses.length,courses:savedCourses.length ? savedCourses : courses}}];
    }},
    debugger:{attach:async({tabId})=>attached.push(tabId),detach:async()=>{},
      sendCommand:async({tabId},method)=>{if(method==='Page.handleJavaScriptDialog') accepted.push(tabId);},
      onEvent:event('native'),onDetach:event('detach')},
    runtime:{onInstalled:event('installed'),onStartup:event('startup'),onMessage:event('message')}
  };
  await import(`../background.js?manual-tracking=${tag}`);
  await settle();
  return {data,tabs,attached,accepted,removed,clicked,handlers,
    send:message=>new Promise(resolve=>handlers.message(message,{},resolve)),
    alert:(message,tabId=3)=>handlers.native({tabId},'Page.javascriptDialogOpening',{type:'alert',url:playerUrl,message})};
}

const settle = () => new Promise(resolve=>setImmediate(resolve));

test('open manual classroom is adopted, then only its confirmed quota alert releases the next course',async()=>{
  const h=await fixture('open');
  assert.equal(h.data.state.activeCourse.source,'manual');
  assert.equal(h.data.state.activeCourse.name,courses[0].name);
  assert.ok(h.attached.includes(3),'blank player title can be resolved through the known opener');
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.clicked,[],'normal manual classroom blocks another launch');
  h.alert('로그인 세션을 확인해 주세요.');
  await settle();
  assert.deepEqual(h.removed,[]);
  h.alert(QUOTA_NOTICE);
  await settle();
  assert.deepEqual(h.accepted,[3]);
  assert.deepEqual(h.removed,[3]);
  assert.ok(h.tabs.some(t=>t.id===2),'course home remains open');
  assert.deepEqual(h.data.state.dailyExclusions,[{name:courses[0].name,date:koreaDate(),reason:'confirmed_daily_limit'}]);
  await h.send({type:'RUN_ONCE'});
  assert.deepEqual(h.clicked,[courses[1].name]);
});

test('newly opened classroom is adopted from its tab event and a changed title prevents automatic closing',async()=>{
  const h=await fixture('created',{initiallyOpen:false});
  const opened={...player,title:'직접 연 강좌'};
  h.tabs.push(opened);
  h.handlers.created(opened);
  await settle();
  assert.equal(h.data.state.activeCourse.source,'manual');
  opened.title='다른 강좌';
  h.alert(QUOTA_NOTICE);
  await settle();
  assert.deepEqual(h.accepted,[]);
  assert.deepEqual(h.removed,[]);
  assert.match(h.data.state.lastNoticeError.detail,/일치하지 않아/);
});

test('manual classroom is recognized after refreshing an initially uncached course list',async()=>{
  const h=await fixture('fresh-list',{savedCourses:[]});
  assert.equal(h.data.state.activeCourse,null);
  await h.send({type:'RUN_ONCE'});
  assert.equal(h.data.state.activeCourse.name,courses[0].name);
  assert.ok(h.attached.includes(3));
  assert.deepEqual(h.clicked,[]);
});

test('duplicate names and test mode prevent adoption or automatic alert handling',async()=>{
  const duplicate={...courses[0],name:'직접 연 강좌 (2026 - 2)'};
  const ambiguous=await fixture('ambiguous',{savedCourses:[...courses,duplicate]});
  assert.equal(ambiguous.data.state.activeCourse,null);
  assert.deepEqual(ambiguous.attached,[2],'only the course home is watched for survey notices');
  const preview=await fixture('test-mode',{dryRun:true});
  assert.equal(preview.data.state.activeCourse,null);
  assert.deepEqual(preview.attached,[]);
});
