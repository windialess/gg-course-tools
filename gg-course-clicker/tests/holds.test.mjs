import test from 'node:test';
import assert from 'node:assert/strict';
import {queueRetry,holdTask,reconcileHolds,retryDelay} from '../holds.js';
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
  for(const [key,seconds] of Object.entries({credit:30,retry:60,video:90,unsupported:180})) {
    assert.equal(retryDelay(key,1),seconds*1000);
    assert.equal(retryDelay(key,3),Math.max(seconds,600)*1000);
  }
});
test('post-lesson pages release a tracked tab, but an actual portal player still blocks',()=>{
  const url='https://edu.gg.go.kr/front/exam/start.do';
  assert.equal(postLessonKind(url),'exam_form');
  assert.equal(isTrackedClassroom({id:3,url},new Set([3])),false);
  assert.equal(isTrackedClassroom({id:9,url:'https://edu.gg.go.kr/study/player.do'},new Set()),true);
  assert.equal(postLessonKind('https://example.org/front/exam/start.do'),null);
});

test('a stuck course backs off independently, and progress resets its streak',()=>{
  const state={retryQueue:[],activeCourse:{name:'A',clickedAt:5},handoff:{attempt:5,progress:50,chapter:3}};
  for(let i=0;i<5;i++)queueRetry(state,'A','credit','진도 반영',100);
  assert.equal(state.retryQueue.length,1);
  assert.equal(state.retryQueue[0].notBefore,100+1800000);
  state.handoff.progress=55;
  queueRetry(state,'A','credit','진도 반영',200);
  assert.equal(state.retryQueue[0].attempts,1);
  assert.equal(state.retryQueue[0].notBefore,30200);
});

test('new list progress cancels a retry delay without releasing an unrelated course',()=>{
 const s={requiredTasks:[],retryQueue:[{name:'one',progress:25},{name:'two',progress:50}]};
 reconcileHolds(s,[{name:'one',progress:50},{name:'two',progress:50}]);
 assert.deepEqual(s.retryQueue.map(t=>t.name),['two']);
});
