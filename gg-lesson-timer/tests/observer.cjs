const test=require('node:test'),assert=require('node:assert/strict');
require('../playback-observer.js');
const probe=PlaybackObserver.inspect;
test('pause, loading and an unplayed seek are not playback completion',()=>{
 const m={currentTime:5,duration:10,paused:true,readyState:4,currentSrc:'private-url'};
 assert.equal(probe(m).status,'paused');
 m.paused=false;m.readyState=2;assert.equal(probe(m).status,'buffering');
 m.readyState=4;assert.equal(probe(m).status,'playing');
 m.ended=true;m.currentTime=10;assert.notEqual(probe(m).status,'ended');
 m.played={length:1};const end=probe(m);assert.equal(end.status,'ended');
 assert.doesNotMatch(JSON.stringify(end),/private/);
 m.currentSrc='changed';assert.notEqual(probe(m).mediaId,end.mediaId);
 m.error={};assert.equal(probe(m).status,'error');
});
test('playlist needs one selected item and recognizes the last one',()=>{
 let n=0;const items=[0,1].map(i=>({matches:()=>n===i}));
 const m={ownerDocument:{querySelectorAll:()=>[{querySelectorAll:()=>items}]}};
 assert.equal(probe(m).segment,'more');n=1;assert.equal(probe(m).segment,'last');
 n=-1;assert.equal(probe(m).segment,'unknown');
});
test('hidden queued media without a selected last item is ambiguous',()=>{
 const m={ownerDocument:{querySelectorAll:sel=>sel==='video, audio'?[{},{}]:[]}};
 assert.equal(probe(m).segment,'unknown');
});
