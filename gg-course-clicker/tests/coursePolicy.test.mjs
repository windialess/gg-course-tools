import test from 'node:test';
import assert from 'node:assert/strict';
import { QUOTA_NOTICE, isQuotaNotice, eligibleCourses, koreaDate, courseTitleMatches } from '../coursePolicy.js';

test('automatic selection excludes microlearning and unknown categories', () => {
  const courses = [
    {name:'일반', progress:0, hasStudyButton:true, categoryKnown:true, isMicrolearning:false},
    {name:'짧은 수업', progress:30, hasStudyButton:true, categoryKnown:true, isMicrolearning:true},
    {name:'구분 없음', progress:0, hasStudyButton:true, categoryKnown:false, isMicrolearning:false}
  ];
  assert.deepEqual(eligibleCourses(courses, true).map(c => c.name), ['일반']);
});

test('only the supplied daily-limit notice matches; titles must bind to the same course', () => {
  assert.equal(isQuotaNotice(QUOTA_NOTICE), true);
  assert.equal(isQuotaNotice(`\n ${QUOTA_NOTICE}\n`), true);
  for (const message of ['로그인이 필요합니다.', '일일 한도 초과', '이동하시겠습니까?', `${QUOTA_NOTICE} 다른 안내`]) {
    assert.equal(isQuotaNotice(message), false);
  }
  assert.equal(courseTitleMatches('리더십', '리더십 (2026 - 1)'), true);
  assert.equal(courseTitleMatches('다른 리더십', '리더십 (2026 - 1)'), false);
  assert.equal(courseTitleMatches('', '리더십 (2026 - 1)'), false);
  assert.equal(courseTitleMatches('박문각 공인중개사 2차 - 문제풀이 - 부동산중개사법 및 중개실무',
    '2026 박문각 공인중개사 2차 - 문제풀이 - 부동산중개사법 및 중개실무 (2026 - 13)'), true);
  assert.equal(courseTitleMatches('박문각 공인중개사', '2026 박문각 공인중개사 (2025 - 13)'), false);
  assert.equal(courseTitleMatches('2025 박문각 공인중개사', '2026 박문각 공인중개사 (2026 - 13)'), false);
  assert.equal(courseTitleMatches('박문각 공인중개사', '2026 박문각 공인중개사'), false);
});

test('partial-first queue excludes only confirmed same-day courses and restores next day', () => {
  const courses = [
    { name:'새 강좌', progress:0, hasStudyButton:true },
    { name:'진행 A', progress:30, hasStudyButton:true },
    { name:'진행 B', progress:31, hasStudyButton:true },
    { name:'완료', progress:100, hasStudyButton:true },
    { name:'버튼 없음', progress:40, hasStudyButton:false }
  ];
  const exclusions = [{ name:'진행 A', date:'2026-11-06' }];
  const names = xs => xs.map(x => x.name);
  assert.deepEqual(names(eligibleCourses(courses, false, exclusions, '2026-11-06')), ['새 강좌']);
  assert.deepEqual(names(eligibleCourses(courses, true, exclusions, '2026-11-06')), ['진행 B','새 강좌']);
  assert.deepEqual(names(eligibleCourses(courses, true, exclusions, '2026-11-07')), ['진행 A','진행 B','새 강좌']);
  assert.equal(koreaDate(Date.parse('2026-11-06T14:59:59Z')), '2026-11-06');
  assert.equal(koreaDate(Date.parse('2026-11-06T15:00:00Z')), '2026-11-07');
});
