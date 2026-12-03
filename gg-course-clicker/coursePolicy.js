export const QUOTA_NOTICE = '금일 학습할 수 있는 제한을 넘었으므로 진도체크가 되지 않습니다.';

export function isQuotaNotice(message) {
  return typeof message === 'string' && message.replace(/\s+/g, ' ').trim() === QUOTA_NOTICE;
}

export function courseTitleMatches(title, courseName) {
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  const fullName = clean(courseName);
  const cohort = fullName.match(/\s*\((\d{4})\s*-\s*\d+\)$/);
  const name = cohort ? fullName.slice(0, cohort.index).trim() : fullName;
  const caption = clean(title).replace(/ - (?:Google )?Chrome$/, '').trim();
  if (name && caption === name) return true;
  // The player may omit the listing's leading year (e.g. 2026 박문각…).
  const datedName = name.match(/^(20\d{2})\s+(.+)$/);
  return Boolean(datedName && cohort && datedName[1] === cohort[1] && caption === datedName[2]);
}

export function koreaDate(timestamp = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(timestamp));
  const pick = type => parts.find(p => p.type === type).value;
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

export function eligibleCourses(courses, resumeIncomplete, exclusions = [], day = koreaDate()) {
  const skipped = new Set(exclusions.filter(x => x.date === day).map(x => x.name));
  const eligible = courses.filter(c => Number.isInteger(c.progress) && c.progress >= 0 && c.progress < 100 &&
    c.hasStudyButton && c.categoryKnown !== false && !c.isMicrolearning && !skipped.has(c.name) && (resumeIncomplete || c.progress === 0));
  // Stable order within each group: partial courses first, then untouched ones.
  return resumeIncomplete ? [
    ...eligible.filter(c => c.progress > 0), ...eligible.filter(c => c.progress === 0)
  ] : eligible;
}
