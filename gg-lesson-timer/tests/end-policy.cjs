const test=require('node:test');
const assert=require('node:assert/strict');
require('../end-policy.js');
test('clock policy does not treat retry or credit timers as lesson deadlines',()=>{
  const dueAt=EndPolicy.deadline(1000,300);
  assert.equal(dueAt,311000);
  for(const phase of ['opening','cleaning','verifying','stopped','done'])
    assert.equal(EndPolicy.decide({phase,dueAt},dueAt),'inactive');
  const s={phase:'waiting',dueAt,mode:'timer'};
  assert.equal(EndPolicy.decide(s,dueAt-1),'wait');
  assert.equal(EndPolicy.decide(s,dueAt),'deadline');
  assert.equal(EndPolicy.decide({...s,creditUntil:1},dueAt),'inactive');
  assert.equal(EndPolicy.cleanupAt(s,{deadline:dueAt-1000}),341000);
});

require('../mode-settings.js');
test('options persist, malformed mode defaults to playback and failed saves reject',async()=>{
  const data={};
  const area={get:async()=>data,set:async entry=>Object.assign(data,entry)};
  assert.equal(await LessonMode.read(area),'playback');
  data.lessonMode='other';
  assert.equal(await LessonMode.read(area),'playback');
  await LessonMode.save('timer',area);
  assert.equal(await LessonMode.read(area),'timer');
  await assert.rejects(LessonMode.save('unknown',area));
  await assert.rejects(LessonMode.save('playback',{set:async()=>{throw Error('storage');}}));
  assert.equal(await LessonMode.read(area),'timer');
});
test('only a confirmed final segment is eligible for playback closure',()=>{
  for(const status of ['playing','paused','buffering','unknown','error'])
    assert.equal(EndPolicy.playback({status,final:true}),'wait');
  assert.equal(EndPolicy.playback({status:'ended'}),'recheck');
  assert.equal(EndPolicy.playback({status:'ended',final:true}),'playback-ended');
});
