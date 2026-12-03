import test from 'node:test';
import assert from 'node:assert/strict';

test('every manual/automatic scan reloads only the list; no 10-minute quiet wait; classroom blocks clicks', async () => {
  const listeners = {};
  const makeEvent = name => ({ addListener(fn) { listeners[name] = fn; } });
  const listUrl = 'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy';
  const classroomUrl = 'https://study.hunet.co.kr/Study/Main.aspx?courseCd=ONE&chapterNo=0103';
  const listTab = { id: 11, url: listUrl, status: 'complete' };
  let room = null;
  const firstPopups = [];
  let progressA = 0;
  const reloadCalls = [];
  const clickCalls = [];
  const previewCalls = [];
  const alarms = new Map();
  const data = { settings: { enabled: false, dryRun: true, intervalMinutes: 0.5, resumeIncomplete: false, resumePolicyVersion: 1 }, state: {} };
  globalThis.chrome = {
    contentSettings: {popups: {set: async () => {}, clear: async () => {}, get: async () => ({setting:'allow'})}},
    storage: { local: {
      async get(keys) { return Object.fromEntries(keys.map(k => [k, structuredClone(data[k])])); },
      async set(values) { for (const [k, v] of Object.entries(values)) data[k] = structuredClone(v); }
    } },
    alarms: {
      get: async n => alarms.get(n),
      clear: async n => alarms.delete(n),
      create: async (n, params) => { alarms.set(n, { ...params, scheduledTime: Date.now() + params.delayInMinutes * 60000 }); },
      onAlarm: makeEvent('onAlarm')
    },
    tabs: {
      query: async () => [listTab, ...(room ? [room] : []), ...firstPopups],
      get: async id => { if (id !== 11) throw new Error('unknown tab'); return listTab; },
      reload: async id => { reloadCalls.push(id); },
      onCreated: makeEvent('onCreated'),
      onUpdated: makeEvent('onUpdated'),
      onRemoved: makeEvent('onRemoved')
    },
    scripting: {
      executeScript: async ({ target, args }) => {
        assert.equal(target.tabId, 11, 'only list receives scripts');
        const [action, expectedName] = args;
        if (action === 'click') {
          clickCalls.push(expectedName);
          // Simulate a new first-level popup created by the site's click handler.
          firstPopups.push({id:100 + clickCalls.length, url:`https://edu.gg.go.kr/front/learning/?id=${clickCalls.length}`, status:'complete'});
          return [{ result: { ok: true, clicked: true } }];
        }
        previewCalls.push(Date.now());
        return [{ result: { ok: true, matchedRows: 2, courses: [
          { name: '강좌 A', progress: progressA, hasStudyButton: true },
          { name: '강좌 B', progress: 0, hasStudyButton: true }
        ] } }];
      }
    },
    runtime: {
      onInstalled: makeEvent('onInstalled'),
      onStartup: makeEvent('onStartup'),
      onMessage: makeEvent('onMessage')
    }
  };
  await import('../background.js');
  const send = async message => new Promise(resolve => { assert.equal(listeners.onMessage(message, {}, resolve), true); });
  const until = async condition => {
    for (let i = 0; i < 650; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('timed out waiting for alarm scan');
  };

  // Manual button ALWAYS refreshes the list and NEVER clicks.
  let response = await send({ type: 'PREVIEW' });
  assert.equal(response.ok, true);
  assert.equal(data.state.stage, 'PREVIEW');
  assert.deepEqual(reloadCalls, [11]);
  assert.equal(clickCalls.length, 0);
  assert.ok(data.state.lastListReloadAt);

  // When a second classroom exists, the list still refreshes but no click or script in classroom.
  room = { id: 22, url: classroomUrl, status: 'complete' };
  response = await send({ type: 'PREVIEW' });
  assert.equal(response.ok, true);
  assert.equal(data.state.stage, 'CLASSROOM_OPEN');
  assert.deepEqual(reloadCalls, [11, 11]);
  assert.equal(clickCalls.length, 0);

  // The interval button starts an automatic check without waiting for its alarm.
  room = null;
  response = await send({ type: 'SET_SETTINGS', enabled: true, dryRun: false, intervalMinutes: 0.5, startNow: true });
  assert.equal(response.ok, true);
  await until(() => data.state.stage === 'WAIT_CLASSROOM');
  assert.equal(clickCalls.length, 1, 'no 10-minute absence hold');
  assert.equal(clickCalls[0], '강좌 A');
  assert.deepEqual(reloadCalls, [11, 11, 11]);
  assert.ok(data.state.lastAutomaticCheckedAt);
  assert.equal(alarms.get('gg-classroom-monitor').periodInMinutes, 0.5);

  // Still 0%, cannot click second course or repeatedly click same course.
  const previousCheck = data.state.checkedAt;
  listeners.onAlarm({ name: 'gg-classroom-monitor' });
  await until(() => data.state.stage === 'WAIT_CLASSROOM' && data.state.checkedAt > previousCheck);
  assert.equal(clickCalls.length, 1);
  assert.equal(reloadCalls.length, 4);

  // Classroom up: reload list, block clicking.
  room = { id: 22, url: classroomUrl, status: 'complete' };
  listeners.onAlarm({ name: 'gg-classroom-monitor' });
  await until(() => data.state.stage === 'CLASSROOM_OPEN');
  assert.equal(clickCalls.length, 1);
  assert.equal(reloadCalls.length, 5);

  // Site verifies A at 100%; after classroom closes, B can be clicked immediately.
  room = null;
  progressA = 100;
  listeners.onAlarm({ name: 'gg-classroom-monitor' });
  await until(() => data.state.stage === 'WAIT_CLASSROOM' && clickCalls.length === 2);
  assert.equal(clickCalls[1], '강좌 B');
  assert.equal(reloadCalls.length, 6);
  assert.equal(previewCalls.length, 6);
});
