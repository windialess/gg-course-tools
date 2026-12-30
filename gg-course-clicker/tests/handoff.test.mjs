import test from 'node:test';
import assert from 'node:assert/strict';
import {mustWait,observeHandoff,waitMessage} from '../handoff.js';
import {readHomeFlow} from '../courseHome.js';

const read=Function('document','return ('+readHomeFlow.toString()+')("강좌 A")');
function probe(data) {
  return read({URL:'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx',
    title:'강좌 A',body:{innerText:'현재 진도율 : 100%'},getElementById:()=>({dataset:data})});
}
test('old timer compatibility and stale handoffs never open a transition gap',()=>{
  assert.ok(mustWait(probe({ggFlow:'running'}).flow));
  for (const ggStage of ['transitioning','cleaning','finishing','verifying','cleanup_blocked']) {
    const current={ggFlow:'running',ggStage,ggRun:crypto.randomUUID(),ggUpdated:String(Date.now())};
    assert.equal(probe(current).flow,ggStage);
    assert.ok(mustWait(ggStage));
    assert.equal(probe({...current,ggUpdated:'1'}).flow,'stale');
    assert.ok(mustWait('stale'));
  }
  assert.equal(probe({ggFlow:'running',ggStage:'done'}).flow,'running');
  assert.equal(probe({ggFlow:'done',ggRun:'private-text'}).run,null);
});
test('the report cannot promote another home, and repeated identical waits are counted',()=>{
  const state={activeCourse:{name:'강좌 A',clickedAt:100,homeId:1}};
  const snapshot={flows:new Map([[2,probe({ggFlow:'done'})]]),classrooms:[3]};
  observeHandoff(state,snapshot,[],1000);
  assert.equal(state.handoff.progress,null);
  snapshot.flows.set(1,probe({ggFlow:'done'}));
  observeHandoff(state,snapshot,[],2000);
  observeHandoff(state,snapshot,[],3000);
  assert.equal(state.handoff.since,2000);
  assert.equal(state.handoff.checks,2);
  assert.match(waitMessage(snapshot,state.handoff),/100%/);
  assert.equal(state.activeCourse.name,'강좌 A');
});
