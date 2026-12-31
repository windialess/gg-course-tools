// Site requirements and transient failures are tracked separately.
export const labels={skipped:'현재 작업 중지',exam:'시험·평가',survey:'설문',credit:'진도 반영',retry:'강의창 확인',video:'영상 연결',unsupported:'화면 확인',quota:'일일 한도',done:'완료 확인'};
export const released=flow=>Object.hasOwn(labels,flow);
export function retryDelay(kind,attempts) {
  const minimum=({skipped:120,credit:30,retry:60,video:90,unsupported:180,done:30})[kind]??180;
  return Math.max(minimum,attempts>=3?600:0)*1000;
}
export function reconcileHolds(state,courses) {
  if (state.deferredCourses) state.deferredCourses=state.deferredCourses.filter(t=>
    t.reason!=='missing_from_current_list' || !courses.some(c=>c.name===t.name));
  state.requiredTasks=state.requiredTasks.filter(t=>{
    const rows=courses.filter(c=>c.name===t.name);
    return rows.length!==1 || rows[0].required===t.kind ||
      (rows[0].progress===t.progress && rows[0].required===t.listSignal);
  });
  for (const c of courses) {
    if (!['survey','exam'].includes(c.required)) continue;
    holdTask(state,c,c.required);
  }
  state.retryQueue=state.retryQueue.filter(t=>!courses.some(c=>c.name===t.name && (c.progress===100 || (Number.isFinite(t.progress) && c.progress>t.progress))));
}
export function holdTask(state,course,kind) {
  const {name,progress,required:listSignal}=course;
  state.requiredTasks=[...state.requiredTasks.filter(t=>t.name!==name||t.kind!==kind),
    {name,progress,kind,listSignal}].slice(-150);
}

// Reset the failure streak on actual progress, a new chapter or a new cause.
// Repeated unchanged attempts cool down for up to fifteen minutes.
export function queueRetry(state, name, kind, reason, now, minimum=0) {
  const previous=state.retryQueue.find(t=>t.name===name);
  const evidence=state.handoff?.attempt===state.activeCourse?.clickedAt ? state.handoff : null;
  const progress=evidence?.progress ?? state.activeCourse?.startProgress ?? null;
  const chapter=evidence?.chapter ?? null;
  const same=previous && previous.reason===reason && previous.progress===progress && previous.chapter===chapter;
  const attempts=same?previous.attempts+1:1;
  const delay=Math.max(minimum,retryDelay(kind,attempts),attempts>=5?900000:0);
  state.retryQueue=[...state.retryQueue.filter(t=>t.name!==name),
    {name,attempts,progress,chapter,reason,notBefore:now+delay}].slice(-100);
}
