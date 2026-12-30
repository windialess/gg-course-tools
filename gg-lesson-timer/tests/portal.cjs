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

function fixture({url=base,unknown=false,partial=false,ambiguous=false,loading=false}={}) {
  const clicked=[];
  const doc={URL:url,title:'학습창 | 경기도인재개발원',body:{},querySelector:()=>null};
  const visible={getClientRects:()=>[{}]};
  const makeButton = (n,parentElement)=>({
    ...visible,parentElement,tagName:'A',textContent:'학습하기',click:()=>clicked.push(n),
    getAttribute:key=>key==='onclick' ? (unknown ? 'other()' : "fnStudyStart2('/Study/Main.aspx', '0"+n+"')") : null
  });
  const globalButton=makeButton(0,doc.body);
  const rows=Array.from({length:partial?1:4},(_,i)=>{
    const row={...visible,parentElement:doc.body,contains:()=>false,querySelector:()=>null,
      textContent:'0'+(i+1)+'차시 예시 학습기준시간 : 2분53초 누적학습시간 : 2초 완료일자 : 학습하기'};
    row.buttons=[makeButton(i+1,row)];
    if(ambiguous) row.buttons.push(makeButton(i+1,row));
    row.querySelectorAll=sel=>sel.startsWith('a,')?row.buttons:[];
    return row;
  });
  doc.body.textContent=loading?'로딩 중':'나의 학습현황 현재 진도율 0% (4차시 중 0차시 완료) 1일 최대 4차시 학습가능 학습하기';
  doc.querySelectorAll=sel=>sel.includes('.cyberList,')?[globalButton,...rows.flatMap(r=>r.buttons)]:[];
  const elements={};
  function element(key){
    return elements[key]??={options:[],addEventListener:noop,
      replaceChildren(...options){this.options=options;this.value=String(options[0]?.value||'');}};
  }
  doc.createElement=tag=>tag==='div'?{attachShadow:()=>({querySelector:element})}:{};
  doc.documentElement={append:panel=>{doc.panel=panel;}};
  const tab={id:5,url};
  const session={lessonTimer:{phase:'stopped',fingerprint:'prior',stopReason:'daily-limit',message:'이전 강좌 한도'}};
  const local={};
  const store=obj=>({
    get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,obj[k]])),
    set:async values=>Object.assign(obj,values),remove:async k=>{delete obj[k];}
  });
  let worker,page,poll;
  const background=vm.createContext({URL,Date,Intl,console,setTimeout,clearTimeout,chrome:{
    storage:{session:store(session),local:store(local)},
    action:{setBadgeText:noop},alarms:{create:noop,clear:noop,onAlarm:listen},
    tabs:{query:async()=>[tab],get:async()=>tab,onCreated:listen,onRemoved:listen,
      sendMessage:(_,msg)=>new Promise(resolve=>page(msg,{},resolve))},
    runtime:{getManifest:()=>manifest,onMessage:{addListener:fn=>worker=fn},onStartup:listen}
  }});
  background.importScripts=(...files)=>scripts(background,files);
  scripts(background,['background.js']);
  const send=(msg,sender={url,tab,frameId:0})=>new Promise(resolve=>worker(msg,sender,resolve));
  const ctx=vm.createContext({URL,Date,Intl,console,document:doc,setTimeout,clearTimeout,
    setInterval:fn=>poll=fn,crypto:{randomUUID:()=>'nonce'},chrome:{storage:{onChanged:listen},
      runtime:{sendMessage:send,onMessage:{addListener:fn=>page=fn}}}});
  scripts(ctx,content.js);
  return {doc,clicked,elements,background,session,send,poll,local};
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
