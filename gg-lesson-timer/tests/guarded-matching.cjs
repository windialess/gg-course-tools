const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const root=path.join(__dirname,'..');

function checkWindowOpen(targetUrl) {
  let popupArgs;
  const listeners=new Map();
  const opener=function(...args){popupArgs=args;return {opened:true};};
  const win={open:opener,addEventListener:(name,cb)=>listeners.set(name,cb),dispatchEvent:(ev)=>listeners.get(ev.type)?.(ev)};
  const ctx={window:win,location:{href:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx'},
    crypto:{randomUUID:()=> '1234-5678'}, CustomEvent:class{constructor(type,params){this.type=type;this.detail=params?.detail;}},
    URL, Reflect,setTimeout:()=>1, clearTimeout:()=>{}};
  vm.runInNewContext(fs.readFileSync(path.join(root,'player-url.js'),'utf8'),ctx);
  vm.runInNewContext(fs.readFileSync(path.join(root,'new-window.js'),'utf8'),ctx);
  win.dispatchEvent({type:'lesson-timer-arm-new-window',detail:{requestId:'1',chapter:'0101'}});
  win.open(targetUrl,'siteWindow','width=100');
  return popupArgs;
}
const course='courseCd=TEST&chapterNo=0101';
const supported=checkWindowOpen(`https://new.hunet.co.kr/NextPlayer/watch?${course}`);
assert.equal(supported[1],'lesson_timer_12345678');
const list=checkWindowOpen(`https://smartlearning.hunet.co.kr/Home/Index_9242.aspx?${course}`);
assert.equal(list[1],'siteWindow','list url must not be treated as a player');
const anotherList=checkWindowOpen(`https://new.hunet.co.kr/StudyList.aspx?${course}`);
assert.equal(anotherList[1],'siteWindow');
const external=checkWindowOpen(`https://evil.test/LearningModule?${course}`);
assert.equal(external[1],'siteWindow');
const mismatch=checkWindowOpen('https://new.hunet.co.kr/Player?courseCd=TEST&chapterNo=0102');
assert.equal(mismatch[1],'siteWindow');
const alternate='https://new.hunet.co.kr/LearningModule/watch?course_code=TEST&chapter_number=0101';
assert.equal(checkWindowOpen(alternate)[1],'lesson_timer_12345678');
assert.equal(checkWindowOpen(alternate+'&chapterNo=0102')[1],'siteWindow','conflicting chapter identifiers are rejected');

function playerListenerCount(url) {
  const u=new URL(url);
  let listeners=0;
  const context={URL,Date,Intl,console,location:{href:url,pathname:u.pathname,origin:u.origin},
    crypto:{randomUUID:()=> 'fixed'},setTimeout:()=> 1,
    document:{querySelector:()=>null,querySelectorAll:()=>[]},
    chrome:{runtime:{onMessage:{addListener:()=>{listeners+=1;}},sendMessage:async()=>{}}}};
  context.globalThis=context;
  vm.runInNewContext(fs.readFileSync(path.join(root,'player-url.js'),'utf8'),context);
  vm.runInNewContext(fs.readFileSync(path.join(root,'core.js'),'utf8'),context);
  vm.runInNewContext(fs.readFileSync(path.join(root,'player.js'),'utf8'),context);
  return listeners;
}
assert.equal(playerListenerCount(`https://smartlearning.hunet.co.kr/Home/Index_9242.aspx?${course}`),0);
assert.equal(playerListenerCount(`https://smartlearning.hunet.co.kr/LearningList?${course}`),0);
assert.equal(playerListenerCount(`https://new.hunet.co.kr/NextPlayer/watch?${course}`),1);
assert.equal(playerListenerCount('https://new.hunet.co.kr/NextPlayer/watch'),0);
console.log('Guarded matching passed: real window.open, course lists blocked, new URL script ready.');
