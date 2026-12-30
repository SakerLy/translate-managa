// The panel says what the tab is really doing; the button on the page is added where it should be; the settings menu.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('node:assert');
const src = (f) => fs.readFileSync(path.join(__dirname, '../../manga-dich', f), 'utf8').replace(/\r/g, '');

(async () => {
  // ---------- content.js counts the pages, popup.js words them ----------
  const count = (states, stopped = false) => {
    const overlays = states.map((s) => ({ busy: s === 'busy', img: { dataset: { mdDone: { failed: 'err', cancelled: 'cancel', skipped: 'skip' }[s] || '1' } } }));
    return JSON.parse(JSON.stringify(vm.runInNewContext(/const progress = [\s\S]+?\n  };/.exec(src('content.js'))[0] + ' progress()', { overlays, stopped })));
  };
  assert.deepEqual(count(['busy', 'done', 'failed', 'cancelled', 'skipped', 'done']), { running: true, busy: 1, done: 2, failed: 1, cancelled: 1, skipped: 1 });
  const tabState = vm.runInNewContext('(' + /function tabState[\s\S]+?\n}/.exec(src('popup.js'))[0] + ')');
  const says = (...a) => { const s = tabState(count(...a)); return [s.say, s.go || '', !!s.stop]; };
  assert.equal(tabState(null).go, 'Dịch trang này');
  assert.deepEqual(says(['busy', 'busy', 'done']), ['Đang dịch 2 trang…', '', true]); // nothing to retry: no button that looks as if it had stopped
  assert.deepEqual(says(['busy', 'failed']), ['Đang dịch 1 trang…', 'Thử lại trang lỗi', true]);
  assert.deepEqual(says(['done', 'failed']), ['1 trang chưa dịch được', 'Thử lại trang lỗi', true]);
  assert.deepEqual(says(['done', 'cancelled']), ['Đã dịch 1 trang đang mở', 'Dịch lại trang đã huỷ', true]);
  assert.equal(says(['failed', 'cancelled'])[1], 'Dịch lại trang lỗi và đã huỷ'); // it restarts both: say so
  assert.deepEqual(says(['done'], true), ['Đã dừng dịch ở tab này', 'Dịch tiếp', false]);
  assert.deepEqual(says(['skipped']), ['Bỏ qua 1 trang.', '', true]);
  assert.deepEqual(says([]), ['Đang chờ trang truyện hiện ra', '', true]);
  console.log('panel wording OK');

  // ---------- the panel framed by a site, not by our button: does nothing ----------
  for (const ours of [false, true]) {
    const sent = [];
    const node = () => ({ style: { setProperty() {} }, classList: { toggle() {} }, dataset: {}, replaceChildren() {} });
    const window = {}; window.top = {};
    const w = { window, console, setInterval() {}, addEventListener() {}, focus() {}, ResizeObserver: class { observe() {} }, URLSearchParams,
      document: { getElementById: node, documentElement: node(), body: {}, createElement: node },
      chrome: { storage: { local: { get: async () => ({}) } }, tabs: { getCurrent: async () => ({ id: 1 }) }, scripting: { executeScript: async () => [{ result: ours }] },
        runtime: { getManifest: () => ({ version: '1' }), sendMessage: async (m) => { sent.push(m.type); return { api: 0 }; } } } };
    vm.runInNewContext(src('popup.js'), w);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(sent, ours ? ['hello'] : []);
  }
  console.log('framed panel OK');

  // ---------- the button: chapter pages only, and it does not start anything ----------
  {
    let onUpdated; const ran = [];
    const noop = { addListener() {} };
    const store = { autoSites: ['auto.example'] };
    const chrome = { runtime: { onMessage: noop, onConnect: noop, onInstalled: noop, onStartup: noop }, commands: { onCommand: noop },
      storage: { onChanged: noop, local: { get: async () => store, set: async () => {}, remove: async () => {} } },
      tabs: { onUpdated: { addListener: (f) => { onUpdated = f; } } }, scripting: { executeScript: async (o) => { if (o.files) ran.push(o.files); return []; } } };
    const w = { chrome, console, URL, setTimeout, clearTimeout, setInterval() {}, fetch: async () => { throw new Error('no network'); }, AbortController, AbortSignal, TextEncoder, TextDecoder, crypto: globalThis.crypto };
    w.self = w; vm.createContext(w); vm.runInContext(src('background.js'), w);
    const visit = async (url) => { ran.length = 0; await onUpdated(1, { status: 'complete' }, { url }); await new Promise((r) => setTimeout(r, 10)); return ran.flat(); };
    assert.deepEqual(await visit('https://read.example/manga/a/chapter-3'), ['series.js', 'dock.js']);
    assert.deepEqual(await visit('https://read.example/'), []);
    const auto = await visit('https://auto.example/manga/a/chapter-3');
    assert.ok(auto.includes('content.js') && auto.includes('dock.js'));
  }
  console.log('page button OK');

  // ---------- settings menu: every entry has its section and the other way round, one shown at first ----------
  const h = src('options.html');
  const tabs = [...h.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]), sections = [...h.matchAll(/<section id="(\w+)"( hidden)?/g)];
  assert.deepEqual(tabs, sections.map((m) => m[1]));
  assert.equal(sections.filter((m) => !m[2]).length, 1);
  for (const [, t] of src('popup.js').matchAll(/openSettings\('(\w+)'/g)) assert.ok(tabs.includes(t), 'popup opens ' + t);
  console.log('settings menu OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
