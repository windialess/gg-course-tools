// Timer reports are advisory. A report can delay a launch, but cannot grant
// permission to close a window, credit a lesson or bypass the tab guards.
const waits = {
  transitioning:'다음 차시가 열리기를 기다립니다.',
  finishing:'마지막 차시 종료를 확인하고 있습니다.',
  cleaning:'차시 도우미가 이번 실행의 강의창을 정리하고 있습니다.',
  verifying:'과정 홈의 진도 반영을 기다립니다.',
  cleanup_blocked:'정리하지 못한 창이 있습니다. 저장 여부를 확인하고 남은 강의창을 닫아 주세요.',
  stale:'차시 도우미 연결이 끊겼습니다. 현재 강의창을 확인한 후 과정 홈을 다시 열어 주세요.',
  stopped:'직접 중지한 과정입니다. 과정 홈에서 수동 시작하거나 해당 홈을 닫아 주세요.'
};
export const mustWait = flow => Object.hasOwn(waits,flow) ||
  ['running','checking','ready','login'].includes(flow);

export function observeHandoff(state, snapshot, courses, now) {
  const active=state.activeCourse;
  if (!active) return;
  const rows=courses.filter(c=>c.name===active.name);
  const candidates=[...snapshot.flows].filter(([id,v])=>
    active.homeId!=null ? id===active.homeId : v.matches);
  const info=candidates.length===1?candidates[0][1]:null;
  const list=rows.length===1?rows[0].progress:null;
  const home=info?.matches ? info.progress : null;
  const progress=home===100 || list===100?100:home??list;
  const previous=state.handoff;
  const flow=info?.flow || 'unknown';
  const count=snapshot.classrooms.length;
  const same=previous?.attempt===active.clickedAt && previous.run===info?.run &&
    previous.chapter===info?.chapter && previous.progress===progress &&
    previous.flow===flow && previous.classrooms===count;
  state.handoff={homeId:candidates.length===1?candidates[0][0]:null,attempt:active.clickedAt,at:now,flow,progress,list,home,classrooms:count,
    run:info?.run,chapter:info?.chapter,updated:info?.updated,remaining:info?.remaining,
    since:same?previous.since:now,checks:same?previous.checks+1:1};
}

export function waitMessage(snapshot, handoff) {
  const waiting=[...snapshot.flows.values()].find(v=>Object.hasOwn(waits,v.flow));
  const n=snapshot.classrooms.length;
  const progress=handoff?.progress===100?'진도율 100% 확인. ':'';
  const windows=n?'열린 강의창 '+n+'개. ':'';
  if (waiting) return progress+windows+waits[waiting.flow];
  if (n && progress && handoff.checks>=3) return progress+windows+'같은 상태가 반복됩니다. 남아 있는 다른 강의창과 과정 홈의 정리 결과를 확인해 주세요.';
  if (n && progress) return progress+windows+'이전 차시 또는 다른 강좌의 강의창인지 확인 중입니다. 자동 클릭을 보류합니다.';
  return null;
}
