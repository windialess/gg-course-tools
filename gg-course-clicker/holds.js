// Site requirements and transient failures are tracked separately.
export const labels={exam:'시험·평가',survey:'설문',credit:'진도 반영',retry:'강의창 확인',video:'영상 연결',unsupported:'화면 확인',quota:'일일 한도',done:'완료 확인'};
export const released=flow=>Object.hasOwn(labels,flow);
export function retryDelay(kind,attempts) {
  const minimum=({credit:30,retry:180,video:300,unsupported:3600,done:30})[kind]??180;
  return Math.max(minimum,attempts>=3?1800:0)*1000;
}
export function reconcileHolds(state,courses) {
  state.requiredTasks=state.requiredTasks.filter(t=>{
    const rows=courses.filter(c=>c.name===t.name);
    return rows.length!==1 || rows[0].required===t.kind ||
      (rows[0].progress===t.progress && rows[0].required===t.listSignal);
  });
  for (const c of courses) {
    if (!['survey','exam'].includes(c.required)) continue;
    holdTask(state,c,c.required);
  }
  state.retryQueue=state.retryQueue.filter(t=>!courses.some(c=>c.name===t.name && c.progress===100));
}
export function holdTask(state,course,kind) {
  const {name,progress,required:listSignal}=course;
  state.requiredTasks=[...state.requiredTasks.filter(t=>t.name!==name||t.kind!==kind),
    {name,progress,kind,listSignal}].slice(-150);
}
