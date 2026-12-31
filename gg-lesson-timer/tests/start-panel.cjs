const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, '..', 'home.js'), 'utf8');
const row = { number: 1, title: '예시 차시', seconds: 60 };
const fingerprint = 'course-a';
const settle = () => new Promise(resolve => setImmediate(resolve));

function openCourse({ initialState, dailyBlocked = false } = {}) {
  let state = initialState;
  let clock=1000,reloads=0;
  let poll;
  let completeStart;
  const requests = [];
  const handlers = new Map();
  const elements = new Map();

  function element(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        options: [],
        addEventListener(type, handler) { handlers.set(`${id}:${type}`, handler); },
        replaceChildren(...options) {
          this.options = options;
          this.value = String(options[0]?.value ?? '');
        }
      });
    }
    return elements.get(id);
  }

  vm.runInNewContext(script, {
    Date:{now:()=>clock}, location:{reload:()=>reloads++},
    crypto: { randomUUID: () => 'nonce' },
    document: {
      createElement: tag => tag === 'div'
        ? { attachShadow: () => ({ querySelector: element }) }
        : {},
      documentElement: { append() {} }
    },
    LessonCore: {
      homeNotice: () => null,
      homeRoute: () => ({kind:'hunet'}),
      scan: () => ({ fingerprint, rows: [row] }),
      format: String,
      active: current => ['opening', 'waiting'].includes(current?.phase),
      describe: current => current.message || '다음 이동 대기'
    },
    chrome: {
      storage: { onChanged: { addListener() {} } },
      runtime: {
        onMessage: { addListener() {} },
        async sendMessage(message) {
          requests.push(message);
          if (message.type === 'RECOVER_HOME') return {ok:true,number:1};
          if (message.type === 'STATUS') return { ok: true, state, dailyBlocked };
          if (message.type === 'SKIP') {
            state = { phase: 'stopped', fingerprint, stopReason: 'user', message: '사용자가 중지했습니다.' };
            return { ok: true, state };
          }
          return new Promise(resolve => {
            completeStart = reply => { state = reply.state; resolve(reply); };
          });
        }
      }
    },
    setInterval(callback) { poll = callback; },
    setTimeout,
    clearTimeout
  });

  return {
    element,
    requests,advance:ms=>clock+=ms,reloads:()=>reloads,
    completeStart: reply => completeStart(reply),
    poll: () => poll(),
    click: (id, trusted = true) => handlers.get(`#${id}:click`)({ isTrusted: trusted })
  };
}

test('automatic opening hides fallback and a failed attempt enables manual start', async () => {
  const page = openCourse();
  await settle();
  assert.deepEqual(page.requests.map(request => request.type), ['STATUS', 'START']);
  assert.ok(page.element('#manual-start').hidden);
  assert.match(page.element('#status').textContent, /강의창을 열고/);

  page.completeStart({ ok: false, error: '강의창 연결 실패' });
  await settle();
  assert.equal(page.element('#manual-start').hidden, false);
  assert.equal(page.element('#start').disabled, false);
  assert.match(page.element('#status').textContent, /자동 복구 중/);
  await page.poll();
  await page.click('start', false);
  assert.equal(page.requests.filter(request => request.type === 'START').length, 1);

  const start = page.click('start');
  assert.equal(page.requests.at(-1).startNumber, row.number);
  assert.ok(page.element('#manual-start').hidden);
  page.completeStart({ ok: true, state: { phase: 'waiting', fingerprint } });
  await start;
  assert.ok(page.element('#manual-start').hidden);
  assert.equal(page.element('#stop').hidden, false);
  await page.click('stop');
  assert.equal(page.element('#manual-start').hidden, false);
  assert.ok(page.element('#stop').hidden);
});

test('another active course or a daily block keeps manual start hidden', async () => {
  const ongoing = openCourse({ initialState: { phase: 'waiting', fingerprint: 'course-b' } });
  const blocked = openCourse({ dailyBlocked: true });
  await settle();
  for (const page of [ongoing, blocked]) {
    assert.deepEqual(page.requests.map(request => request.type), ['STATUS']);
    assert.ok(page.element('#manual-start').hidden);
    assert.ok(page.element('#start').disabled);
  }
});

test('a prior login or unknown lesson message cannot block an unrelated course', async () => {
  for (const stopReason of ['login-required','lesson-format-unknown','daily-limit']) {
    const prior={phase:'stopped',fingerprint:'other',stopReason,message:'prior message'};
    const page=openCourse({initialState:prior});
    await settle();
    assert.deepEqual(page.requests.map(r=>r.type),['STATUS','START']);
    assert.doesNotMatch(page.element('#status').textContent,/prior message/);
    page.completeStart({ok:true,state:{phase:'opening',fingerprint}});
    await settle();
    const original=openCourse({initialState:{...prior,fingerprint},dailyBlocked:stopReason==='daily-limit'});
    await settle();
    assert.deepEqual(original.requests.map(r=>r.type),['STATUS']);
  }
});

for(const cancel of [true,false]) test('recovery countdown reloads at most once, cancelled='+cancel,async()=>{
 const page=openCourse();await settle();
 page.completeStart({ok:false,error:'failed'});await settle();
 page.advance(14000);await page.poll();assert.equal(page.reloads(),0);
 if(cancel)await page.click('stop');
 page.advance(2500);await page.poll();await page.poll();
 assert.equal(page.reloads(),cancel?0:1);
 assert.equal(page.requests.filter(r=>r.type==='RECOVER_HOME').length,cancel?0:1);
});
