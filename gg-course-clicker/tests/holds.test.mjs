import test from 'node:test';
import assert from 'node:assert/strict';
import {holdTask,reconcileHolds,retryDelay} from '../holds.js';
import {postLessonKind,isTrackedClassroom} from '../matcher.js';

test('a pending survey survives unchanged progress until status changes',()=>{
  const state={requiredTasks:[],retryQueue:[]};
  const course={name:'A',progress:45};
  holdTask(state,course,'survey');
  reconcileHolds(state,[course]);
  assert.equal(state.requiredTasks.length,1);
  reconcileHolds(state,[{...course,progress:55}]);
  assert.equal(state.requiredTasks.length,0);
  reconcileHolds(state,[{...course,required:'exam',progress:100}]);
  assert.equal(state.requiredTasks[0].kind,'exam');
  reconcileHolds(state,[{...course,progress:100}]);
  assert.equal(state.requiredTasks.length,0);
});
test('time-based holds apply increasing delays without permanent blocking',()=>{
  for(const [key,seconds] of Object.entries({credit:30,retry:180,video:300,unsupported:3600})) {
    assert.equal(retryDelay(key,1),seconds*1000);
    assert.equal(retryDelay(key,3),Math.max(seconds,1800)*1000);
  }
});
test('post-lesson pages release a tracked tab, but an actual portal player still blocks',()=>{
  const url='https://edu.gg.go.kr/front/exam/start.do';
  assert.equal(postLessonKind(url),'exam_form');
  assert.equal(isTrackedClassroom({id:3,url},new Set([3])),false);
  assert.equal(isTrackedClassroom({id:9,url:'https://edu.gg.go.kr/study/player.do'},new Set()),true);
  assert.equal(postLessonKind('https://example.org/front/exam/start.do'),null);
});
