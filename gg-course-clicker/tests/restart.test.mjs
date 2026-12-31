import test from 'node:test';
import assert from 'node:assert/strict';

for (const mode of ['browser','late','toggle','off','room','hold','awake']) test(mode, async () => {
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
  const session={monitorReady:mode==='awake'};
  chrome.storage.session={get:async()=>({...session}),set:async v=>Object.assign(session,v)};
  if(mode==='late')listTab.status='loading';
  if(mode==='room')room={id:66,url:classroomUrl,status:'complete'};
  data.settings.enabled=!['toggle','off'].includes(mode);
  data.settings.dryRun=false;
  progressA=50;
  data.settings.resumeIncomplete=true;
  data.state.retryQueue=['강의실이 없어 진행 중인 추적 보류','강의실 실행 미확인'].map((reason,i)=>({reason,name:i?'강좌 B':'강좌 A',notBefore:Date.now()+300000}));
  if(mode==='hold') data.state.retryQueue.forEach(x=>x.reason='진도 반영');
  await import('../background.js?'+mode);
  await new Promise(resolve=>setTimeout(resolve,40));
  const send = async message => new Promise(resolve => { assert.equal(listeners.onMessage(message, {}, resolve), true); });
  const until = async condition => {
    for (let i = 0; i < 650; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('timed out waiting for alarm scan');
  };


  if(mode==='toggle')await send({type:'SET_SETTINGS',enabled:true,intervalMinutes:0.5,startNow:true});
  if(mode==='late'){assert.equal(reloadCalls.length,0);listTab.status='complete';listeners.onUpdated(11,{status:'complete'},listTab);}
  if(['awake','off'].includes(mode)){assert.equal(reloadCalls.length,0);return}
  await until(()=>['CLASSROOM_OPEN','NO_TARGET','WAIT_CLASSROOM'].includes(data.state.stage));
  assert.deepEqual(clickCalls,['room','hold'].includes(mode)?[]:['강좌 A']);
  listeners.onUpdated(11,{status:'complete'},listTab);
  await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(reloadCalls.length,1);
});
