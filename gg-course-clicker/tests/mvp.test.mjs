import test from 'node:test';
import assert from 'node:assert/strict';
import { isClassroomUrl, isListUrl } from '../matcher.js';
import { inspectListDocument } from '../listPage.js';

test('variable course query strings do not affect second-popup recognition', () => {
  const one = 'https://study.hunet.co.kr/Study/WMain.aspx?courseCd=ABC123&chapterNo=0106&userId=private';
  const two = 'https://study.hunet.co.kr/Study/Main.aspx?courseCd=DEF321&chapterNo=0101&progressYN=Y';
  assert.equal(isClassroomUrl(one), true);
  assert.equal(isClassroomUrl(two), true);
  assert.equal(isClassroomUrl('https://study.hunet.co.kr/Study/Other.aspx'), true);
  assert.equal(isClassroomUrl('https://fake-study.hunet.co.kr/Study/Main.aspx'), false);
  assert.equal(isClassroomUrl('https://study.hunet.co.kr.evil.test/Study/Main.aspx'), false);
  assert.equal(isClassroomUrl('javascript:alert(1)'), false);
  assert.equal(isListUrl('https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy'), true);
  assert.equal(isListUrl('https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=abc'), false);
});

function element(tagName, textContent, children = []) {
  return {
    tagName, textContent, innerText: textContent, children,
    getAttribute() { return null; },
    getClientRects() { return [1]; },
    querySelectorAll() { return []; },
    click() { this.clicks = (this.clicks || 0) + 1; }
  };
}
function setup(rows) {
  const head = element('TR', '');
  const names = ['구분', '과정정보', '과정명', '학습기간', '인정시간', '학습현황', '학습하기', '취소'];
  const ths = names.map(name => element('TH', name));
  head.querySelectorAll = selector => selector === 'th' ? ths : [];
  const trs = [head];
  const controls = [];
  for (const [name, percent, category = '사이버'] of rows) {
    const tr = element('TR', '');
    tr.children = names.map((_, i) => element('TD', i === 0 ? category : i === 2 ? name : i === 5 ? percent : ''));
    const button = element('A', '학습하기');
    tr.children[6].querySelectorAll = selector => selector.includes('button') ? [button] : [];
    controls.push(button);
    button.categoryCell = tr.children[0];
    trs.push(tr);
  }
  const table = { querySelectorAll(selector) { return selector === 'tr' ? trs : []; } };
  globalThis.document = { URL: 'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy', querySelectorAll(selector) { return selector === 'table' ? [table] : []; } };
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  return controls;
}

test('preview reads courses and never clicks buttons', () => {
  const controls = setup([['포토샵 학습', '0%'], ['리더십 학습', '21%']]);
  const r = inspectListDocument('preview');
  assert.equal(r.matchedRows, 2);
  assert.deepEqual(r.courses.map(c => c.progress), [0, 21]);
  assert.equal(controls[0].clicks || 0, 0);
});

test('category determines exclusion and is rechecked immediately before clicking', () => {
  const controls = setup([['일반 이름', '0%', '마이크로 러닝'], ['마이크로러닝이란?', '0%', '사이버'], ['분류 미확인', '0%', '']]);
  const courses = inspectListDocument('preview').courses;
  assert.equal(courses[0].isMicrolearning, true);
  assert.equal(courses[1].isMicrolearning, false);
  assert.equal(courses[2].categoryKnown, false);
  assert.equal(inspectListDocument('click', '일반 이름').ok, false);
  assert.equal(inspectListDocument('click', '분류 미확인').ok, false);
  assert.equal(inspectListDocument('click', '마이크로러닝이란?').clicked, true);
  controls[1].categoryCell.innerText = '마이크로러닝';
  assert.equal(inspectListDocument('click', '마이크로러닝이란?').ok, false);
  assert.equal(controls[1].clicks, 1);
});

test('click targets only one exact 0 percent course', () => {
  const controls = setup([['포토샵 학습', '0%'], ['리더십 학습', '21%']]);
  const result = inspectListDocument('click', '포토샵 학습');
  assert.equal(result.clicked, true);
  assert.equal(controls[0].clicks, 1);
  assert.equal(controls[1].clicks || 0, 0);
  const reject = inspectListDocument('click', '리더십 학습');
  assert.equal(reject.ok, false);
  assert.equal(controls[1].clicks || 0, 0);
});

test('duplicate course names are ambiguous and never clicked', () => {
  const controls = setup([['같은 강좌', '0%'], ['같은 강좌', '0%']]);
  const r = inspectListDocument('click', '같은 강좌');
  assert.equal(r.ok, false);
  assert.equal(controls[0].clicks || 0, 0);
  assert.equal(controls[1].clicks || 0, 0);
});

test('resume clicks the exact partial progress and rejects changed or completed progress', () => {
  const controls = setup([['중간 강좌', '31%'], ['완료 강좌', '100%']]);
  assert.equal(inspectListDocument('click', '중간 강좌', 31).clicked, true);
  assert.equal(controls[0].clicks, 1);
  assert.equal(inspectListDocument('click', '중간 강좌', 30).ok, false);
  assert.equal(inspectListDocument('click', '완료 강좌', 100).ok, false);
  assert.equal(controls[0].clicks, 1);
  assert.equal(controls[1].clicks || 0, 0);
});

test('ordinary assessment controls do not block a lesson, mandatory status is rechecked on click',()=>{
  const [button]=setup([['시험과 설문 응시 필수 이해하기','0%']]);
  const row=document.querySelectorAll('table')[0].querySelectorAll('tr')[1];
  row.children[4].innerText='평가하기 설문하기 시험 응시 후기 작성';
  assert.equal(inspectListDocument('preview').courses[0].required,undefined);
  row.children[4].innerText='시험 응시 필수';
  assert.equal(inspectListDocument('preview').courses[0].required,'exam');
  assert.equal(inspectListDocument('click','시험과 설문 응시 필수 이해하기').ok,false);
  row.children[4].innerText='설문 참여 필요';
  assert.equal(inspectListDocument('preview').courses[0].required,'survey');
  assert.equal(button.clicks,undefined);
});
