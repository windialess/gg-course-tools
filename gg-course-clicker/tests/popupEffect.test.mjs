import test from 'node:test';
import assert from 'node:assert/strict';
import { detectTabEffect } from '../popupEffect.js';

test('new popup tab detected without exposing its url', () => {
  const before = [{id: 1, url:'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy'}];
  const after = [...before, {id:2, url:'https://edu.gg.go.kr/front/learning/?secret=123'}];
  assert.deepEqual(detectTabEffect(before, after, 1), {changed:true, kind:'new_tab'});
});

test('unrelated new tabs cannot count as a successful study click', () => {
  const before = [{id:1, url:'https://edu.gg.go.kr/a'}];
  assert.deepEqual(detectTabEffect(before, [...before, {id:8, url:'https://example.org/'}], 1), {changed:false, kind:'none'});
  assert.deepEqual(detectTabEffect(before, [...before, {id:9, url:'about:blank', openerTabId:1}], 1), {changed:true, kind:'new_tab'});
});

test('existing first popup navigated detected', () => {
  const before = [{id:1, url:'https://edu.gg.go.kr/a'}, {id:2, url:'https://study.hunet.co.kr/Study/start'}];
  const after = [{id:1, url:'https://edu.gg.go.kr/a'}, {id:2, url:'https://study.hunet.co.kr/Study/next'}];
  assert.deepEqual(detectTabEffect(before, after, 1), {changed:true, kind:'existing_tab_navigated'});
});

test('no changed tabs is unconfirmed; toolbar popup ignored', () => {
  const before = [{id:1, url:'https://edu.gg.go.kr/a'}];
  const after = [...before, {id:3, url:'chrome-extension://extension/popup.html'}];
  assert.deepEqual(detectTabEffect(before, after, 1), {changed:false, kind:'none'});
});
