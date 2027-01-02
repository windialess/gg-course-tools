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
