import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuotaWatcher } from '../quotaWatch.js';
import { QUOTA_NOTICE } from '../coursePolicy.js';

test('native dialog watcher handles only an exact bound classroom alert and detaches on stop', async () => {
  const callbacks = {};
  const commands = [];
  const attached = [];
  const detached = [];
  const handled = [];
  const errors = [];
  const event = key => ({ addListener(fn) { callbacks[key] = fn; } });
  globalThis.chrome = {
    tabs: { get: async () => ({ id: 10 }) },
    debugger: {
      attach: async target => attached.push(target.tabId), detach: async target => detached.push(target.tabId),
      sendCommand: async (target, method, params) => commands.push({ target, method, params }),
      onEvent: event('event'), onDetach: event('detach')
    }
  };
  const watcher = createQuotaWatcher({
    onLimit: async ({ tabId, binding, accept }) => { await accept(); handled.push({ tabId, binding }); },
    onError: async error => errors.push(error)
  });
  const tab = { id:10, url:'https://study.hunet.co.kr/Study/Main.aspx' };
  const binding = { name:'진행 강좌', clickedAt:1000 };
  await watcher.watch(tab, binding);
  assert.equal(attached.length, 0, 'off is passive');
  await watcher.configure(true);
  await watcher.watch({ id:11, url:'https://edu.gg.go.kr/front/learning/' }, binding);
  await watcher.watch(tab, binding);
  await watcher.watch(tab, binding);
  assert.deepEqual(attached, [10]);
  const notice = { type:'alert', url:tab.url, message:QUOTA_NOTICE };
  for (const [id, params] of [[10,{...notice,message:'로그인이 필요합니다.'}], [11,notice], [10,{...notice,type:'confirm'}], [10,{...notice,url:'https://other.test/'}]]) {
    callbacks.event({tabId:id}, 'Page.javascriptDialogOpening', params);
  }
  assert.equal(handled.length, 0);
  callbacks.event({tabId:10}, 'Page.javascriptDialogOpening', notice);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(handled, [{tabId:10,binding}]);
  assert.deepEqual(commands.map(x => x.method), ['Page.enable','Page.handleJavaScriptDialog']);
  assert.deepEqual(commands[1].params, {accept:true});
  await watcher.configure(false);
  callbacks.event({tabId:10}, 'Page.javascriptDialogOpening', notice);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handled.length, 1);
  assert.deepEqual(detached, [10]);
  assert.equal(errors.length, 0);
  globalThis.chrome.debugger = null;
  await watcher.configure(true);
  await watcher.watch(tab, binding);
  assert.equal(errors.length, 1, 'missing debugger permission reports a controlled error');
});
