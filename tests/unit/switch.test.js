// Switching the model in the settings while pages are being translated (live report: the old model kept being called,
// its slow calls held the queue, retried, and the next pages never translated or timed out).
// background.js: queued pages are handed back with restart, a call failing after the switch is not retried.
const ROOT = require('path').join(__dirname, '..', '..');
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');

let changed;
const store = {};
const local = { get: async () => ({}), set: async (o) => { Object.assign(store, o); }, remove: async () => {} };
const ctx = { btoa, AbortSignal, AbortController, URL, crypto, TextEncoder, console, setTimeout, clearTimeout,
  chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } }, storage: { local, onChanged: { addListener: (f) => (changed = f) } } } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'manga-dich/background.js'), 'utf8'), ctx);

// stand-in API: each job runs until the test fails it
const started = [], fail = new Map();
vm.runInContext('translateJob = (job) => new Promise((res, rej) => __start(job.key, rej))', Object.assign(ctx, {
  __start: (key, rej) => { started.push(key); fail.set(key, () => rej(new Error('Model không trả lời sau 150 giây'))); },
}));
const enqueue = vm.runInContext('enqueue', ctx);
const tick = () => new Promise((r) => setTimeout(r, 10));
const job = (key) => ({ key, glossary: '', gen: vm.runInContext('settingsGen', ctx) });

(async () => {
  const got = {};
  for (const k of ['p1', 'p2', 'p2b', 'p3', 'p4']) enqueue(k, job(k), false, (r) => { got[k] = r; });
  await tick();
  assert.deepEqual(started, ['p1', 'p2', 'p2b'], 'every slot busy with the old model');

  // the reader picks another model
  changed({ models: { newValue: { gemini: 'new-model' } } }, 'local');
  await tick();
  assert.equal(got.p3?.restart, true, 'a queued page is handed back to be translated again');
  assert.equal(got.p4?.restart, true);

  // the old model's call then fails (timeout): no retry with the old model, the page restarts too
  fail.get('p1')();
  await tick();
  assert.equal(got.p1?.restart, true, 'failed after the switch: restart, not an error page');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(started, ['p1', 'p2', 'p2b'], 'nothing more sent to the old model');
  console.log('switch OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
