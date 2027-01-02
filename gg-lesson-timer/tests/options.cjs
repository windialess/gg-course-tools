const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
test('options are separate, the popup keeps actions, both manifest names are updated',()=>{
 const timer=JSON.parse(read('manifest.json')), manager=JSON.parse(read('../gg-course-clicker/manifest.json'));
 assert.equal(timer.name,'GG 차시 도우미');assert.equal(manager.name,'GG 학습 매니저');
 assert.equal(timer.options_page,'options.html');
 const html=read(timer.options_page);
 assert.equal((html.match(/type="radio"/g)||[]).length,2);
 for(const file of ['popup.html','home.js','../gg-course-clicker/popup.html'])
   assert.doesNotMatch(read(file),/name="mode"|options\.html/);
 for (const [,id] of read('popup.js').matchAll(/querySelector\('#([a-z-]+)'\)/g))
   assert.ok(read('popup.html').includes('id="'+id+'"'));
});
test('options handle first load, failed save, saved selection, relaunch and changes from another page',async()=>{
 const data={};let fail=true;
 async function open() {
   let change,sync;
   const radios=['playback','timer'].map(value=>({value,checked:false}));
   const result={},group={disabled:true,querySelectorAll:()=>radios,addEventListener:(k,fn)=>change=fn};
   const ctx=vm.createContext({document:{querySelector:k=>k==='fieldset'?group:result},chrome:{storage:{
     local:{get:async()=>data,set:async patch=>{if(fail) throw Error();Object.assign(data,patch);}},
     onChanged:{addListener:fn=>sync=fn}}}});
   for(const script of ['mode-settings.js','options.js']) vm.runInContext(read(script),ctx);
   await new Promise(r=>setImmediate(r));
   return {radios,group,result,sync,select:()=>change({target:{checked:true,value:'timer'}})};
 }
 const a=await open();assert.ok(a.radios[0].checked);assert.equal(a.group.disabled,false);
 await a.select();assert.ok(a.radios[0].checked);assert.match(a.result.textContent,/못했습니다/);
 fail=false;await a.select();assert.ok(a.radios[1].checked);assert.equal(data.lessonMode,'timer');
 const b=await open();assert.ok(b.radios[1].checked);
 b.sync({lessonMode:{newValue:'playback'}},'local');assert.ok(b.radios[0].checked);
});
test('playback status never invents a countdown or a duration',()=>{
 require('../core.js');
 const s={phase:'waiting',mode:'playback',index:0,queue:[{number:2}],dueAt:null};
 assert.match(LessonCore.describe(s),/재생 상태 확인 중/);
 s.observation={status:'playing',currentTime:272,duration:500};
 assert.match(LessonCore.describe(s),/4:32 \/ 8:20/);
 s.observation={status:'paused'};assert.match(LessonCore.describe(s),/일시정지/);
 assert.doesNotMatch(LessonCore.describe(s),/NaN|남은 시간|닫기까지/);
});
test('A01 muted startup is opt-in and storage failure restores the checkbox',async()=>{
 const data={},mute={addEventListener:(k,fn)=>mute.change=fn},group={querySelectorAll:()=>[],addEventListener(){}};
 const ctx=vm.createContext({document:{querySelector:k=>k==='fieldset'?group:k==='#muted-start'?mute:{}},chrome:{storage:{
   local:{get:async()=>data,set:async patch=>{if(data.fail)throw Error();Object.assign(data,patch);}},
   onChanged:{addListener(){}}}}});
 for(const script of ['mode-settings.js','options.js']) vm.runInContext(read(script),ctx);
 await new Promise(r=>setImmediate(r));assert.equal(mute.checked,false);
 mute.checked=true;await mute.change();assert.equal(data.allowMutedStart,true);
 data.fail=true;mute.checked=false;await mute.change();assert.equal(mute.checked,true);
});
