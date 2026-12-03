import test from 'node:test';
import assert from 'node:assert/strict';
import { QUOTA_NOTICE, koreaDate } from '../coursePolicy.js';

test('partial launch -> confirmed quota -> close only that tab -> next partial; keep active lock', async () => {
  const listeners = {};
  const event = name => ({addListener(fn) { listeners[name] = fn; }});
  const data = { settings:{enabled:true,dryRun:false,intervalMinutes:0.5,resumeIncomplete:true},state:{} };
  const list = {id:11,status:'complete',url:'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy'};
  const first = {id:12,url:'https://edu.gg.go.kr/front/learning/'};
  const tabs = [list,first];
  const clicks = [];
  const closed = [];
  const accepted = [];
  const playerTitle = '박문각 공인중개사 2차 - 문제풀이 - 부동산중개사법 및 중개실무';
  const limitedCourse = `2026 ${playerTitle} (2026 - 13)`;
  const courses = [
    {name:'새 강좌 (2026 - 1)',progress:0,hasStudyButton:true},
    {name:limitedCourse,progress:30,hasStudyButton:true},
    {name:'중간 B (2026 - 1)',progress:31,hasStudyButton:true}
  ];
  globalThis.chrome = {
    storage:{local:{
      get:async keys => Object.fromEntries(keys.map(k => [k,structuredClone(data[k])])),
      set:async obj => { for (const [k,v] of Object.entries(obj)) data[k]=structuredClone(v); }
    }},
    contentSettings:{popups:{set:async()=>{},clear:async()=>{},get:async()=>({setting:'allow'})}},
    alarms:{get:async()=>({periodInMinutes:0.5}),clear:async()=>{},create:async()=>{},onAlarm:event('alarm')},
    tabs:{
      query:async()=>structuredClone(tabs),
      get:async id => { const tab=tabs.find(t=>t.id===id); if(!tab)throw new Error('closed'); return structuredClone(tab); },
      reload:async id=>assert.equal(id,11),
      remove:async id=>{
        closed.push(id);
        tabs.splice(tabs.findIndex(t=>t.id===id),1);
        listeners.detach({tabId:id},'target_closed');
        listeners.removed(id);
      },
      onCreated:event('created'),onUpdated:event('updated'),onRemoved:event('removed')
    },
    scripting:{executeScript:async ({target,args})=>{
      assert.equal(target.tabId,11);
      if(args[0]==='click'){
        const course=courses.find(c=>c.name===args[1]);
        assert.equal(args[2],course.progress,'click revalidates partial progress');
        clicks.push(course.name);
        const title = course.name === limitedCourse ? playerTitle : course.name.replace(/ \(.*\)$/,'');
        const tab={id:100+clicks.length,title,url:'https://study.hunet.co.kr/Study/WMain.aspx'};
        tabs.push(tab);
        listeners.created(tab);
        return [{result:{ok:true,clicked:true}}];
      }
      return [{result:{ok:true,matchedRows:courses.length,courses:structuredClone(courses)}}];
    }},
    debugger:{
      attach:async()=>{},detach:async()=>{},
      sendCommand:async ({tabId},method,params)=>{
        if(method==='Page.enable' && tabId===101){
          listeners.native({tabId},'Page.javascriptDialogOpening',{
            type:'alert',url:'https://study.hunet.co.kr/Study/WMain.aspx',message:QUOTA_NOTICE
          });
        }
        if(method==='Page.handleJavaScriptDialog'){
          assert.equal(params.accept,true);
          accepted.push(tabId);
        }
      },
      onEvent:event('native'),onDetach:event('detach')
    },
    runtime:{onInstalled:event('installed'),onStartup:event('startup'),onMessage:event('message')}
  };
  await import('../background.js');
  const send=message=>new Promise(resolve=>listeners.message(message,{},resolve));
  assert.equal((await send({type:'RUN_ONCE'})).ok,true);
  assert.deepEqual(clicks,[limitedCourse]);
  assert.deepEqual(accepted,[101]);
  assert.deepEqual(closed,[101]);
  assert.equal(data.state.stage,'DAILY_LIMIT_SKIPPED','click observer cannot overwrite quota result');
  assert.equal(data.state.activeCourse,null);
  assert.equal(data.state.paused,false);
  assert.deepEqual(data.state.dailyExclusions,[{name:limitedCourse,date:koreaDate(),reason:'confirmed_daily_limit'}]);
  assert.ok(tabs.some(t=>t.id===12),'first popup remains');

  assert.equal((await send({type:'RUN_ONCE'})).ok,true);
  assert.deepEqual(clicks,[limitedCourse,'중간 B (2026 - 1)']);
  assert.equal(data.state.activeCourse.startProgress,31);
  assert.equal(data.state.stage,'WAIT_CLASSROOM');
  await send({type:'RUN_ONCE'});
  assert.equal(data.state.stage,'CLASSROOM_OPEN');
  assert.equal(clicks.length,2);
  assert.deepEqual(closed,[101],'normal classroom remains');
  tabs.find(t=>t.id===102).title='無関係な別講座';
  listeners.native({tabId:102},'Page.javascriptDialogOpening',{
    type:'alert',url:'https://study.hunet.co.kr/Study/WMain.aspx',message:QUOTA_NOTICE
  });
  for(let n=0;n<20 && !data.state.lastNoticeError;n++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(data.state.lastNoticeError,'a mismatched title reports a warning without closing the wrong course');
  assert.equal(data.state.paused,false);
  assert.deepEqual(accepted,[101]);
  assert.deepEqual(closed,[101]);

  tabs.find(t=>t.id===102).title='중간 B';
  data.state.lastCourses.push({name:'2026 중간 B (2026 - 2)',progress:33,hasStudyButton:true});
  data.state.lastNoticeError = null;
  listeners.native({tabId:102},'Page.javascriptDialogOpening',{
    type:'alert',url:'https://study.hunet.co.kr/Study/WMain.aspx',message:QUOTA_NOTICE
  });
  for(let n=0;n<20 && !data.state.lastNoticeError;n++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(data.state.lastNoticeError,'the same caption mapping to two rows is ambiguous');
  assert.deepEqual(accepted,[101]);
  assert.deepEqual(closed,[101]);
});
