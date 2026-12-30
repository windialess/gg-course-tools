const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const homeUrl = 'https://smartlearning.hunet.co.kr/Home/Index_9242.aspx';
const ctx = vm.createContext({ URL, Date, Intl });
for (const file of ['player-url.js','core.js']) {
  vm.runInContext(readFileSync(join(__dirname, '..', file), 'utf8'), ctx);
}

function courseRow({ number, time, actions, legacy = false }) {
  const textContent = `${number}차시 예시 학습기준시간: ${time}`;
  return {
    textContent,
    getAttribute: key => key === 'data-lesson-number' && !legacy ? String(number) : null,
    hasAttribute: key => key === 'data-lesson-number' && !legacy,
    contains: () => false,
    querySelector(selector) {
      if (selector === '.htit, [data-chapter-label]' && legacy) return { textContent: `${number}차시` };
      if (selector === '.tit, [data-lesson-title]') return { textContent: '예시' };
      return null;
    },
    querySelectorAll: selector => selector.startsWith('.desc')
      ? [{ textContent: `학습기준시간: ${time}` }]
      : actions
  };
}

const action = ({ href, onclick, target = '_blank' }) => {
  const attributes = { href, onclick, target };
  return { tagName:'A',textContent:'학습 하기',getAttribute:key=>attributes[key]||null };
};
const course = (rows, legacy = false) => ({
  title:'테스트 과정', URL:homeUrl, body:{textContent:''},
  querySelectorAll: selector => (selector === '.cyberList') === legacy ? rows : []
});

test('keeps the fingerprint of a known lesson layout', () => {
  const control=action({onclick:"fnStudyStart2('/Study/Main.aspx', '0101')"});
  const row=courseRow({number:1,time:'10분 30초',actions:[control],legacy:true});
  const controls=new Map();
  const data=ctx.LessonCore.scan(course([row],true),controls);
  assert.equal(data.fingerprint,JSON.stringify(['테스트 과정',[[1,'예시','0101',630,'/Study/Main.aspx']]]));
  assert.equal(controls.get(1),control);
});

test('recognizes a semantic row with a verified link and reports unknown rows separately', () => {
  const verified=action({href:'https://study.hunet.co.kr/LearningModule/watch?course_code=GOOD&chapter_number=0101'});
  const unknown=action({href:'https://example.test/Player?courseCode=GOOD&chapterNumber=0102'});
  const ambiguous=action({href:'https://study.hunet.co.kr/LearningModule/watch?courseCode=GOOD&chapterNumber=0103'});
  const data=ctx.LessonCore.scan(course([
    courseRow({number:1,time:'5 분',actions:[verified]}),
    courseRow({number:2,time:'5분',actions:[unknown]}),
    courseRow({number:3,time:'5분',actions:[ambiguous,ambiguous]})
  ]));
  assert.equal(data.rows[0].course,'GOOD');
  assert.equal(data.rows[0].seconds,300);
  assert.equal(data.rows[1].unsupported,true);
  assert.equal(data.rows[2].unsupported,true);
});

test('same-tab links do not move away from the course home', () => {
  const control=action({href:'https://study.hunet.co.kr/Player?courseCode=GOOD&chapterNo=0101',target:'_self'});
  const data=ctx.LessonCore.scan(course([courseRow({number:1,time:'5분',actions:[control]})]));
  assert.equal(data.rows[0].unsupported,true);
});
