const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '..', 'home.js'), 'utf8');

test('opening or polling a course home waits for a trusted start-button click', async () => {
  const handlers = new Map();
  const elements = new Map();
  const messages = [];
  const fingerprint = 'course-a';
  const rows = [
    { number: 1, seconds: 60, title: 'Lesson 1' },
    { number: 2, seconds: 60, title: 'Lesson 2' }
  ];
  let state;
  let poll;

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

  vm.runInNewContext(source, {
    crypto: { randomUUID: () => 'home-nonce' },
    document: {
      createElement: tag => tag === 'div'
        ? { attachShadow: () => ({ querySelector: element }) }
        : {},
      documentElement: { append() {} }
    },
    LessonCore: {
      scan: () => ({ rows, fingerprint }),
      format: seconds => String(seconds),
      active: current => current?.phase === 'opening',
      describe: current => current.phase
    },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        async sendMessage(message) {
          messages.push(message.type);
          if (message.type === 'START') {
            assert.equal(message.nonce, 'home-nonce');
            assert.equal(message.startNumber, 2);
            state = { phase: 'opening', fingerprint };
          }
          return { ok: true, state };
        }
      },
      storage: { onChanged: { addListener() {} } }
    },
    setInterval(callback) { poll = callback; },
    setTimeout,
    clearTimeout
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(messages, ['STATUS']);
  assert.equal(element('#start').disabled, false);

  state = { phase: 'stopped', stopReason: 'error', fingerprint };
  await poll();
  state = { phase: 'done', fingerprint: 'course-b' };
  await poll();
  assert.deepEqual(messages, ['STATUS', 'STATUS', 'STATUS']);

  element('#lesson').value = '2';
  const clickStart = handlers.get('#start:click');
  await clickStart({ isTrusted: false });
  assert.equal(messages.length, 3);
  await clickStart({ isTrusted: true });
  assert.deepEqual(messages, ['STATUS', 'STATUS', 'STATUS', 'START']);
  assert.equal(element('#start').disabled, true);
});
