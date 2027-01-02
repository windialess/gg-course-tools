const test=require('node:test'),assert=require('node:assert/strict');
require('../navigation-detector.js');require('../diagnostics.js');
const url='https://smartlearning.hunet.co.kr/LearningModule?secret';
function button(text='다음',attrs={}) {
 return {textContent:text,getClientRects:()=>[1],getAttribute:k=>attrs[k],click:()=>assert.fail('read-only')};
}
function scan(buttons,markers=[],dialogs=[],href=url){
 return NavigationDetector.scan(null,{querySelectorAll:q=>q.startsWith('button')?buttons:q.startsWith('dialog')?dialogs:markers},href).facts;
}
test('A05 LearningModule navigation is read-only and disabled, enabled and ambiguous are distinct',()=>{
 const el=button();el.disabled=true;assert.equal(scan([el]).kind,'disabled');
 el.disabled=false;assert.equal(scan([el]).kind,'next');
 assert.equal(scan([el,button()]).kind,'ambiguous');
 assert.equal(scan([button()],[],[],'https://edu.gg.go.kr/study/player.do').kind,'ambiguous');
 assert.equal(scan([button()]).kind,'ambiguous');
 assert.equal(scan([button('',{'aria-label':'다음 페이지','data-action':'next-page'})]).kind,'next');
});
test('A05 excludes assessments, links, other lessons and protected dialog pages',()=>{
 for(const el of [button('다음 차시'),button('다음',{title:'시험 제출'}),button('다음',{href:'https://example.org'}),button('다음',{type:'submit'})])
   assert.notEqual(scan([el]).kind,'next');
 assert.equal(scan([button()],[],[button('private')]).kind,'protected');
});
test('A06 page evidence and privacy filter',()=>{
 const next=button();next.disabled=true;
 assert.equal(scan([next],[button('2 / 2')]).kind,'last');
 assert.equal(scan([],[button('1 / 2')]).kind,'more');
 const summary=LessonDiag.navigation({...scan([next]),label:'secret',id:99});
 assert.equal(summary.profile,'learning-module');
 assert.doesNotMatch(JSON.stringify(summary),/secret|99/);
});
test('A08 footer evidence uses the matching frame, excludes other providers, seeks and unrelated actions',()=>{
 const el=button();
 const top={querySelectorAll:q=>q.startsWith('button')?[el]:[]};
 const frame={ownerDocument:top,getBoundingClientRect:()=>({left:20,top:5,width:700,height:330})};
 const nested={defaultView:{frameElement:frame},querySelectorAll:()=>[]};
 const video={tagName:'VIDEO',ownerDocument:nested,played:{length:1},ended:true,currentTime:291,duration:291};
 Object.assign(el,{ownerDocument:top,getBoundingClientRect:()=>({left:425,top:460,width:70,height:38})});
 const read=(href=url)=>NavigationDetector.scan(video,top,href).facts;
 assert.equal(read().kind,'next');assert.equal(read().footer,true);
 assert.equal(read('https://study.hunet.co.kr/Study/Main.aspx').kind,'ambiguous');
 assert.equal(read('https://edu.gg.go.kr/study/player.do').kind,'ambiguous');
 video.seeking=true;assert.equal(read().kind,'ambiguous');
 video.seeking=false;video.played.length=0;assert.equal(read().kind,'ambiguous');
 video.played.length=1;el.textContent='다음 차시';assert.notEqual(read().kind,'next');
 el.textContent='다음';nested.defaultView.frameElement=null;assert.equal(read().kind,'ambiguous');
});
