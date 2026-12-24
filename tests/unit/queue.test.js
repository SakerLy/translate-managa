// The translation queue (background.js): the page on screen must not wait behind pages read ahead.
// User report: the visible page's missing bubbles were only translated after the NEXT pages were done - its
// missed-text (crop) call was not urgent and queued behind them, with both run slots busy.
const ROOT = require('path').join(__dirname, '..', '..');
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');

const store = {};
const local = { get: async (k) => (k === null ? { ...store } : Object.fromEntries([].concat(k).filter((x) => x in store).map((x) => [x, store[x]]))),
  set: async (o) => { Object.assign(store, o); }, remove: async () => {} };
const ctx = { btoa, AbortSignal, URL, crypto, TextEncoder, console, setTimeout, clearTimeout,
  chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } }, storage: { local } } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'manga-dich/background.js'), 'utf8'), ctx);

// stand-in API: every job stays "in flight" until the test releases it, and records when it started
const started = [], release = new Map();
const readDone = new Map(); // key -> the job's "image read, only polish left" callback
vm.runInContext('translateJob = (job, onDraft, rel) => new Promise((res) => __jobStarted(job.key, res, rel))', Object.assign(ctx, {
  __jobStarted: (key, res, rel) => { started.push(key); release.set(key, () => res({ bubbles: [] })); readDone.set(key, rel); },
}));
const enqueue = vm.runInContext('enqueue', ctx), QMAX = vm.runInContext('QMAX', ctx);
const job = (key) => ({ key, glossary: '' });
const tick = () => new Promise((r) => setTimeout(r, 10));

(async () => {
  // the visible page and the next two take the normal slots; two more pages wait
  for (const k of ['page1-visible', 'page2-ahead', 'page2b-ahead', 'page3-ahead', 'page4-ahead']) enqueue(k, job(k), k.includes('visible'), () => {});
  await tick();
  assert.deepEqual(started, ['page1-visible', 'page2-ahead', 'page2b-ahead'], `${QMAX} slots taken by the first pages`);

  // the visible page's missed-text crop arrives: it runs NOW in the spare slot, ahead of pages 3 and 4
  enqueue('page1-crop', job('page1-crop'), true, () => {});
  await tick();
  assert.deepEqual(started, ['page1-visible', 'page2-ahead', 'page2b-ahead', 'page1-crop'], 'urgent crop starts at once');

  // a second urgent job does not get a 5th slot: it goes first in line instead
  enqueue('plus-press', job('plus-press'), true, () => {});
  await tick();
  assert.equal(started.length, 4, 'never more than QMAX + 1 in flight');
  release.get('page2-ahead')();
  await tick();
  assert.equal(started[4], 'plus-press', 'freed slot goes to the waiting urgent job before later pages');

  // normal work never uses the spare slot
  for (const k of ['page1-visible', 'page2b-ahead', 'page1-crop', 'plus-press']) release.get(k)();
  await tick();
  assert.deepEqual(started.slice(5), ['page3-ahead', 'page4-ahead']);

  // a page whose image is read and only waits for its polish gives its slot back: the next image is read now
  for (const k of ['page4b-ahead', 'page5-ahead']) enqueue(k, job(k), false, () => {});
  await tick();
  assert.equal(started.includes('page5-ahead'), false, 'all slots busy');
  readDone.get('page3-ahead')();
  await tick();
  assert.equal(started[8], 'page5-ahead', 'slot freed by a page waiting only for its polish');

  // the reader moves on while pages wait (user report: translation did not keep up): the page now on screen goes first,
  // one scrolled past is handed back without a call, and a page whose call already runs is left alone
  const rank = vm.runInContext('rank', ctx), back = {};
  for (const k of ['passed', 'later', 'onscreen']) enqueue(k, job(k), false, (r) => { back[k] = r; }, () => {}, 'tag-' + k);
  enqueue('running', { ...job('running') }, true, (r) => { back.running = r; }, () => {}, 'tag-running');
  await tick();
  rank('tag-passed', false); rank('tag-running', false); rank('tag-onscreen', true);
  await tick();
  assert.ok(back.passed?.restart, 'handed back: the page asks again when it is near');
  assert.equal(back.running, undefined, 'a running call goes on');
  release.get('page4-ahead')(); release.get('page4b-ahead')();
  await tick();
  assert.ok(started.indexOf('onscreen') > 0 && !started.includes('passed'), 'no paid call for a page scrolled past');
  release.get('page5-ahead')(); release.get('page3-ahead')(); release.get('running')();
  await tick();
  assert.ok(started.indexOf('onscreen') < started.indexOf('later'), 'the page on screen first');
  for (const k of ['onscreen', 'later']) release.get(k)();
  await tick();
  console.log('queue OK');
})().catch((e) => { console.error(e); process.exit(1); });
