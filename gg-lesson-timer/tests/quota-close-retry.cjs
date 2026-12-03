const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const dir=path.join(__dirname,'..');
const storage=obj=>({get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,obj[k]])),set:async v=>Object.assign(obj,v),remove:async k=>{delete obj[k]}});
const session={},local={},removed=[],alarms=[],handlers={};
let locked=true;
const tabs={22:{id:22,url:'https://study.hunet.co.kr/Study/WMain.aspx?courseCd=C2&chapterNo=05'}};
const chrome={
 storage:{session:storage(session),local:storage(local)},
 tabs:{get:async id=>{if(!tabs[id]) throw Error('not found');return tabs[id]},remove:async id=>{if(locked) throw Error('browser dialog open');removed.push(id);delete tabs[id]},query:async()=>[],sendMessage:async()=>({ok:true}),onCreated:{addListener(){}},onRemoved:{addListener(){}}},
 alarms:{create:async(n,opts)=>alarms.push({name:n,...opts}),clear:async()=>{},onAlarm:{addListener(fn){handlers.onAlarm=fn}}},
 action:{setBadgeText:async()=>{}},notifications:{create:async()=>{}},
 runtime:{getManifest:()=>({version:'0.2.9'}),onMessage:{addListener(fn){handlers.onMessage=fn}},onStartup:{addListener(){}}}
};
const ctx=vm.createContext({URL,Date,Intl,console,chrome,setTimeout,clearTimeout});ctx.globalThis=ctx;
ctx.importScripts=(...names)=>names.forEach(n=>vm.runInContext(fs.readFileSync(path.join(dir,n),'utf8'),ctx,{filename:n}));
vm.runInContext(fs.readFileSync(path.join(dir,'background.js'),'utf8'),ctx,{filename:'background.js'});
const pause=()=>new Promise(resolve=>setTimeout(resolve,20));
(async()=>{
 await ctx.closeQuotaPlayer(22);
 assert.equal(alarms.length,1);
 assert.equal(alarms[0].name,'lesson-quota-close-22');
 assert.ok(session.lessonTimerPendingQuotaClose[22]);
 locked=false;
 handlers.onAlarm({name:'lesson-quota-close-22'});
 await pause();
 assert.deepEqual(removed,[22]);
 assert.equal(Object.keys(session.lessonTimerPendingQuotaClose).length,0);
 // Tab navigated to a different lesson before the retry: never close it.
 tabs[24]={id:24,url:'https://study.hunet.co.kr/Study/WMain.aspx?courseCd=C2&chapterNo=05'};
 locked=true;
 await ctx.closeQuotaPlayer(24);
 tabs[24].url='https://smartlearning.hunet.co.kr/Home/Index_9242.aspx';
 locked=false;
 handlers.onAlarm({name:'lesson-quota-close-24'});
 await pause();
 assert.equal(tabs[24].id,24);
 assert.ok(!removed.includes(24));
 console.log('Quota close retry tests passed: retry after dialog, list/home safety.');
})().catch(err=>{console.error(err);process.exitCode=1});
