import test from 'node:test';
import assert from 'node:assert/strict';

// Runs the real background service worker with Chrome APIs simulated in memory.
test('30-second, 3-, 5- and 10-minute schedules are mutually exclusive after migration from preview monitoring', async () => {
  const alarms = new Map();
  const listeners = {};
  let tabQueries = 0;
  const data = { settings: { enabled: true, dryRun: true }, state: {} }; // v0.2 saved settings
  alarms.set('gg-check-every-ten-minutes', { name: 'gg-check-every-ten-minutes', periodInMinutes: 10 });
  const makeEvent = name => ({ addListener(callback) { listeners[name] = callback; } });
  globalThis.chrome = {
    storage: { local: {
      async get(keys) { return Object.fromEntries(keys.map(k => [k, data[k]])); },
      async set(values) { Object.assign(data, values); }
    } },
    contentSettings: { popups: { set: async () => {}, clear: async () => {}, get: async () => ({setting:'allow'}) } },
    alarms: {
      get: async n => alarms.get(n),
      clear: async n => alarms.delete(n),
      create: async (n, params) => { alarms.set(n, { name: n, ...params, scheduledTime: Date.now() + params.delayInMinutes * 60000 }); },
      onAlarm: makeEvent('onAlarm')
    },
    tabs: {
      query: async () => { tabQueries++; return []; },
      onCreated: makeEvent('onCreated'),
      onUpdated: makeEvent('onUpdated'),
      onRemoved: makeEvent('onRemoved')
    },
    runtime: { onInstalled: makeEvent('onInstalled'), onStartup: makeEvent('onStartup'), onMessage: makeEvent('onMessage') }
  };
  await import('../background.js');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(alarms.has('gg-check-every-ten-minutes'), false, 'old alarm removed');
  assert.equal(alarms.has('gg-classroom-monitor'), false, 'preview schedule does not start clicking on upgrade');
  assert.equal(data.settings.enabled, false);
  assert.equal(data.settings.intervalMinutes, 10, 'v0.2 settings default to 10 min');
  assert.equal('dryRun' in data.settings, false);

  const send = message => new Promise(resolve => {
    const accepted = listeners.onMessage(message, {}, resolve);
    assert.equal(accepted, true);
  });
  const fast = await send({ type: 'SET_SETTINGS', enabled: true, intervalMinutes: 0.5, resumeIncomplete: false, autoContinue: false });
  assert.equal(fast.ok, true);
  assert.equal(alarms.size, 1);
  assert.equal(alarms.get('gg-classroom-monitor').periodInMinutes, 0.5);
  assert.equal(data.settings.intervalMinutes, 0.5);

  const status = await send({ type: 'GET_STATUS' });
  assert.equal(status.runtime.nextAutomaticCheckAt > Date.now(), true);
  assert.equal(status.settings.intervalMinutes, 0.5);

  const medium = await send({ type: 'SET_SETTINGS', enabled: true, intervalMinutes: 3 });
  assert.equal(medium.ok, true);
  assert.equal(alarms.size, 1);
  assert.equal(alarms.get('gg-classroom-monitor').periodInMinutes, 3);
  const mediumStatus = await send({type:'GET_STATUS'});
  assert.equal(mediumStatus.settings.intervalMinutes,3);
  assert.ok(mediumStatus.runtime.nextAutomaticCheckAt > Date.now()+179000);

  const five = await send({ type: 'SET_SETTINGS', enabled: true, intervalMinutes: 5 });
  assert.equal(five.ok, true);
  assert.equal(alarms.size, 1);
  assert.equal(alarms.get('gg-classroom-monitor').periodInMinutes, 5);
  const fiveStatus = await send({type:'GET_STATUS'});
  assert.equal(fiveStatus.settings.intervalMinutes, 5);
  assert.ok(fiveStatus.runtime.nextAutomaticCheckAt > Date.now()+299000);

  const slow = await send({ type: 'SET_SETTINGS', enabled: true, intervalMinutes: 10 });
  assert.equal(slow.ok, true);
  assert.equal(alarms.size, 1);
  assert.equal(alarms.get('gg-classroom-monitor').periodInMinutes, 10);

  const stop = await send({ type: 'SET_SETTINGS', enabled: false, intervalMinutes: 10 });
  assert.equal(stop.ok, true);
  assert.equal(alarms.size, 0);

  const selectInterval = intervalMinutes => send({
    type: 'SET_SETTINGS', enabled: true, intervalMinutes, startNow: true
  });
  const finishFirstCheck = () => new Promise(resolve => setImmediate(resolve));

  const queriesBeforeStart = tabQueries;
  assert.equal((await selectInterval(10)).ok, true);
  await finishFirstCheck();
  assert.equal(tabQueries, queriesBeforeStart + 1);
  assert.equal(data.state.stage, 'NEED_LIST');
  assert.ok(data.state.lastAutomaticCheckedAt);

  assert.equal((await selectInterval(10)).ok, true);
  await finishFirstCheck();
  assert.equal(tabQueries, queriesBeforeStart + 1, 'selecting the active interval does not repeat the first check');

  assert.equal((await selectInterval(3)).ok, true);
  await finishFirstCheck();
  assert.equal(tabQueries, queriesBeforeStart + 2);
  assert.equal(alarms.size, 1);
  assert.equal(alarms.get('gg-classroom-monitor').periodInMinutes, 3);
});
