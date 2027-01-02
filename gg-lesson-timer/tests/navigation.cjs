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
