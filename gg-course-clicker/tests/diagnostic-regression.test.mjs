import test from 'node:test';
import assert from 'node:assert/strict';

test('v0.7 diagnostic: retry the failed 0% target despite unrelated partial courses; preserve stop reason', async () => {
  const listeners = {};
  const event = name => ({ addListener(fn) { listeners[name] = fn; } });
  const target = '문서 작성 (2026 - 1)';
  const courses = [
    { name: 'Photoshop', progress: 30, hasStudyButton: true },
    { name: target, progress: 0, hasStudyButton: true },
    { name: '리더십', progress: 31, hasStudyButton: true }
  ];
  const data = {
    settings: { enabled: false, dryRun: false, intervalMinutes: 0.5, resumeIncomplete: false, resumePolicyVersion: 1 },
    state: { stage: 'OFF', paused: true, lastClickDiagnostic: null,
      activeCourse: { name: target, clickedAt: Date.now() - 10800000, seenClassroom: false } }
  };
  const list = { id: 11, status: 'complete', url: 'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy' };
  const tabs = [list];
  let clicks = 0;
  globalThis.chrome = {
    storage: { local: {
      get: async keys => Object.fromEntries(keys.map(k => [k, structuredClone(data[k])])),
      set: async values => { for (const [k, v] of Object.entries(values)) data[k] = structuredClone(v); }
    } },
    contentSettings: { popups: { set: async () => {}, clear: async () => {}, get: async () => ({ setting: 'allow' }) } },
    alarms: { get: async () => ({ periodInMinutes: 0.5 }), clear: async () => {}, create: async () => {}, onAlarm: event('alarm') },
    tabs: { query: async () => structuredClone(tabs), get: async () => list, reload: async id => assert.equal(id, 11),
      onCreated: event('created'), onUpdated: event('updated'), onRemoved: event('removed') },
    scripting: { executeScript: async ({ target: injection, args }) => {
      assert.equal(injection.tabId, 11, 'only the list can receive scripts');
      if (args[0] === 'click') {
        assert.equal(args[1], target);
        clicks++;
        tabs.push({ id: 40 + clicks, url: 'https://edu.gg.go.kr/front/learning/' });
        return [{ result: { ok: true, clicked: true } }];
      }
      return [{ result: { ok: true, matchedRows: courses.length, courses: structuredClone(courses) } }];
    } },
    runtime: { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message') }
  };
  await import('../background.js');
  const send = message => new Promise(resolve => listeners.message(message, {}, resolve));
  const configure = enabled => send({ type: 'SET_SETTINGS', enabled, dryRun: false, intervalMinutes: 0.5 });
  assert.equal((await send({ type: 'RUN_ONCE' })).ok, false, 'off must not click');
  assert.equal(clicks, 0);
  await configure(true);
  await send({ type: 'RUN_ONCE' });
  assert.equal(clicks, 0, 'enabling monitoring must not silently clear the saved pause');
  assert.equal((await send({ type: 'RETRY_FAILED' })).ok, true);
  assert.equal(clicks, 1, 'unrelated 30% and 31% courses must not block the selected 0% target');
  assert.equal(data.state.stage, 'WAIT_CLASSROOM');

  await send({ type: 'RUN_ONCE' });
  assert.equal(clicks, 1, 'an active target still blocks duplicate launches');
  assert.equal(data.state.stage, 'WAIT_CLASSROOM');
  const previous = structuredClone(data.state.lastScanResult);
  assert.equal(previous.stage, 'WAIT_CLASSROOM');
  await configure(false);
  assert.equal(data.state.stage, 'OFF');
  assert.deepEqual(data.state.lastScanResult, previous, 'stopping monitoring preserves the last scan reason');

  await configure(true);
  tabs.push({ id: 88, url: 'https://study.hunet.co.kr/Study/Main.aspx' });
  await send({ type: 'RUN_ONCE' });
  assert.equal(data.state.stage, 'CLASSROOM_OPEN');
  assert.equal(clicks, 1, 'real classroom always blocks clicking');
});
