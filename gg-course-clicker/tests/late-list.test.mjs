import test from 'node:test';
import assert from 'node:assert/strict';

// The learning list can appear after the main page is marked complete.
test('scan waits for late course rows and never clicks during a manual preview', async () => {
  const listeners = {};
  const event = name => ({ addListener(cb) { listeners[name] = cb; } });
  const listTab = {
    id: 15, status: 'complete',
    url: 'https://edu.gg.go.kr/front/mycampus/MyhomeAction.do?method=listStudy'
  };
  const stored = { settings: { enabled: false, dryRun: true, intervalMinutes: 10 }, state: {} };
  let previewCount = 0;
  let clicks = 0;
  let reloads = 0;
  const alarms = new Map();
  globalThis.chrome = {
    storage: { local: {
      async get(keys) { return Object.fromEntries(keys.map(key => [key, structuredClone(stored[key])])); },
      async set(obj) { for (const [k,v] of Object.entries(obj)) stored[k] = structuredClone(v); }
    } },
    alarms: {
      get: async name => alarms.get(name),
      clear: async name => alarms.delete(name),
      create: async (name, params) => alarms.set(name, params),
      onAlarm: event('alarm')
    },
    tabs: {
      query: async () => [listTab],
      get: async () => listTab,
      reload: async tabId => { assert.equal(tabId, 15); reloads++; },
      onCreated: event('created'), onUpdated: event('updated'), onRemoved: event('removed')
    },
    scripting: {
      executeScript: async ({target, args}) => {
        assert.equal(target.tabId, 15, 'scripts must only run in list tab');
        if (args[0] === 'click') { clicks++; return [{result: {ok: true}}]; }
        previewCount++;
        if (previewCount <= 2) return [{result: {ok: true, matchedRows: 0, courses: []}}];
        return [{result: {ok: true, matchedRows: 1, courses: [
          {name: '테스트 강좌', progress: 0, hasStudyButton: true}
        ]}}];
      }
    },
    runtime: {onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message')}
  };
  await import('../background.js');
  const start = Date.now();
  const response = await new Promise(resolve => listeners.message({type: 'PREVIEW'}, {}, resolve));
  const elapsed = Date.now() - start;
  assert.equal(response.ok, true);
  assert.equal(reloads, 1);
  assert.equal(previewCount, 3, 'retry must find the list after delayed rendering');
  assert.equal(clicks, 0, 'preview never clicks');
  assert.equal(stored.state.stage, 'PREVIEW');
  assert.ok(elapsed >= 3500, `expected reload settling delay plus retry, got ${elapsed}ms`);
});
