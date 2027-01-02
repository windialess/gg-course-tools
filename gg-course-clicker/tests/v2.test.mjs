import {test} from 'node:test';
import assert from 'node:assert/strict';
import {coordinator} from '../coordinator.js';
import {isListUrl} from '../matcher.js';
import {reconcileHolds,released} from '../holds.js';
import {createQuotaWatcher} from '../quotaWatch.js';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
test('stable extension IDs allow only the companion',()=>{
 const [a,b]=['gg-course-clicker','gg-lesson-timer'].map(d=>JSON.parse(readFileSync(new URL('../../'+d+'/manifest.json', import.meta.url))));
 const id=m=>createHash('sha256').update(Buffer.from(m.key,'base64')).digest('hex').slice(0,32).replace(/./g,x=>String.fromCharCode(97+parseInt(x,16)));
 assert.deepEqual(a.externally_connectable,{ids:[id(b)]});
 assert.deepEqual(b.externally_connectable,{ids:[id(a)]});
});
test('restore only a previously recognized missing list; no new tabs on stop, redirect or double wake',async()=>{
 const data={settings:{enabled:true}},tabs=[{id:9,url:'about:blank'}],opened=[];
 const c=coordinator({runtime:{},storage:{local:{get:async()=>data,set:async o=>Object.assign(data,o)}},
 tabs:{query:async()=>tabs,create:async o=>{opened.push(o);return {id:8}}}});
 assert.equal(await c.restore(isListUrl),false);
 await c.remember({id:3});data.automationOff=true;
 assert.equal(await c.restore(isListUrl),false);
 data.automationOff=false;tabs.push({id:3,url:'https://edu.gg.go.kr/login.do'});
 assert.equal(await c.restore(isListUrl),false);tabs.pop();
 await Promise.all([c.restore(isListUrl),c.restore(isListUrl)]);
 assert.equal(opened.length,1);assert.equal(opened[0].active,false);assert.ok(isListUrl(opened[0].url));
 assert.equal(await c.restore(isListUrl),false);
});
test('returning row is eligible; skip does not mark completion',()=>{
 const s={deferredCourses:[{name:'A',reason:'missing_from_current_list'}],requiredTasks:[],retryQueue:[]};
 reconcileHolds(s,[{name:'A',progress:40}]);assert.deepEqual(s.deferredCourses,[]);
 assert.ok(released('skipped'));assert.ok(!released('login'));
});
test('only informational duplicate logout alert on the bound GG survey can be acknowledged',async()=>{
 let event,handled=0;
 globalThis.chrome={debugger:{attach:async()=>{},sendCommand:async()=>{},onEvent:{addListener:f=>event=f},onDetach:{addListener(){}}}};
 const w=createQuotaWatcher({onSession:async({accept})=>{await accept();handled++},onError:e=>{throw e}});
 const url='https://edu.gg.go.kr/front/survey/SurveyAction.do?method=applyFrame';
 const a={url,type:'alert',message:'현재 아이디로 중복로그인이 존재하여 이전사용자가 강제 로그아웃되었습니다'};
 await w.configure(true);await w.watch({id:2,url},{kind:'survey_form'});
 for(const change of [{type:'confirm'},{url:'https://example.org'},{message:'설문 제출'},{message:'로그인 필요'},{}]){
   event({tabId:2},'Page.javascriptDialogOpening',{...a,...change});
   await new Promise(r=>setImmediate(r));
   assert.equal(handled,Object.keys(change).length?0:1);
 }
});
test('only the active paired Hunet player declines the exact next lesson confirm',async()=>{
 let event,owned=false;
 const calls=[],gate={settings:{enabled:true}};
 const api=globalThis.chrome={runtime:{getManifest:()=>({externally_connectable:{ids:['timer']}}),
 sendMessage:async(id,m)=>({ok:owned&&id==='timer'&&m.tabId===4&&m.type==='PLAYER_DIALOG'})},
 storage:{local:{get:async()=>gate}},debugger:{attach:async()=>{},onDetach:{addListener(){}},
 onEvent:{addListener:f=>event=f},sendCommand:async(t,k,p)=>{if(k==='Page.handleJavaScriptDialog')calls.push(p)}}};
 const w=createQuotaWatcher({allowNext:coordinator(api).allowNext,onError:e=>{throw e}});
 const url='https://study.hunet.co.kr/Study/WMain.aspx?courseCd=X&chapterNo=05';
 await w.configure(true);await w.watch({id:4,url},{kind:'timer_only'});
 async function send(change={}) {
   event({tabId:4},'Page.javascriptDialogOpening',{url,type:'confirm',message:'다음 차시를 학습하시겠습니까?',...change});
   await new Promise(r=>setImmediate(r));
 }
 await send();owned=true;
 await send({message:'시험을 제출하시겠습니까?'});await send({url:'https://example.org'});await send({type:'prompt'});
 gate.automationOff=true;await send();gate.automationOff=false;await send();
 assert.deepEqual(calls,[{accept:false}]);
});
test('dialog wake contains only the tab id and tolerates an older companion',async()=>{
 const messages=[];
 const c=coordinator({runtime:{getManifest:()=>({externally_connectable:{ids:['timer']}}),
   sendMessage:async(id,msg)=>{messages.push([id,msg]);throw Error('no listener');}},storage:{local:{}}});
 await c.afterNext(null);await c.afterNext(45);
 assert.deepEqual(messages,[['timer',{type:'PLAYER_DIALOG_CLOSED',tabId:45}]]);
});
test('repeated running reports stay busy even after many hours and do not clear a pending player',async()=>{
 const {mustWait,observeHandoff}=await import('../handoff.js');
 const s={activeCourse:{name:'mock',clickedAt:1,homeId:5}};
 const snapshot={flows:new Map([[5,{flow:'running',chapter:3,run:'x',matches:true}]]),classrooms:[{id:7}]};
 for(let n=0;n<300;n++)observeHandoff(s,snapshot,[{name:'mock',progress:50}],n*60000);
 assert.equal(s.handoff.checks,300);assert.equal(s.handoff.classrooms,1);
 assert.equal(mustWait(s.handoff.flow),true);assert.equal(s.activeCourse.clickedAt,1);
});
