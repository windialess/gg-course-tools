const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const read = file => readFileSync(join(__dirname, '..', file),'utf8');
const manifest = JSON.parse(read('manifest.json'));
const content = manifest.content_scripts.find(s=>s.js.includes('home.js'));
const base = 'https://edu.gg.go.kr/study/main.do?method=popStartNew&cmd=S&atlcNo=1234567';
const scripts = (ctx,files) => files.forEach(f=>vm.runInContext(read(f),ctx,{filename:f}));
const noop = ()=>{};
const listen = {addListener:noop};

function fixture({url=base,count=4,unknown=false,action,href,existing=false,partial=false,ambiguous=false,loading=false}={}) {
  const clicked=[];
  const doc={URL:url,title:'학습창 | 경기도인재개발원',body:{},querySelector:()=>null};
  const visible={getClientRects:()=>[{}]};
  const makeButton = (n,parentElement)=>({
    ...visible,parentElement,tagName:'A',textContent:'학습하기',click:()=>clicked.push(n),
    getAttribute:key=>key==='href' ? href??null : key==='onclick' ? action??(unknown ? 'other()' : "fnStudyStart2('/Study/Main.aspx', '0"+n+"')") : null
  });
  const globalButton=makeButton(0,doc.body);
  const rows=Array.from({length:partial?1:count},(_,i)=>{
    const row={...visible,parentElement:doc.body,contains:()=>false,querySelector:()=>null,
      textContent:'0'+(i+1)+'차시 예시 학습기준시간 : 2분53초 누적학습시간 : 2초 완료일자 : 학습하기'};
    row.buttons=[makeButton(i+1,row)];
    if(ambiguous) row.buttons.push(makeButton(i+1,row));
    row.querySelectorAll=sel=>sel.startsWith('a,')?row.buttons:[];
    return row;
  });
  doc.body.textContent=loading?'로딩 중':'나의 학습현황 현재 진도율 0% ('+count+'차시 중 0차시 완료) 1일 최대 4차시 학습가능 학습하기';
  doc.querySelectorAll=sel=>sel.includes('.cyberList,')?[globalButton,...rows.flatMap(r=>r.buttons)]:[];
  const elements={};
  function element(key){
    return elements[key]??={options:[],addEventListener(type,fn){this[type]=fn;},
      replaceChildren(...options){this.options=options;this.value=String(options[0]?.value||'');}};
  }
  doc.createElement=tag=>tag==='div'?{dataset:{},attachShadow:()=>({querySelector:element})}:{};
  doc.documentElement={append:panel=>{doc.panel=panel;}};
  const tab={id:5,url};
  const session={lessonTimer:{phase:'stopped',fingerprint:'prior',stopReason:'daily-limit',message:'이전 강좌 한도'}};
  const local={lessonMode:'timer'};
  const store=obj=>({
    get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,obj[k]])),
    set:async values=>Object.assign(obj,values),remove:async k=>{delete obj[k];}
  });
  const tabs=[tab];
  if (existing) tabs.push({id:20,openerTabId:5,url:'about:blank'});
  const events={};
  let worker,page,poll,player;
  function openChild(url,openerTabId=5) {
    const child={url,id:tabs.length+5,openerTabId,status:'complete'};
    tabs.push(child);
    return events.created(child);
  }
  function closeChild() {return events.removed(tabs.pop().id);}
  const mountPlayer=(url,video)=>{
    const context=vm.createContext({URL,location:{href:url},crypto:{randomUUID:()=> 'media-doc'},
      document:{addEventListener:noop,querySelector:()=>null,querySelectorAll:sel=>sel==='video'?[video]:[]},
      chrome:{runtime:{onMessage:{addListener:fn=>player=fn},sendMessage:async()=>{}}}});
    scripts(context,['navigation-detector.js','playback-observer.js','portal-player.js']);
  };
  const background=vm.createContext({URL,Date,Intl,console,setTimeout,clearTimeout,chrome:{
    storage:{session:store(session),local:store(local)},
    action:{setBadgeText:noop},alarms:{create:noop,clear:noop,onAlarm:listen},
    tabs:{query:async()=>tabs,get:async id=>tabs.find(t=>t.id===id),
      onCreated:{addListener:fn=>events.created=fn},onRemoved:{addListener:fn=>events.removed=fn},
      sendMessage:(id,msg)=>new Promise(resolve=>(id===5?page:player)(msg,{},resolve))},
    runtime:{getManifest:()=>manifest,onMessage:{addListener:fn=>worker=fn},onStartup:listen}
  }});
  background.importScripts=(...files)=>scripts(background,files);
  scripts(background,['background.js']);
  const send=(msg,sender={url,tab,frameId:0})=>new Promise(resolve=>worker(msg,sender,resolve));
  const ctx=vm.createContext({URL,Date,Intl,console,document:doc,setTimeout,clearTimeout,
    setInterval:fn=>poll=fn,crypto:{randomUUID:()=>'nonce'},chrome:{storage:{onChanged:listen},
      runtime:{sendMessage:send,onMessage:{addListener:fn=>page=fn}}}});
  scripts(ctx,content.js);
  return {doc,clicked,elements,background,session,send,poll,local,rows,tabs,openChild,closeChild,mountPlayer};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('manifest mounts isolated panel on exact portal entries only',async()=>{
  assert.ok(content.matches.includes('https://edu.gg.go.kr/study/main.do*'));
  assert.ok(!manifest.content_scripts.some(s=>s.world==='MAIN' && s.matches.some(m=>m.includes('edu.gg.go.kr'))));
  for(const url of [base+'&cmd=S',base.replace('cmd=S','cmd=X'),base.replace('1234567','a'),base.replace('main.do','main.do2'),base.replace('https','http'),base.replace('edu.gg.go.kr','edu.gg.go.kr.example')])
    assert.equal(fixture({url}).doc.panel,undefined);
  const f=fixture({loading:true});
  await settle();
  assert.equal(f.doc.panel.id,'lesson-timer-panel');
  assert.match(f.elements['#status'].textContent,/과정 정보를 기다리고/);
  assert.deepEqual(f.clicked,[]);
  f.doc.body.textContent='나의 학습현황 (4차시 중 0차시 완료)';
  await f.poll();
  assert.deepEqual(f.clicked,[1]);
});

test('four portal lessons: click the first row once and attach only its own player',async()=>{
  const f=fixture();
  await settle();
  await f.poll();
  assert.deepEqual(f.clicked,[1]);
  assert.equal(f.session.lessonTimer.queue.length,4);
  assert.equal(f.session.lessonTimer.queue[0].seconds,173);
  assert.equal(f.session.lessonTimer.phase,'opening');
  const url='https://study.hunet.co.kr/Study/Main.aspx?courseCd=example&chapterNo=01';
  const ready=openerTabId=>f.send({type:'PLAYER_READY',signal:'media'},{tab:{id:6,openerTabId,url},url,frameId:0});
  await ready(7);
  assert.equal(f.session.lessonTimer.phase,'opening');
  await ready(5);
  assert.equal(f.session.lessonTimer.phase,'waiting');
  await f.send({type:'STOP',fingerprint:'prior'});
  assert.equal(f.session.lessonTimer.phase,'waiting');
  const fp=f.session.lessonTimer.fingerprint;
  await f.send({type:'STOP',fingerprint:fp});
  assert.equal(f.session.lessonTimer.phase,'stopped');
  const next=fixture({url:base.replace('1234567','1234568')});
  await settle();
  assert.notEqual(next.session.lessonTimer.fingerprint,fp);
});

test('unrecognized controls, ambiguous rows and incomplete lists remain visible with no clicks',async()=>{
  for (const opts of [{unknown:true},{ambiguous:true},{partial:true}]) {
    const f=fixture(opts);
    await settle();
    assert.deepEqual(f.clicked,[]);
    const status=await f.send({type:'POPUP_STATUS'},{});
    assert.doesNotMatch(status.detail,/이전 강좌 한도/);
    assert.match(status.detail,/인재개발원/);
    assert.match(status.detail,/직접 눌러|버튼 또는|전체 목록/);
    const report=await f.background.diagnosticReport(await f.background.homeContext({}));
    assert.equal(report.state,null);
    assert.equal(report.dailyBlocked,false);
    assert.equal(report.tabs.home.path,'/study/main.do');
    if(opts.unknown) assert.equal(report.probes.home.unknownLaunchCount,4);
    assert.doesNotMatch(JSON.stringify(report),/1234567|atlcNo|예시|이전 강좌/);
  }
});

test('a reused home tab never attributes a different enrollment’s limit to this run',async()=>{
  const f=fixture();
  await settle();
  const msg={type:'DAILY_LIMIT_NOTICE',source:'visible-dialog'};
  const url=base.replace('1234567','1234568');
  await f.send(msg,{url,tab:{id:5,url},frameId:0});
  assert.equal(f.session.lessonTimer.phase,'opening');
  await f.send(msg);
  assert.equal(f.session.lessonTimer.stopReason,'daily-limit');
  await f.poll();
  assert.match(f.elements['#status'].textContent,/학습 제한/);
  const other=await f.send({type:'STATUS',fingerprint:JSON.stringify(['gg','1234568'])});
  assert.equal(other.dailyBlocked,false);
  assert.equal(other.state,null);
  assert.deepEqual(f.clicked,[1]);
});

const native={action:"fnOpenStudy('private-arguments')"};
const video={readyState:3,getBoundingClientRect:()=>({width:640,height:360})};
const playerUrl='https://edu.gg.go.kr/study/player.do?atlcNo=1234567&lessonNo=1';
async function connect(f,url=playerUrl,media=video) {
  await f.openChild(url);
  f.mountPlayer(url,media);
  await f.send({type:'PORTAL_PLAYER_LOADED'},{tab:f.tabs.at(-1),frameId:0,url});
}

test('native portal launch is delivered only once, then a new visible player starts the timer',async()=>{
  const f=fixture(native);
  await settle();
  await f.poll();
  assert.deepEqual(f.clicked,[1]);
  assert.equal(f.session.lessonTimer.phase,'opening');
  await connect(f);
  assert.equal(f.session.lessonTimer.phase,'waiting');
  assert.equal(f.session.lessonTimer.playerSignal,'portal-video');
  assert.equal(f.session.lessonTimer.dueAt-f.session.lessonTimer.startedAt,183000);
  const report=await f.background.diagnosticReport(await f.background.homeContext({}));
  assert.equal(report.probes.home.nativeButtonCount,4);
  assert.equal(report.portalLaunch.childCount,1);
  assert.doesNotMatch(JSON.stringify(report),/1234567|atlcNo|private-arguments|fnOpenStudy/);
  await f.closeChild();
  assert.ok(f.session.lessonTimer.creditUntil);
  f.session.lessonTimer.creditUntil=Date.now()-1;
  await f.background.checkAlarm();
  assert.equal(f.session.lessonTimer.stopReason,'check-completion');
  assert.deepEqual(f.clicked,[1]);
});

test('only portal confirmation after closing the verified player advances to the next row',async()=>{
  const f=fixture(native);
  await settle();
  await connect(f);
  f.session.lessonTimer.dueAt=Date.now()-100;
  await f.background.checkAlarm();
  assert.equal(f.session.lessonTimer.awaitingClose,true);
  assert.deepEqual(f.clicked,[1]);
  f.rows[0].buttons[0].textContent='복습하기';
  await f.closeChild();
  assert.deepEqual(f.clicked,[1,2]);
  assert.equal(f.session.lessonTimer.phase,'opening');
});

test('native actions reject an existing window, external link, exam or ambiguous controls',async()=>{
  for(const opts of [{...native,existing:true},{...native,href:'https://outside.invalid/entry'},
      {action:'openExam()'},{...native,ambiguous:true}]) {
    const f=fixture(opts);
    await settle();
    assert.deepEqual(f.clicked,[]);
  }
});

test('a user can start a local unrecognized portal action manually, never automatically',async()=>{
  const f=fixture({unknown:true});
  await settle();
  assert.deepEqual(f.clicked,[]);
  assert.equal(f.elements['#start'].disabled,false);
  await f.elements['#start'].click({isTrusted:false});
  assert.deepEqual(f.clicked,[]);
  await f.elements['#start'].click({isTrusted:true});
  assert.deepEqual(f.clicked,[1]);
  assert.equal(f.session.lessonTimer.queue.length,1);
});

test('missing media, mismatched enrollment, unrelated sites and wrong chapter cannot start countdown',async()=>{
  for(const [url,media] of [[playerUrl,{...video,readyState:0}],
      [playerUrl.replace('1234567','3456'),video],[playerUrl.replace('lessonNo=1','lessonNo=3'),video],
      [playerUrl.replace('edu.gg.go.kr','example.org'),video]]) {
    const f=fixture(native);
    await settle();
    await connect(f,url,media);
    assert.equal(f.session.lessonTimer.phase,'opening');
    assert.equal(f.session.lessonTimer.startedAt,undefined);
    assert.deepEqual(f.clicked,[1]);
  }
});

test('multiple new children cannot be bound to a native launch',async()=>{
  const f=fixture(native);
  await settle();
  await f.openChild('about:blank');
  await connect(f);
  assert.equal(f.session.lessonTimer.phase,'opening');
  assert.deepEqual(f.clicked,[1]);
});

test('native launch respects visible login prompts and a confirmed daily limit',async()=>{
  for (const warning of ['중복 로그인','금일 학습할 수 있는 제한을 넘었으므로 진도체크가 되지 않습니다.']) {
    const f=fixture({...native,loading:true});
    await settle();
    const query=f.doc.querySelectorAll;
    f.doc.querySelectorAll=sel=>sel.includes('alertdialog')?[{textContent:warning,getClientRects:()=>[{}]}]:query(sel);
    f.doc.body.textContent='나의 학습현황 4차시 중 0차시 완료';
    await f.poll();
    assert.deepEqual(f.clicked,[]);
  }
});

test('nine repeated JS links auto-open once, a delayed credit rebuilds the next lesson',async()=>{
  const f=fixture({count:9,action:'',href:"javascript:opaque('private')"});
  await settle();
  assert.deepEqual(f.clicked,[1]);
  assert.equal(f.session.lessonTimer.queue.length,9);
  await connect(f);
  const report=await f.background.diagnosticReport(await f.background.homeContext({}));
  assert.equal(report.probes.home.structuralCount,9);
  assert.equal(report.probes.home.manualOnlyCount,0);
  assert.doesNotMatch(JSON.stringify(report),/opaque|private/);
  await f.closeChild();
  assert.ok(f.session.lessonTimer.creditUntil);
  f.rows[0].textContent=f.rows[0].textContent.replace('완료일자 :','완료일자 : 2026-12-30');
  f.rows[1].textContent=f.rows[1].textContent.replace('2분53초','6분');
  f.session.lessonTimer.nextCreditCheck=0;
  await f.poll();
  assert.deepEqual(f.clicked,[1,2]);
  assert.equal(f.session.lessonTimer.queue[1].seconds,360);
});

test('one successful manual template progresses only after verified video and credit',async()=>{
  const f=fixture({unknown:true});
  await settle();
  await f.elements['#start'].click({isTrusted:true});
  await connect(f);
  f.rows[0].buttons[0].textContent='복습하기';
  await f.closeChild();
  assert.deepEqual(f.clicked,[1,2]);
});

test('survey or exam gates park without clicking, optional invitation can be dismissed once',async()=>{
  for (const [text,expected] of [['설문 참여 필수','survey'],['시험 응시 후 학습 가능합니다. 평가 필수','exam'],['선택 사항 설문 참여 안내','ready']]) {
    const f=fixture({...native,loading:true});
    await settle();
    let dismissed=0;
    const later={getClientRects:()=>[{}],getAttribute:()=>null,textContent:'나중에',click:()=>dismissed++};
    const popup={textContent:text,getClientRects:()=>[{}],querySelectorAll:()=>[later]};
    const query=f.doc.querySelectorAll;
    f.doc.querySelectorAll=s=>s.includes('alertdialog')?(dismissed?[]:[popup]):query(s);
    f.doc.body.textContent='나의 학습현황 4차시 중 0차시 완료';
    await f.poll();
    await f.poll();
    if (expected==='ready') {
      assert.equal(dismissed,1);
      assert.deepEqual(f.clicked,[1]);
    } else {
      assert.deepEqual(f.clicked,[]);
      assert.equal(dismissed,0);
      assert.equal(f.doc.panel.dataset.ggFlow,expected);
    }
  }
});

test('initial player scan retries without another click when video arrives late',async()=>{
  const timers=[],signals=[];
  const media={...video,readyState:0};
  const context=vm.createContext({URL,location:{href:playerUrl},crypto:{randomUUID:()=> 'video-token'},
    setTimeout:(fn,ms)=>timers.push({fn,ms}),
    document:{addEventListener:noop,querySelector:()=>null,querySelectorAll:s=>s==='video'?[media]:[]},
    chrome:{runtime:{onMessage:listen,sendMessage:async msg=>signals.push(msg.type)}}});
  scripts(context,['navigation-detector.js','playback-observer.js','portal-player.js']);
  assert.equal(timers[0].ms,1000);
  timers.shift().fn();
  media.readyState=2;
  timers.shift().fn();
  assert.deepEqual(signals,['PORTAL_PLAYER_LOADED','PORTAL_PLAYER_LOADED']);
  assert.equal(timers.length,0);
});

test('credited portal row advances only after the deadline and window close',async()=>{
  const f=fixture(native);
  await settle();
  const media={...video,ended:false};
  await connect(f,playerUrl,media);
  f.rows[0].buttons[0].textContent='복습하기';
  const removed=[];
  f.background.chrome.tabs.remove=async id=>removed.push(id);
  f.session.lessonTimer.dueAt=Date.now()+30000;
  await f.background.checkAlarm();
  assert.deepEqual(removed,[]);
  f.session.lessonTimer.dueAt=Date.now()-1;
  await f.background.checkAlarm();
  assert.deepEqual(removed,[6]);
  await f.closeChild();
  assert.deepEqual(f.clicked,[1,2]);
});

test('an optional separate survey does not prevent attachment of the new video',async()=>{
  const f=fixture(native);
  await settle();
  await f.openChild('https://edu.gg.go.kr/front/survey/surveyAction.do?method=applyFrame');
  await connect(f);
  assert.equal(f.session.lessonTimer.phase,'waiting');
  assert.equal(f.session.lessonTimer.playerTab,7);
});

test('five portal lessons with post-close credit: end, close, verify, then open once',async()=>{
  const f=fixture({count:5,action:'',href:"javascript:opaque('private')"});
  await settle();
  const media={...video,ended:true,paused:true,currentTime:457,duration:457};
  await connect(f,playerUrl,media);
  const closed=[];
  f.background.chrome.tabs.remove=async id=>closed.push(id);
  await f.background.checkAlarm();
  assert.deepEqual(closed,[],'before deadline');
  f.session.lessonTimer.dueAt=Date.now()-1;
  await f.background.checkAlarm();
  assert.deepEqual(closed,[6]);
  const report=await f.background.diagnosticReport();
  assert.equal(report.portalLaunch.endCheck.siteComplete,false);
  assert.equal(report.probes.player.playback.ended,true);
  assert.equal(report.probes.player.playback.currentSeconds,457);
  assert.equal(report.probes.player.playback.durationSeconds,457);
  assert.doesNotMatch(JSON.stringify(report),/media-doc|1234567|private|documentToken|mediaId/);
  await f.closeChild();
  assert.deepEqual(f.clicked,[1]);
  assert.ok(f.session.lessonTimer.creditUntil);
  f.rows[0].textContent=f.rows[0].textContent.replace('완료일자 :','완료일자 : 2026-12-30');
  f.session.lessonTimer.nextCreditCheck=0;
  await f.poll();await f.poll();
  assert.deepEqual(f.clicked,[1,2]);
});

for (const paused of [true,false]) test('portal deadline closes a verified window without crediting it, paused='+paused, async()=>{
  const f=fixture(native);await settle();
  await connect(f,playerUrl,{...video,ended:false,paused,currentTime:0,duration:457});
  const closed=[];
  f.background.chrome.tabs.remove=async id=>closed.push(id);
  f.session.lessonTimer.dueAt=Date.now()-1;
  await f.background.checkAlarm();
  assert.deepEqual(closed,[6]);
  await f.closeChild();
  assert.deepEqual(f.clicked,[1]);
  assert.ok(f.session.lessonTimer.creditUntil);
});

test('a changed document or navigation prevents post-end removal',async()=>{
  for(const kind of ['navigation','document','media','replay']){
    const f=fixture(native);await settle();
    await connect(f,playerUrl,{...video,ended:true});
    const closed=[];
    const api=f.background.chrome.tabs;
    api.remove=async id=>closed.push(id);
    const original=api.sendMessage;let reads=0;
    api.sendMessage=async(id,msg)=>{
      const r=await original(id,msg);
      if(msg.type==='CHECK_PLAYER' && ++reads===2){
        if(kind==='navigation')f.tabs.at(-1).pendingUrl='https://example.org/';
        if(kind==='document')r.documentToken='changed';
        if(kind==='media')r.mediaId=999;
        if(kind==='replay')r.ended=false;
      }
      return r;
    };
    f.session.lessonTimer.dueAt=Date.now()-1;
    await f.background.checkAlarm();
    assert.deepEqual(closed,[],kind);
    assert.deepEqual(f.clicked,[1]);
  }
});

test('portal close failures are bounded and never treated as site credit',async()=>{
  const f=fixture(native);await settle();await connect(f,playerUrl,{...video,ended:true});
  let attempts=0;
  f.background.chrome.tabs.remove=async()=>{attempts++;throw Error('dialog');};
  f.session.lessonTimer.dueAt=Date.now()-1;
  for(let i=0;i<6;i++)await f.background.checkAlarm();
  assert.equal(attempts,3);
  assert.deepEqual(f.clicked,[1]);
  assert.equal(f.session.lessonTimer.portalEnd.reason,'close-failed');
});

test('recovery is bounded across home reloads and rejects stale requests',async()=>{
 const f=fixture({unknown:true});await settle();
 f.tabs[0].status='complete';
 const fingerprint=JSON.stringify(['gg','1234567']);
 const msg={type:'RECOVER_HOME',nonce:'nonce',reason:'unsupported',fingerprint};
 assert.equal((await f.send({...msg,nonce:'old'})).ok,false);
 assert.equal((await f.send({...msg,fingerprint:'different'})).ok,false);
 assert.equal((await f.send(msg)).ok,true);
 assert.equal((await f.send(msg)).ok,false);
 f.session.homeRetries=[1,2].map(n=>({at:Date.now()-60000,number:1,course:fingerprint,nonce:'other'+n}));
 assert.equal((await f.send(msg)).ok,false);
 assert.deepEqual(f.clicked,[]);
});
test('recovery cannot reload over a popup, a stop, or a running timer',async()=>{
 const f=fixture({unknown:true});await settle();f.tabs[0].status='complete';
 const msg={type:'RECOVER_HOME',nonce:'nonce',reason:'retry',fingerprint:JSON.stringify(['gg','1234567'])};
 f.tabs.push({id:8,openerTabId:5,url:'about:blank'});
 assert.equal((await f.send(msg)).ok,false);f.tabs.pop();
 for(const st of [{phase:'stopped',stopReason:'user'},{phase:'waiting'}]){
   f.session.lessonTimer={nonce:'nonce',...st};
   assert.equal((await f.send(msg)).ok,false);
 }
 assert.deepEqual(f.clicked,[]);
});
test('repeated simple local fn handlers work, forms and exams stay untouched',async()=>{
 for(const [action,expected] of [['fnUnit(1)',[1]],['fnExam(1)',[]],['fnSubmit(1)',[]],['fnUnit(1);other()',[]]]){
   const f=fixture({action});await settle();assert.deepEqual(f.clicked,expected);
 }
});

test('skip closes only the native child with the original document and never advances',async()=>{
 const f=fixture(native);await settle();await connect(f);
 const removed=[];f.background.chrome.tabs.remove=async id=>removed.push(id);
 const s=f.session.lessonTimer;
 await f.send({type:'SKIP',fingerprint:s.fingerprint,nonce:'nonce'});
 assert.deepEqual(removed,[6]);await f.closeChild();await f.poll();
 assert.deepEqual(f.clicked,[1]);assert.equal(f.doc.panel.dataset.ggFlow,'skipped');
});
test('a portal player must be reverified after sleep and idle time is not credited',async()=>{
 const f=fixture(native);await settle();await connect(f);
 const s=f.session.lessonTimer,previous=s.dueAt;
 s.lastBeat=Date.now()-120000;await f.background.checkAlarm();
 assert.equal(s.phase,'waiting');assert.ok(s.dueAt>=previous+120000);
});

test('default playback waits past duration, observes real end twice, then requires portal credit',async()=>{
 const f=fixture(native);delete f.local.lessonMode;await settle();
 const m={...video,paused:false,currentTime:2,duration:10,ended:false,played:{length:1}};
 await connect(f,playerUrl,m);
 const s=f.session.lessonTimer;
 assert.equal(s.mode,'playback');assert.equal(s.dueAt,null);
 const removed=[];f.background.chrome.tabs.remove=async id=>removed.push(id);
 s.startedAt-=600000;await f.background.checkAlarm();assert.deepEqual(removed,[]);
 m.ended=true;m.currentTime=10;await f.background.checkAlarm();
 assert.deepEqual(removed,[]);s.observation.since-=8100;
 await f.background.checkAlarm();assert.deepEqual(removed,[6]);await f.closeChild();
 assert.deepEqual(f.clicked,[1]);f.rows[0].buttons[0].textContent='복습하기';
 await f.background.checkAlarm();assert.deepEqual(f.clicked,[1,2]);
});
test('portal with a Hunet child checks opener and chapter then waits for post-close credit',async()=>{
 const f=fixture();delete f.local.lessonMode;await settle();
 const url='https://study.hunet.co.kr/Study/Main.aspx?courseCd=example&chapterNo=01';
 await f.openChild(url);const tab=f.tabs.at(-1);
 const sample={ok:true,documentToken:'player-a',mediaId:1,signal:'media',ended:true,status:'ended',
   segment:'single',currentTime:15,duration:15};
 const api=f.background.chrome.tabs,send=api.sendMessage;
 api.sendMessage=async (id,msg)=>id===6?sample:send(id,msg);
 const removed=[];api.remove=async id=>removed.push(id);
 await f.send({type:'PLAYER_READY',...sample},{tab,frameId:0,url});
 await f.background.checkAlarm();
 const s=f.session.lessonTimer;assert.equal(s.mode,'playback');
 s.observation.since-=8100;await f.background.checkAlarm();
 assert.deepEqual(removed,[6]);await f.closeChild();assert.deepEqual(f.clicked,[1]);
 f.rows[0].buttons[0].textContent='복습하기';await f.background.checkAlarm();
 assert.deepEqual(f.clicked,[1,2]);
});
test('portal playback starts a single unplayed video once and keeps a later pause',async()=>{
 const f=fixture(native);delete f.local.lessonMode;await settle();
 let calls=0;
 const m={...video,paused:true,currentTime:0,duration:20,ended:false,played:{length:0},
   play:async()=>{calls++;m.paused=false;m.played.length=1;}};
 await connect(f,playerUrl,m);await f.background.checkAlarm();await f.background.checkAlarm();
 assert.equal(calls,1);assert.equal(f.session.lessonTimer.autoPlay,'started');
 m.paused=true;await f.background.checkAlarm();assert.equal(calls,1);
 assert.equal(f.session.lessonTimer.observation.status,'paused');
});
