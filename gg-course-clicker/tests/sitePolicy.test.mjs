import test from 'node:test';
import assert from 'node:assert/strict';
import {syncPopupPolicy} from '../sitePolicy.js';

test('popup exception is limited to the list site and removed when stopped or testing', async () => {
  const calls = [];
  globalThis.chrome = {contentSettings:{popups:{
    set: async value => calls.push(['set', value]),
    clear: async value => calls.push(['clear', value]),
    get: async () => ({setting:'allow'})
  }}};
  await syncPopupPolicy({enabled:true, dryRun:false});
  assert.deepEqual(calls[0], ['set', {primaryPattern:'https://edu.gg.go.kr/*', setting:'allow', scope:'regular'}]);
  await syncPopupPolicy({enabled:false, dryRun:false});
  await syncPopupPolicy({enabled:true, dryRun:true});
  assert.deepEqual(calls.slice(1), [['clear',{scope:'regular'}], ['clear',{scope:'regular'}]]);
});

test('permission missing or policy still blocking cannot report working popup setup', async () => {
  globalThis.chrome = {};
  await assert.rejects(syncPopupPolicy({enabled:true,dryRun:false}), /권한/);
  globalThis.chrome = {contentSettings:{popups:{set:async()=>{},get:async()=>({setting:'block'})}}};
  await assert.rejects(syncPopupPolicy({enabled:true,dryRun:false}), /차단/);
});
