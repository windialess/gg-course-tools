const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
function harness(count=4, legacy=false) {
  let now=1700000000000, ctx;
  class Clock extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
  const session={},local={lessonMode:'timer'},listeners={},alarms=new Map(),closed=[],checks={},fail=new Set();
  const event=name=>({addListener:fn=>listeners[name]=fn});
  const area=obj=>({
    get:async keys=>Object.fromEntries([keys].flat().map(k=>[k,structuredClone(obj[k])])),
    set:async values=>Object.assign(obj,structuredClone(values)),remove:async key=>delete obj[key]
  });
  const home={id:10,url:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx'};
  const tabs={10:home,90:{id:90,openerTabId:10,url:'https://edu.gg.go.kr/front/survey/SurveyAction.do'}};
  const data={fingerprint:'private-fp',title:'private-title',rows:Array.from({length:count},(_,i)=>
    ({number:i+5,chapter:'0'+(5+i),seconds:20,course:'TEST',complete:false}))};
  const chrome={
    webNavigation:{getFrame:async({tabId})=>({url:tabs[tabId].url,documentId:tabs[tabId].doc||'doc-'+tabId,documentLifecycle:'active'})},
    storage:{session:area(session),local:area(local)},
    tabs:{query:async()=>structuredClone(Object.values(tabs)),get:async id=>structuredClone(tabs[id]),
      sendMessage:async(id,m,opts)=>{
        if(id===10 && m.type==='SCAN_LESSONS')return {ok:true,nonce:'nonce',data:structuredClone(data)};
        if(id===10 && m.type==='OPEN_LESSON')return {ok:true};
        if(typeof checks[id]==='function')return checks[id](m,opts);
        if(m.type==='CHECK_PLAYER')return checks[id];
        throw Error('no reply');
      },
      remove:async id=>{
        if(fail.has(id))throw Error('dialog');
        assert.ok(tabs[id]); closed.push(id); delete tabs[id];
      },onCreated:event('created'),onRemoved:event('removed')},
    alarms:{create:async(k,v)=>alarms.set(k,v),clear:async k=>alarms.delete(k),onAlarm:event('alarm')},
    action:{setBadgeText:async()=>{}},notifications:{create:async()=>{}},
    runtime:{getURL:String,getManifest:()=>({version:'0.6.1',externally_connectable:{ids:['paired']}}),onMessageExternal:event('external'),onMessage:event('message'),onStartup:event('startup')}
  };
  function restart() {
    ctx=vm.createContext({chrome,URL,crypto,Date:Clock,Intl,console,setTimeout,clearTimeout});
    ctx.importScripts=(...names)=>names.forEach(n=>vm.runInContext(fs.readFileSync(path.join(root,n),'utf8'),ctx,{filename:n}));
    ctx.importScripts('background.js');
  }
  restart();
  const state=()=>session.lessonTimer;
  const send=(msg,tab=home)=>new Promise(resolve=>listeners.message(msg,{tab,url:tab.url,documentId:'doc-'+tab.id,frameId:0},resolve));
  async function start(manual=false, startNumber=5) {
    const result=await send({type:'START',nonce:'nonce',startNumber,manual});
    if (legacy && result.ok) delete state().run.sequential;
    return result;
  }
  async function open({tag,opener=10,id=20+state().index,media={}}={}) {
    const s=state(),row=s.queue[s.index];
    assert.equal(s.phase,'opening');
    const tab=tabs[id]={id,openerTabId:opener,status:'complete',url:'https://study.hunet.co.kr/Study/Main.aspx?courseCd=TEST&chapterNo='+row.chapter};
    listeners.created(tab);
    checks[id]={ok:true,signal:'matching-frame',documentToken:'private-token-'+id,launchTag:tag??s.launchTag,mediaId:1,ended:true,duration:20,currentTime:20,...media};
    const result=await send({type:'PLAYER_READY',...checks[id]},tab);
    assert.ok(result.ok,result.error);
    assert.equal(state().phase,'waiting');
  }
  async function tick(seconds=30){now+=seconds*1000;await ctx.checkAlarm();}
  return {watch:async(seconds=0)=>{now+=seconds*1000;await listeners.alarm({name:'lesson-cleanup-watch'});},local,listeners,checkpoint:()=>'lesson-checkpoint-'+ctx.courseToken(data.fingerprint),session,state,closed,tabs,checks,fail,data,alarms,start,open,tick,restart,send,
    report:()=>ctx.diagnosticReport(),removed:async id=>{delete tabs[id];await listeners.removed(id);}};
}

test('5–8: late home credit, four fresh players, only the session windows close',async()=>{
  const h=harness(4,true); await h.start();
  for(let i=0;i<4;i++) {
    await h.open();
    if(i===3)h.data.progress=100;
    await h.tick();
  }
  assert.equal(h.state().phase,'done');
  assert.deepEqual(h.closed,[22,21,20,23]);
  assert.deepEqual(Object.keys(h.tabs),['10','90']);
  const r=await h.report();
  assert.equal(r.session.remaining,0);
  assert.equal(r.session.players.length,4);
  assert.doesNotMatch(JSON.stringify(r),/private-|TEST|launchTag|documentToken/);
});
test('a confirmed successor closes only credited previous lessons',async()=>{
  const h=harness(2,true);await h.start();await h.open();h.data.rows[0].complete=true;
  await h.tick();assert.deepEqual(h.closed,[]);
  await h.open();assert.deepEqual(h.closed,[20]);
  await h.removed(20);assert.equal(h.state().phase,'waiting');
  h.data.rows[1].complete=true;await h.tick();
  assert.equal(h.state().phase,'done');
});
test('failed removal survives worker restart and does not double close',async()=>{
  const h=harness(1,true);await h.start();await h.open();h.data.progress=100;h.fail.add(20);
  await h.tick();assert.equal(h.state().phase,'cleaning');
  h.restart();h.fail.clear();await h.tick(1);assert.deepEqual(h.closed,[]);
  await h.tick(29);await h.tick();assert.deepEqual(h.closed,[20]);assert.equal(h.state().phase,'done');
});
test('credit delay does not imply success or restart the player',async()=>{
  const h=harness(1,true);await h.start();await h.open();await h.tick();
  assert.equal(h.state().phase,'verifying');await h.tick();
  h.data.progress=100;await h.tick(60);
  assert.equal(h.state().phase,'done');assert.deepEqual(h.closed,[20]);
});
test('missing credit ends in a bounded hold, never done',async()=>{
  const h=harness(1,true);await h.start();await h.open();
  for (const seconds of [30,30,60,180]) await h.tick(seconds);
  assert.equal(h.state().stopReason,'check-completion');
  assert.equal(h.alarms.size,0);
});
for(const kind of ['manual','navigated','document','opener','failed'])test(kind+' window is protected, manual closure resolves hold',async()=>{
  const h=harness(1,true);await h.start();await h.open(kind==='manual'?{tag:'unrelated'}:{});
  if(kind==='document')h.checks[20].documentToken='new-document';
  if(kind==='navigated')h.tabs[20].pendingUrl='https://example.org/';
  if(kind==='opener')h.tabs[20].openerTabId=99;
  if(kind==='failed')h.fail.add(20);
  h.data.progress=100;
  for (const seconds of [30,60,60,180,180]) await h.tick(seconds);
  assert.deepEqual(h.closed,[]);
  assert.equal(h.state().stopReason,'cleanup-blocked');
  await h.removed(20);assert.equal(h.state().stopReason,'check-completion');
});
test('manual stop while retrying cancels pending cleanup',async()=>{
  const h=harness(1,true);await h.start();await h.open();h.fail.add(20);await h.tick();
  await h.send({type:'STOP',fingerprint:h.data.fingerprint});h.fail.clear();await h.tick();
  assert.equal(h.state().stopReason,'user');assert.deepEqual(h.closed,[]);
});
test('progress is posted after the final player closes, three earlier windows drain on recheck',async()=>{
  const h=harness(4,true);await h.start();
  for(let i=0;i<4;i++){await h.open();await h.tick();}
  assert.deepEqual(h.closed,[23]);assert.equal(h.state().phase,'cleaning');
  h.data.progress=100;h.restart();await h.tick();
  assert.deepEqual(h.closed,[23,22,21,20]);assert.equal(h.state().phase,'done');
});
test('old persistent stops never block fresh automatic runs after browser restart',async()=>{
  for (const reason of ['user','interrupted']) {
    const h=harness();await h.start();await h.open();
    h.local[h.checkpoint()]={reason,at:Date.now()};
    delete h.session.lessonTimer;delete h.tabs[20];h.restart();
    h.data.rows[0].complete=true;
    const result=await h.send({type:'STATUS',nonce:'nonce',fingerprint:h.data.fingerprint});
    assert.equal(result.state,null);
    assert.equal((await h.start(false,6)).ok,true);
    assert.equal(h.state().queue[0].number,6);
    assert.equal(h.state().phase,'opening');
    assert.deepEqual(h.closed,[]);
  }
});
test('stop remains on this document only and an existing player prevents duplicates',async()=>{
  const h=harness();await h.start();await h.open();
  await h.send({type:'STOP',fingerprint:h.data.fingerprint});
  const status=nonce=>h.send({type:'STATUS',nonce,fingerprint:h.data.fingerprint});
  assert.equal((await status('nonce')).state.stopReason,'user');
  assert.equal((await status('fresh')).state,null);
  await h.start();
  assert.equal(h.state().stopReason,'existing-window');
  assert.deepEqual(h.closed,[]);
});
test('sleep time is excluded and the current document is checked before resuming',async()=>{
  const h=harness(1);await h.start();await h.open();const due=h.state().dueAt;
  await h.tick(600);assert.equal(h.state().dueAt,due+600000);
  assert.equal(h.state().phase,'waiting');assert.deepEqual(h.closed,[]);
});

test('popup without opener needs a matching per-request tag and an observed creation',async()=>{
  for (const [tag,owned] of [[undefined,true],['wrong',false]]) {
    const h=harness(1);await h.start();await h.open({opener:null,tag});
    h.data.progress=100;await h.tick();
    assert.deepEqual(h.closed,owned?[20]:[]);
  }
});
test('a conflicting opener cannot be overridden by a matching tag',async()=>{
  const h=harness(1);await h.start();await h.open({opener:44});h.data.progress=100;await h.tick();
  assert.deepEqual(h.closed,[]);
});

test('the single-window flow credits 5–8 in order, defers 9 at 4/4 and resets in Seoul', async()=>{
  const h=harness(8);
  h.data.dailyLimit=4;
  const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date(h.state().lastBeat));
  await h.start();
  for (let i=0;i<4;i++) {
    await h.open();
    await h.tick();
    assert.equal(h.state().phase,'verifying');
    assert.equal(h.state().index,i);
    assert.equal(Object.keys(h.tabs).length,2,'only home and survey remain');
    h.data.rows[i].complete=true;
    h.data.rows[i].completionDate=today();
    h.data.completedToday=i+1;
    h.data.progress=Math.floor((5+i)*100/12);
    await h.tick(3);
  }
  assert.deepEqual(h.closed,[20,21,22,23]);
  assert.equal(h.state().stopReason,'daily-limit');
  const report=await h.report();
  assert.equal(report.dailyBlock.signal,'course-completion-count');
  assert.equal(report.dailyBlock.confirmed,false);
  assert.equal(report.session.progress,66);
  assert.equal(report.session.players.at(-1).completionDate,today());
  assert.equal((await h.start(false,9)).ok,false);
  await h.tick(86400);
  h.data.completedToday=0;
  assert.equal((await h.start(false,9)).ok,true);
  assert.equal(h.state().queue[0].number,9);
});

test('a pre-existing dated daily limit blocks the first open',async()=>{
  const h=harness(8);
  Object.assign(h.data,{completedToday:4,dailyLimit:4});
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul'}).format(new Date(1700000000000));
  for (const row of h.data.rows.splice(0,4)) {
    row.number-=4;
    row.chapter=String(row.number);
    row.complete=true;
    row.completionDate=today;
    h.data.rows.push(row);
  }
  h.data.rows.sort((a,b)=>a.number-b.number);
  assert.equal((await h.start(false,9)).ok,true);
  assert.equal(h.state().stopReason,'daily-limit');
  assert.equal(h.alarms.size,0);
});

test('owned frame closes at deadline even with unavailable or paused media',async()=>{
  for (const media of [{mediaId:undefined,ended:undefined},{paused:true,ended:false}]) {
    const h=harness(2);await h.start();await h.open({media});await h.tick();
    assert.deepEqual(h.closed,[20]);
    assert.equal(h.state().index,0);
    assert.equal(h.state().phase,'verifying');
    h.data.rows[0].complete=true;await h.tick(3);
    assert.equal(h.state().phase,'opening');
    assert.equal(h.state().queue[h.state().index].number,6);
  }
});

test('after a manual stop, diagnostics read new credit without opening another window',async()=>{
  const h=harness(2);h.data.progress=41;await h.start();await h.open();
  await h.send({type:'STOP',fingerprint:h.data.fingerprint});
  await h.removed(20);
  h.data.progress=50;h.data.rows[0].complete=true;
  const report=await h.report();
  assert.equal(report.session.progress,50);
  assert.equal(report.sessionProgressSource,'live-home');
  assert.equal(report.session.players[0].credited,true);
  assert.equal(h.state().stopReason,'user');
  assert.equal(h.state().index,0);
});

test('replacement document during the final probe never closes the window',async()=>{
  const h=harness(2);await h.start();await h.open();
  const state=h.state();
  state.phase='cleaning';
  state.run.players[0].elapsed=true;
  h.checks[20].documentToken='replacement';
  await h.tick();
  assert.equal(h.state().run.players[0].reason,'changed-document');
  assert.deepEqual(h.closed,[]);
});

test('a verified close with missing credit holds the same lesson across worker restart',async()=>{
  const h=harness(2);await h.start();await h.open();await h.tick();
  assert.deepEqual(h.closed,[20]);
  h.restart();
  for (const seconds of [3,10,30,60,180]) await h.tick(seconds);
  assert.equal(h.state().stopReason,'check-completion');
  assert.equal(h.state().index,0);
  assert.equal(h.state().run.players[0].credited,false);
  assert.deepEqual(h.closed,[20]);
});

for (const mode of ['never played','paused midway','still playing','ended early']) {
  test(mode+' closes only at lesson duration plus ten seconds across worker restart',async()=>{
    const h=harness(2);
    await h.start();
    await h.open({media:{ended:false,paused:mode==='never played',currentTime:0,duration:311}});
    const start=h.state().startedAt;
    await h.tick(10);
    if (mode!=='never played') Object.assign(h.checks[20],{
      currentTime:mode==='ended early'?311:8,paused:mode!=='still playing',ended:mode==='ended early'
    });
    await h.tick(10);
    h.restart();
    await h.tick(9);
    assert.equal(h.state().dueAt,start+30000);
    assert.deepEqual(h.closed,[]);
    await h.tick(1);
    assert.deepEqual(h.closed,[20]);
    assert.equal(h.state().phase,'verifying');
    assert.equal(h.state().index,0);
    h.data.rows[0].complete=true;
    await h.tick(3);
    assert.equal(h.state().phase,'opening');
    assert.equal(h.state().index,1);
  });
}

test('auto start cannot skip an earlier unfinished row after progress changes',async()=>{
  const h=harness();
  assert.equal((await h.start(false,6)).ok,false);
  assert.equal(h.state(),undefined);
  assert.equal((await h.start(true,6)).ok,true);
  assert.equal(h.state().queue[0].number,6);
});

test('skip releases owned window without asserting time or credit; survey stays',async()=>{
 const h=harness();await h.start();await h.open();
 await h.send({type:'SKIP',nonce:'nonce',fingerprint:h.data.fingerprint});
 assert.equal(h.state().stopReason,'skipped');
 assert.deepEqual(h.closed,[20]);assert.ok(h.tabs[90]);
 assert.equal(h.state().run.players[0].elapsed,false);
 assert.equal(h.state().run.players[0].credited,false);
 await h.tick();assert.equal(h.state().phase,'stopped');
});
test('closed home releases only an unchanged owned player',async()=>{
 for (const changed of [true,false]){
   const h=harness();await h.start();await h.open();
   if (changed) h.checks[20].documentToken='another-document';
   await h.removed(10);
   assert.equal(h.state().stopReason,'home-closed');
   assert.deepEqual(h.closed,changed?[]:[20]);assert.ok(h.tabs[90]);
 }
});
test('global stop survives restart, excludes unrelated senders and allows explicit resume',async()=>{
 const h=harness();await h.start();await h.open();
 const change=(enabled,id='paired')=>new Promise(resolve=>{
   if (!h.listeners.external({type:'MONITOR_SWITCH',enabled},{id},resolve)) resolve(null);
 });
 assert.equal(await change(false,'other'),null);
 assert.equal(h.state().phase,'waiting');
 assert.equal((await change(false)).ok,true);
 assert.equal(h.state().stopReason,'global-stop');
 assert.deepEqual(h.closed,[]);
 h.restart();await h.tick();
 assert.equal((await h.start()).ok,false);
 await change(true);await h.removed(20);
 assert.equal((await h.start()).ok,true);
});

test('next lesson dialog approval is restricted to the active owned player and paired clicker',async()=>{
 const h=harness(2);await h.start();await h.open();
 const ask=async(tabId=20)=>new Promise(resolve=>h.listeners.external({type:'PLAYER_DIALOG',tabId},{id:'paired'},r=>resolve(r.ok)));
 assert.equal(await ask(),true);assert.equal(await ask(10),false);
 h.tabs[20].openerTabId=99;assert.equal(await ask(),false);
 delete h.tabs[20].openerTabId;assert.equal(await ask(),true);
 await new Promise(resolve=>h.listeners.external({type:'MONITOR_SWITCH',enabled:false},{id:'paired'},resolve));
 assert.equal(await ask(),false);
});
test('temporary loading then four failed removals survive restart and open only one credited successor',async()=>{
 const h=harness(2);await h.start();await h.open();h.tabs[20].status='loading';
 await h.tick();assert.equal(h.state().phase,'cleaning');assert.deepEqual(h.closed,[]);
 h.tabs[20].status='complete';h.fail.add(20);
 for(const t of [30,60,180,180])await h.tick(t);
 assert.equal(h.state().run.players[0].attempts,4);
 h.restart();h.fail.clear();await h.tick(180);assert.deepEqual(h.closed,[20]);
 assert.equal(h.state().phase,'verifying');h.data.rows[0].complete=true;
 await h.tick(3);assert.equal(h.state().index,1);assert.equal(h.state().phase,'opening');
 await h.removed(20);assert.equal(h.state().index,1);
});
test('blocked player probes keep monitoring until reconnection',async()=>{
 const h=harness(2);await h.start();await h.open();const saved=h.checks[20];delete h.checks[20];
 for(let i=0;i<5;i++)await h.tick();
 assert.equal(h.state().phase,'waiting');h.checks[20]=saved;
 await h.tick();assert.deepEqual(h.closed,[]);await h.tick();assert.deepEqual(h.closed,[20]);
});
test('controls disappearing at the end of the same document does not strand the player',async()=>{
 const h=harness(2);await h.start();await h.open();
 Object.assign(h.checks[20],{ok:false,signal:'player-not-found'});
 await h.tick();assert.deepEqual(h.closed,[20]);assert.equal(h.state().phase,'verifying');
});
test('watchdog closes only the timed-out learning popup despite a blocked renderer, then checks credit',async()=>{
 const h=harness(2);await h.start();await h.open();delete h.checks[20];
 assert.ok(h.alarms.has('lesson-cleanup-watch'));
 await h.tick(30);await h.watch(29);assert.deepEqual(h.closed,[]);
 h.restart();await h.watch(1);assert.deepEqual(h.closed,[20]);
 assert.equal(h.state().phase,'verifying');assert.equal(h.state().index,0);
 h.data.rows[0].complete=true;await h.tick(3);
 assert.equal(h.state().index,1);assert.ok(h.tabs[10] && h.tabs[90]);
});
for(const mode of ['changed','stop','failed','loading','login','navigation'])test('forced cleanup guard: '+mode,async()=>{
 const h=harness(2);await h.start();await h.open();h.fail.add(20);await h.tick();
 h.fail.clear();
 if(mode==='changed')h.tabs[20].doc='other';
 if(mode==='navigation')h.tabs[20].pendingUrl='https://example.org';
 if(mode==='loading')h.tabs[20].status='loading';
 if(mode==='failed'||mode==='login')Object.assign(h.state(),{phase:'stopped',stopReason:mode==='failed'?'error':'login-required'});
 if(mode==='stop')await new Promise(resolve=>h.listeners.external({type:'MONITOR_SWITCH',enabled:false},{id:'paired'},resolve));
 await h.watch(30);
 assert.deepEqual(h.closed,['failed','loading'].includes(mode)?[20]:[]);
});
test('choice is fixed before opening and carried across worker restarts until the next lesson',async()=>{
 const h=harness(2);await h.start();h.local.lessonMode='playback';await h.open();h.restart();
 assert.equal(h.state().mode,'timer');
 h.data.rows[0].complete=true;await h.tick();
 assert.equal(h.state().index,1);assert.equal(h.state().mode,'playback');
});

const endedClip={status:'ended',segment:'single',ended:true,duration:20,currentTime:20};
async function playingFixture() {
 const h=harness(2);delete h.local.lessonMode;await h.start();
 await h.open({media:{...endedClip,status:'playing',currentTime:10,ended:false}});
 assert.equal(h.state().mode,'playback');return h;
}
test('playback default ignores clock, pause, sleep and stale watch; closes once after end and waits for credit',async()=>{
 const h=await playingFixture();h.local.lessonMode='timer';
 await h.tick(60);await h.watch(60);h.restart();await h.tick(300);
 for(const status of ['paused','buffering','unknown','error']) {
   h.checks[20].status=status;await h.tick();await h.watch();
 }
 assert.deepEqual(h.closed,[]);assert.equal(h.state().dueAt,null);
 Object.assign(h.checks[20],endedClip);await h.tick(1);await h.tick(7);
 assert.deepEqual(h.closed,[]);await h.tick(1);
 assert.deepEqual(h.closed,[20]);assert.equal(h.state().phase,'verifying');
 h.data.rows[0].complete=true;await h.tick(3);
 assert.equal(h.state().index,1);assert.equal(h.state().mode,'timer');
});
test('intermediate segment, replacement, resumed clip and missing player revoke closure',async()=>{
 const h=await playingFixture();
 for(const segment of ['more','unknown']) {
   Object.assign(h.checks[20],endedClip,{segment});await h.tick();await h.tick();
 }
 Object.assign(h.checks[20],endedClip);await h.tick();
 h.checks[20].mediaId=2;await h.tick(9);assert.deepEqual(h.closed,[]);
 h.fail.add(20);await h.tick(8);assert.equal(h.state().phase,'cleaning');
 h.fail.clear();h.checks[20].ended=false;h.checks[20].status='playing';
 await h.watch(31);await h.tick(1);
 assert.deepEqual(h.closed,[]);assert.equal(h.state().phase,'waiting');
 delete h.checks[20];await h.tick();await h.tick();await h.tick();await h.watch(60);
 assert.deepEqual(h.closed,[]);
});
test('after confirmed end, worker recovery closes only the same still ended player',async()=>{
 const h=await playingFixture();Object.assign(h.checks[20],endedClip);
 await h.tick();h.fail.add(20);await h.tick(8);h.restart();h.fail.clear();
 await h.watch(30);assert.deepEqual(h.closed,[20]);assert.equal(h.state().phase,'verifying');
});
test('paired dialog close wakes the player but never substitutes for end or site credit',async()=>{
 const h=await playingFixture();
 const wake=tabId=>new Promise(resolve=>h.listeners.external({type:'PLAYER_DIALOG_CLOSED',tabId},{id:'paired'},r=>resolve(r.ok)));
 assert.equal(await wake(90),false);assert.equal(await wake(20),true);
 assert.equal(h.state().observation.status,'playing');assert.deepEqual(h.closed,[]);
 Object.assign(h.checks[20],endedClip);await wake(20);await h.tick(8);
 assert.deepEqual(h.closed,[20]);assert.equal(h.state().phase,'verifying');
 assert.equal(await wake(20),false);
});
test('global shutdown cancels a pending end and blocks a late playback wake after restart',async()=>{
 const h=await playingFixture();Object.assign(h.checks[20],endedClip);
 await h.tick();assert.equal(h.state().observation.final,false);
 await new Promise(resolve=>h.listeners.external({type:'MONITOR_SWITCH',enabled:false},{id:'paired'},resolve));
 h.restart();await h.tick(40);await h.watch(30);
 const wake=await new Promise(resolve=>h.listeners.external({type:'PLAYER_DIALOG_CLOSED',tabId:20},{id:'paired'},resolve));
 assert.equal(wake.ok,false);assert.equal(h.state().stopReason,'global-stop');assert.deepEqual(h.closed,[]);
});
test('five consecutive playback lessons verify post-close credit and do not reopen on late tab events',async()=>{
 const h=harness(5);delete h.local.lessonMode;await h.start();
 for(let i=0;i<5;i++){
   await h.open({media:endedClip});await h.tick(1);await h.tick(8);
   assert.equal(h.state().phase,'verifying');assert.equal(h.state().index,i);
   h.data.rows[i].complete=true;await h.tick(3);await h.removed(20+i);
   assert.equal(h.state().phase,i===4?'done':'opening');
 }
 assert.deepEqual(h.closed,[20,21,22,23,24]);
});

// Real Hunet content scripts connected to the simulated worker and a single video.
async function learningModule({reject,tag,timer=false,played=0,allowMuted=false}={}) {
  const h=harness(2);
  h.local.allowMutedStart=allowMuted;
  if (!timer) delete h.local.lessonMode;
  await h.start();await h.open({tag});
  const location=new URL('https://smartlearning.hunet.co.kr/LearningModule?courseCd=TEST&chapterNo=05');
  h.tabs[20].url=location.href;
  const events={},messages=[],requests=[];
  let handler,plays=0;
  const media={tagName:'VIDEO',muted:false,paused:true,played:{length:played},ended:false,readyState:3,duration:311,currentTime:0,
    getBoundingClientRect:()=>({width:640,height:360}),matches:()=>true,
    play:async()=>{
      plays++;
      if(reject && !(allowMuted && reject==='NotAllowedError' && !media.denyMuted && media.muted))throw Object.assign(Error('private-error'),{name:reject});
      media.paused=false;media.played.length=1;
    }};
  const doc=media.ownerDocument={querySelector:()=>null,
    querySelectorAll:sel=>sel.startsWith('video')?[media]:[],
    addEventListener:(name,fn)=>events[name]=fn};
  const ctx=vm.createContext({URL,location,document:doc,name:'lesson_timer_'+(tag??h.state().launchTag),
    crypto:{randomUUID:()=> 'private-token-20'},chrome:{runtime:{
      onMessage:{addListener:fn=>handler=fn},sendMessage:async m=>messages.push(m.type)}}});
  for(const file of ['player-url.js','core.js','navigation-detector.js','playback-observer.js','player.js'])
    vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),ctx,{filename:file});
  const call=(msg,opts)=>new Promise(resolve=>{
    if(msg.type==='REQUEST_PLAY')requests.push(opts);
    handler(msg,{},resolve);
  });
  h.checks[20]=call;
  return {h,call,media,events,requests,messages,plays:()=>plays};
}
test('LearningModule requests first play on its owned document once, even after pause and restart',async()=>{
  const {h,plays,media,messages,requests}=await learningModule();
  await h.report();assert.equal(plays(),0);
  await h.tick(1);assert.equal(plays(),1);assert.equal(requests[0].documentId,'doc-20');
  assert.ok(messages.includes('MEDIA_CHANGED'));
  await h.tick(1);assert.equal(h.state().observation.status,'playing');
  assert.equal(h.state().autoPlay,'started');assert.equal(media.currentTime,0);
  media.paused=true;h.restart();await h.tick(1);await h.tick(30);
  assert.equal(plays(),1);assert.equal(requests.length,1);
  assert.equal(h.state().observation.status,'paused');assert.deepEqual(h.closed,[]);
});
for(const reject of ['NotAllowedError','NotSupportedError']) test('initial play failure is explicit and passive: '+reject,async()=>{
  const {h,plays,media}=await learningModule({reject});
  await h.tick(1);await h.tick(1);h.restart();await h.tick(30);
  const report=await h.report();
  const result=reject==='NotAllowedError'?'blocked':'failed';
  assert.equal(report.state.autoPlay,result);
  assert.equal(report.state.playbackState,'paused');assert.equal(report.state.finalMediaConfirmed,false);
  assert.ok(report.events.some(e=>e.code==='auto-play' && e.facts.result===result));
  assert.doesNotMatch(JSON.stringify(report),/private-/);
  media.paused=false;await h.tick(1);
  assert.equal(h.state().observation.status,'playing');assert.equal(plays(),1);
  assert.deepEqual(h.closed,[]);
});
test('timer, unowned tab, previous playback, early manual pause and shutdown never request play',async()=>{
  for (const options of [{timer:true},{tag:'a'.repeat(32)},{played:1},{pause:true},{stop:true},{pending:true}]) {
    const {h,media,events,requests,plays}=await learningModule(options);
    if(options.pause)events.pause({target:media});
    if(options.pending)h.tabs[20].pendingUrl='https://example.org/';
    if(options.stop)await new Promise(resolve=>h.listeners.external({type:'MONITOR_SWITCH',enabled:false},{id:'paired'},resolve));
    await h.tick(1);assert.equal(requests.length,0);assert.equal(plays(),0);
  }
});
test('a stale request, dialog, hidden clip or source switch cannot start a different video',async()=>{
  const {call,media,plays}=await learningModule();
  const check=await call({type:'CHECK_PLAYER'});
  const start={type:'REQUEST_PLAY',mediaId:check.mediaId,documentToken:check.documentToken};
  assert.equal((await call({...start,documentToken:'other'})).result,'skipped');
  const original=media.ownerDocument.querySelectorAll;
  media.ownerDocument.querySelectorAll=sel=>sel.includes('dialog')?[{getClientRects:()=>[{}]}]:original(sel);
  assert.equal((await call(start)).result,'skipped');media.ownerDocument.querySelectorAll=original;
  media.checkVisibility=()=>false;assert.equal((await call(start)).result,'skipped');
  media.checkVisibility=()=>true;media.currentSrc='other';
  assert.equal((await call(start)).result,'skipped');assert.equal(plays(),0);
});
test('waiting for metadata permits a later first play but a stale session cannot auto-start',async()=>{
  for(const seconds of [5,61]){
    const {h,plays,media}=await learningModule();
    media.readyState=0;await h.tick(1);assert.equal(plays(),0);
    media.readyState=3;await h.tick(seconds);
    assert.equal(plays(),seconds===5?1:0);
  }
});
test('closing the course home leaves a diagnostic reason distinct from blocked autoplay',async()=>{
  const {h}=await learningModule();
  await h.removed(10);
  const report=await h.report();
  assert.equal(report.state.stopReason,'home-closed');
  assert.equal(report.state.autoPlay,null);
});
test('A01 muted fallback needs opt-in at lesson start and a real permission rejection',async()=>{
 for(const [allowMuted,reject,denyMuted,result] of [
   [false,'NotAllowedError',false,'blocked'],[true,'NotAllowedError',false,'muted'],
   [true,'NotAllowedError',true,'muted-failed'],[true,'NotSupportedError',false,'failed']]){
   const {h,media,plays}=await learningModule({allowMuted,reject});
   media.denyMuted=denyMuted;h.local.allowMutedStart=!allowMuted;
   await h.tick(1);h.restart();await h.tick(1);await h.tick(1);await h.tick(30);
   assert.equal(h.state().autoPlay,result);
   assert.equal(plays(),result.startsWith('muted')?2:1);
   assert.equal(media.muted,result==='muted');
   assert.equal(media.currentTime,0);assert.deepEqual(h.closed,[]);
 }
});
test('A01 user pause or stop following denial cancels muted retry',async()=>{
 for(const stop of [true,false]){
   const {h,media,events,plays}=await learningModule({reject:'NotAllowedError',allowMuted:true});
   await h.tick(1);
   if(stop)await new Promise(resolve=>h.listeners.external({type:'MONITOR_SWITCH',enabled:false},{id:'paired'},resolve));
   else events.pause({target:media});
   await h.tick(1);assert.equal(plays(),1);
 }
});

async function pages(count=3) {
 const f=await learningModule(),{media,h}=f;
 const doc=media.ownerDocument,query=doc.querySelectorAll;
 let page=1,calls=0,sheet=false;
 const marker={get textContent(){return page+' / '+count;},getClientRects:()=>[1],
   getAttribute:k=>k==='data-page-complete' && sheet?'true':''};
 const next={textContent:'다음',getClientRects:()=>[1],getAttribute:()=>'',click:()=>{calls++;}};
 doc.querySelectorAll=sel=>sel.startsWith('button')?[next]:sel.startsWith('[data-current')?[marker]:
   sheet && sel.startsWith('video')?[]:query(sel);
 function move(n,text=false) {
   page=n;sheet=text;next.disabled=n===count;
   if (!sheet) Object.assign(media,{currentSrc:'clip'+n,ended:false,paused:true,currentTime:0,played:{length:0}});
 }
 function end(){Object.assign(media,{currentTime:311,paused:true,ended:true,played:{length:1}});}
 move(1);await h.tick(1);
 return {...f,next,calls:()=>calls,move,end};
}
test('A03/A04 three real content script segments, late credit and only one next lesson',async()=>{
 const {h,end,move,calls,plays}=await pages();
 for(let n=1;n<=3;n++) {
   assert.equal(plays(),n);
   end();await h.tick(1);await h.tick(2);assert.equal(calls(),n-1);
   if(n===3)break;
   await h.tick(1);assert.equal(calls(),n);
   h.restart();await h.tick(31);assert.equal(calls(),n);assert.deepEqual(h.closed,[]);
   move(n+1);await h.tick(1);
 }
 await h.tick(6);
 assert.deepEqual(h.closed,[20]);assert.equal(h.state().phase,'verifying');assert.equal(h.state().index,0);
 h.data.rows[0].complete=true;await h.tick(3);assert.equal(h.state().index,1);
 assert.equal(h.state().content,null);
});
test('A04 explicitly completed intermediate reading page can move once',async()=>{
 const {h,end,move,calls,plays}=await pages();
 end();await h.tick(1);await h.tick(3);move(2,true);
 await h.tick(1);await h.tick(3);await h.tick(3);
 assert.equal(calls(),2);assert.deepEqual(h.closed,[]);
 move(3);await h.tick(1);assert.equal(plays(),2);
});
test('A04 disabled, automatic site transition and delayed click never cause double advance',async()=>{
 const {h,end,move,calls,plays,next}=await pages();
 next.disabled=true;end();await h.tick(1);await h.tick(30);
 assert.deepEqual(h.closed,[]);assert.equal(calls(),0);
 next.disabled=false;await h.tick(1);
 move(2);await h.tick(3);assert.equal(calls(),0);assert.equal(plays(),2);
 end();await h.tick(1);await h.tick(4);await h.tick(90);assert.equal(calls(),1);
 assert.deepEqual(h.closed,[]);
});
test('A07 global stop during the site transition grace interval cancels movement',async()=>{
 const {h,end,calls}=await pages();
 end();await h.tick(1);
 await new Promise(resolve=>h.listeners.external({type:'MONITOR_SWITCH',enabled:false},{id:'paired'},resolve));
 await h.tick(30);assert.equal(calls(),0);assert.deepEqual(h.closed,[]);
});
test('A06 newly revealed next button invalidates a pending final close',async()=>{
 const h=await playingFixture();Object.assign(h.checks[20],endedClip);
 await h.tick(1);h.checks[20].navigation={kind:'disabled'};
 await h.tick(8);await h.watch(40);assert.deepEqual(h.closed,[]);
});
test('A02 stalled play requests a single recheck, resumes observation and respects manual pause',async()=>{
 const {h,media,plays}=await learningModule();
 await h.tick(1);media.currentTime=0.5;await h.tick(1);
 await h.tick(5);assert.equal(plays(),1);
 await h.tick(10);assert.equal(plays(),2);assert.equal((await h.report()).state.stalled,true);
 h.restart();await h.tick(30);assert.equal(plays(),2);
 media.currentTime=1;await h.tick(1);assert.equal((await h.report()).state.stalled,false);
 media.paused=true;await h.tick(30);await h.tick(30);assert.equal(plays(),2);
 assert.deepEqual(h.closed,[]);
});
test('A02 a live time change or user pause between probes cancels stale recovery',async()=>{
 const {h,call,media,plays}=await learningModule();await h.tick(1);
 const c=await call({type:'CHECK_PLAYER'});
 const msg={type:'RECHECK_PLAY',mediaId:c.mediaId,documentToken:c.documentToken,time:0};
 media.currentTime=1;assert.equal((await call(msg)).result,'skipped');
 media.paused=true;assert.equal((await call({...msg,time:1})).result,'skipped');
 assert.equal(plays(),1);
});
test('A01 only a recognized control can recover a non-permission failure once',async()=>{
 for(const reject of ['NotAllowedError','NotSupportedError']){
  const {h,media,plays}=await learningModule({reject});
  let taps=0;
  const control={getClientRects:()=>[1],closest:()=>null,getAttribute:()=> 'Play Video',click:()=>taps++};
  media.closest=()=>({querySelectorAll:sel=>sel==='video,audio'?[media]:[control]});
  await h.tick(1);await h.tick(1);await h.tick(1);h.restart();await h.tick(30);
  assert.equal(taps,reject==='NotAllowedError'?0:1);
  assert.equal(plays(),1);
 }
});
test('A05 replaced button or protected overlay between request and response cancels the action',async()=>{
 const f=await pages();f.end();
 const c=await f.call({type:'CHECK_PLAYER'});
 const msg={type:'NEXT_CONTENT',documentToken:c.documentToken,buttonId:c.navigation.id,mediaId:c.mediaId,page:1,total:3};
 const doc=f.media.ownerDocument,q=doc.querySelectorAll;
 doc.querySelectorAll=sel=>sel.startsWith('dialog')?[f.next]:q(sel);
 assert.equal((await f.call(msg)).result,'skipped');
 doc.querySelectorAll=sel=>sel.startsWith('button')?[{...f.next}]:q(sel);
 assert.equal((await f.call(msg)).result,'skipped');
 assert.equal(f.calls(),0);
});

// LearningModule: one unnumbered footer, with the action re-rendered at
// end of playback. No disabled attribute, class or stable button identity.
async function moduleFooter(){
 const f=await learningModule({allowMuted:true,reject:'NotAllowedError'});
 const {h,media}=f,doc=media.ownerDocument,query=doc.querySelectorAll;
 let clicks=0,buttons=[];
 const footer=()=>({textContent:'다음 >',ownerDocument:doc,getClientRects:()=>[1],
   getBoundingClientRect:()=>({left:404,top:744,width:74,height:46}),
   getAttribute:k=>k==='href'?'javascript:;':'',click(){clicks++;}});
 media.getBoundingClientRect=()=>({left:30,top:230,width:720,height:405});
 doc.querySelectorAll=sel=>sel.startsWith('button')?buttons:query(sel);
 function load(i) {
   buttons=i===3?[]:[footer()];
   Object.assign(media,{duration:291,played:{length:0},currentSrc:'clip'+i,ended:false,paused:true,muted:false,currentTime:0});
 }
 function end(last=false){
   Object.assign(media,{ended:true,currentTime:291,paused:true});
   buttons=last?[]:[footer()];
 }
 load(1);
 for(let i=0;i<3;i++)await h.tick(1);
 return {...f,load,end,clicks:()=>clicks,footer,buttons:()=>buttons};
}
test('A08 unnumbered LearningModule advances once per muted clip and rechecks final credit',async()=>{
 const {h,load,end,clicks,media}=await moduleFooter();
 for(let i=1;i<=3;i++){
   if(i>1){load(i);for(let j=0;j<3;j++)await h.tick(1);}
   assert.equal(h.state().autoPlay,'muted');assert.ok(media.muted);
   assert.equal(clicks(),i-1);assert.deepEqual(h.closed,[]);
   if(i===3){
     end(true);await h.tick(1);await h.tick(8);
     assert.deepEqual(h.closed,[20]);assert.equal(h.state().phase,'verifying');
     assert.equal(h.state().index,0);
     break;
   }
   end();await h.tick(1);await h.tick(2);
   const nav=(await h.report()).probes.player.navigation;
   assert.equal(nav.footer,true);assert.equal(nav.kind,'next');assert.equal(nav.page,null);
   assert.equal(clicks(),i-1);
   await h.tick(1);assert.equal(clicks(),i);
   await h.tick(30);assert.equal(clicks(),i);assert.deepEqual(h.closed,[]);
 }
 assert.equal(h.state().content.moves,2);
 h.data.rows[0].complete=true;await h.tick(3);assert.equal(h.state().index,1);
});
test('A08 no footer action on a pause, a sidebar, a duplicate, a dialog or a replaced button',async()=>{
 const {h,end,clicks,media,buttons,footer}=await moduleFooter();
 media.currentTime=290;media.paused=true;await h.tick(1);await h.tick(10);
 end();const b=buttons()[0],box=b.getBoundingClientRect;
 b.getBoundingClientRect=()=>({...box(),left:950});await h.tick(1);await h.tick(4);
 b.getBoundingClientRect=box;buttons().push(footer());await h.tick(1);await h.tick(5);
 buttons().pop();await h.tick(1);buttons()[0]=footer();await h.tick(4);
 const doc=media.ownerDocument,q=doc.querySelectorAll;
 doc.querySelectorAll=sel=>sel.startsWith('dialog')?[b]:q(sel);
 await h.tick(5);assert.equal(clicks(),0);assert.deepEqual(h.closed,[]);
});

async function afterNext(){
 const f=await moduleFooter(),{h,end,clicks}=f;
 end();await h.tick(1);await h.tick(3);assert.equal(clicks(),1);
 h.data.rows[0].complete=true;h.data.progress=50;
 return f;
}
test('A09 early course credit, transient lost probe and worker restart still play the next clip in the same lesson',async()=>{
 const {h,media,load,end,call,clicks,plays}=await afterNext();
 delete h.checks[20];await h.tick(1.5);
 assert.equal(h.state().playerCheckFailures,1);
 assert.equal(h.state().run.players[0].credited,true);
 assert.ok(h.alarms.get('lesson-deadline').when>h.state().lastBeat);
 h.restart();h.checks[20]=call;load(2);media.duration=285;
 for(let i=0;i<3;i++)await h.tick(1);
 assert.equal(h.state().autoPlay,'muted');assert.equal(plays(),4);
 assert.equal(h.state().index,0);assert.deepEqual(h.closed,[]);
 end();await h.tick(1);await h.tick(3);assert.equal(clicks(),2);
 load(3);for(let i=0;i<3;i++)await h.tick(1);
 assert.equal(plays(),6);assert.equal(h.state().index,0);
 end(true);await h.tick(1);await h.tick(8);
 assert.equal(h.state().index,1);assert.deepEqual(h.closed,[20]);
});
function replaceModule(h,patch={}) {
 h.tabs[20].doc='second-document';
 const check={ok:true,signal:'media',mediaCount:1,mediaId:1,documentToken:'private-second',
   status:'paused',canStart:true,currentTime:0,duration:285,ended:false,paused:true,
   launchTag:h.state().launchTag,segment:'single',navigation:{profile:'learning-module',kind:'disabled'},...patch};
 const actions=[];
 h.checks[20]=(msg,opts)=>{
   if(msg.type==='REQUEST_PLAY'){
     actions.push({doc:opts?.documentId,token:msg.documentToken,muted:msg.muted});
     Object.assign(check,msg.muted?{status:'playing',paused:false,playResult:'muted'}:
       {playResult:'blocked',canStart:false,canMute:true});
     return {result:'requested'};
   }
   return check;
 };
 return actions;
}
test('A09 new document in the verified player may reuse the first video number',async()=>{
 const {h}=await afterNext(),actions=replaceModule(h);
 for(let i=0;i<4;i++)await h.tick(2);
 assert.deepEqual(actions,[false,true].map(muted=>({doc:'second-document',token:'private-second',muted})));
 assert.equal(h.state().autoPlay,'muted');assert.equal(h.state().content.pending,null);
 assert.equal(h.state().run.players[0].token,'private-second');
 assert.equal(h.state().run.players[0].credited,true);assert.deepEqual(h.closed,[]);
 assert.doesNotMatch(JSON.stringify(await h.report()),/private-second|second-document/);
});
test('A09 reject unexpected documents, stale transitions, other lessons and missing playback evidence',async()=>{
 for(const kind of ['wrong-tag','opener','expired','reloaded','dialog','other-chapter','old-document','stop','unrelated']){
   const {h}=await afterNext();
   const actions=replaceModule(h,kind==='wrong-tag'?{launchTag:'other'}:kind==='reloaded'?{duration:291}:
     kind==='dialog'?{navigation:{profile:'learning-module',kind:'protected'}}:{});
   if(kind==='opener')h.tabs[20].openerTabId=80;
   if(kind==='other-chapter')h.tabs[20].url=h.tabs[20].url.replace('chapterNo=05','chapterNo=06');
   if(kind==='old-document')h.tabs[20].doc='doc-20';
   if(kind==='unrelated')h.state().content.pending=null;
   if(kind==='stop')await new Promise(resolve=>h.listeners.external({type:'MONITOR_SWITCH',enabled:false},{id:'paired'},resolve));
   await h.tick(kind==='expired'?100:3);await h.tick(5);
   assert.deepEqual(actions,[],kind);assert.deepEqual(h.closed,[],kind);
   assert.equal(h.state().playerToken,'private-token-20',kind);
 }
});
