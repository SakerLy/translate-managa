// Bugs found by the December 2026 audit, each one reproduced before it was fixed (fake API, fake storage with real
// async gaps - a synchronous fake hides every lost-update bug here).
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const DIR = path.join(__dirname, '..', '..', 'manga-dich');
const src = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function load(fetchImpl) {
  const store = { provider: 'custom', keys: { custom: 'k' }, models: { custom: 'm' }, bases: { custom: 'http://localhost:1/v1' } }, on = {};
  const local = {
    get: async (k) => { await sleep(1); return clone(k === null ? store : Object.fromEntries([].concat(k).filter((x) => x in store).map((x) => [x, store[x]]))); },
    set: async (o) => { await sleep(1); Object.assign(store, clone(o)); },
    remove: async (k) => { for (const x of [].concat(k)) delete store[x]; },
  };
  const ctx = { btoa, AbortSignal, AbortController, URL, crypto, TextEncoder, TextDecoder, console, setTimeout, clearTimeout, fetch: fetchImpl,
    chrome: { runtime: { onMessage: { addListener: (f) => (on.msg = f) }, onConnect: { addListener: (f) => (on.connect = f) } }, storage: { local, onChanged: { addListener() {} } } } };
  vm.createContext(ctx);
  vm.runInContext(src('background.js'), ctx);
  const ev = (s) => vm.runInContext(s, ctx);
  ev('Q_RETRY_MS = 5');
  return { store, ev, on, send: (m) => new Promise((r) => on.msg(m, {}, r)) };
}
const resp = (o, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => o });
const chat = (t) => resp({ choices: [{ message: { content: typeof t === 'string' ? t : JSON.stringify(t) }, finish_reason: 'stop' }] });
const page = (n, extra = {}) => chat({ bubbles: Array.from({ length: n }, (_, i) => ({ box_2d: [100 + i * 200, 100, 200 + i * 200, 400], src: 'どこ行くの' + i, who: 'a → b', text: `Cậu định đi đâu vậy ${i}?`, sfx: false, style: '', kind: 'bubble', ...extra })) });
const isPolish = (init) => /"lines"/.test(JSON.stringify(JSON.parse(init.body).response_format));
const polished = (o) => chat({ lines: ['Đi đâu đấy?', 'Đi đâu thế?'], glossary: '', names: [], chars: '', ...o });
const msg = (data, site, more) => ({ type: 'translate', data, mime: 'image/jpeg', context: '', site, ...more });
const mem = (o) => ({ label: 'X', glossary: '', names: [], notes: [], chars: '', examples: [], ...o });
const row = (a, b) => `${a} ↔ ${b} (bạn cùng lớp): ${a} xưng tớ gọi ${b} là cậu; ${b} xưng tớ gọi ${a} là cậu`;

(async () => {
  // what you change in the memory while a page is being polished survives that page
  {
    let go, at; const gate = new Promise((r) => (go = r)), polishing = new Promise((r) => (at = r));
    const old = [row('Ken', 'Mio'), row('Sora', 'Yui')].join('\n');
    const w = load(async (u, i) => { if (!isPolish(i)) return page(2); at(); await gate; return polished({ glossary: old + '\n' + row('Moi', 'Ken') }); });
    w.store['mem:s/x'] = mem({ glossary: old });
    const t = w.send(msg('A', 's/x'));
    await polishing;
    await Promise.all([w.send({ type: 'correct', site: 's/x', ai: 'máy dịch', fix: 'bạn đọc sửa' }), w.send({ type: 'mem-save', site: 's/x', mem: { glossary: row('Ken', 'Mio') } })]);
    go(); await t;
    const m = w.store['mem:s/x'];
    assert.equal(m.examples.length, 1, 'your correction is kept');
    assert.ok(!/Sora/.test(m.glossary), 'a pair you deleted does not come back: ' + m.glossary);
    assert.ok(/Moi ↔ Ken/.test(m.glossary), 'and the page still teaches its new pair');
  }
  // a long pair table: the new pair is stored, no row is cut, the pair met on this page outlives the others
  {
    const rows = Array.from({ length: 18 }, (_, i) => row('NhanVat' + i, 'BanDien' + i));
    let limit = 0;
    const w = load(async (u, i) => { if (!isPolish(i)) return page(2); limit = JSON.parse(i.body).max_tokens; return polished({ glossary: rows.concat(row('Moi', 'Ken')).join('\n') }); });
    w.store['mem:s/y'] = mem({ glossary: rows.join('\n') });
    await w.send(msg('B', 's/y'));
    const now = w.store['mem:s/y'].glossary.split('\n');
    assert.deepEqual(rows.concat(row('Moi', 'Ken')).filter((r) => !now.includes(r)), [], 'every pair whole');
    assert.ok(limit > 3000, 'the answer may be as long as the table it repeats: ' + limit);
    let m = mem({});
    for (let i = 0; i < 60; i++) m = await w.ev('learnFromPage')('s/z', m, row('P' + i + 'x', 'Q' + i + 'x') + (i ? '' : '\n' + row('Roka', 'Miko')), [], '', 'Roka → Miko: đi thôi');
    assert.ok(m.glossary.includes(row('Roka', 'Miko')) && !m.glossary.includes('P0x'), 'the main pair stays, the one not met for longest goes');
    assert.ok(m.glossary.split('\n').every((r) => /^\S+ ↔ .* là cậu$/.test(r)), 'only whole rows');
  }
  // a page without text teaches nothing (it used to copy notes and corrections into the pair table)
  {
    const w = load(async () => page(0));
    w.store['mem:s/e'] = mem({ glossary: row('Ken', 'Mio'), notes: ['giọng trẻ'], examples: [{ src: '', ai: 'a', fix: 'b' }] });
    await w.send(msg('E', 's/e'));
    assert.equal(w.store['mem:s/e'].glossary, row('Ken', 'Mio'));
  }
  console.log('memory OK');

  // two lines moved at once: both kept; a moved line whose words you then fix keeps its spot
  {
    const w = load(async () => page(0));
    w.store['c:k'] = { t: 1, bubbles: [{ text: 'một hai', x: 1, y: 1, w: 5, h: 5 }, { text: 'ba bốn', x: 50, y: 50, w: 5, h: 5 }] };
    await Promise.all(['một hai', 'ba bốn'].map((text, i) => w.send({ type: 'move', key: 'c:k', text, box: [i, i, 5, 5] })));
    assert.deepEqual(Object.keys(w.store['c:k'].moves).sort(), ['babốn', 'mộthai']);
    await w.send({ type: 'correct', key: 'c:k', ai: 'một hai', fix: 'một hai ba' });
    assert.deepEqual(w.store['c:k'].moves['mộthaiba'], [0, 0, 5, 5]);
  }
  console.log('moves OK');

  // the page on screen waits out a short rate limit instead of spending its three tries at once
  {
    const at = []; const t0 = Date.now();
    const w = load(async () => { at.push(Date.now() - t0); return at.length === 1 ? resp({ error: { message: 'Please try again in 1s' } }, 429) : page(1); });
    w.store.polish = false;
    const r = await w.ev('translate')({ ...msg('C'), urgent: true, onDraft() {} });
    assert.ok(!r.error && at.length === 2 && at[1] - at[0] >= 990, 'one retry, after the countdown: ' + at);
    for (const m of ['Quota exceeded. Reset after 2h 10m 5s', 'Please retry after 17h27m', 'try again in 3 days']) assert.equal(w.ev('resetSeconds')(m), 0, m);
    assert.equal(w.ev('resetSeconds')('reset after 1m 50s'), 110);
  }
  // cancelled, or its tab closed: a failing call is not paid for again; a queued one is never made
  for (const how of ['cancel', 'close']) {
    let n = 0;
    const w = load(async () => { n++; await sleep(40); return resp({ error: { message: 'bad gateway' } }, 502); });
    let closed; w.on.connect({ name: 'md-draft-1', onDisconnect: { addListener: (f) => (closed = f) }, postMessage() {} });
    const p = w.send(msg('D', '', { draftPort: 'md-draft-1' }));
    while (!n) await sleep(1); // the call is on its way
    if (how === 'cancel') await w.send({ type: 'cancel', tag: 'md-draft-1' }); else closed();
    await p; await sleep(150);
    assert.equal(n, 1, how + ': no retry for nobody');
  }
  // scrolled past while its call was running and failing: not paid for again, the page may ask later
  {
    let n = 0;
    const w = load(async () => { n++; await sleep(40); return resp({ error: { message: 'bad gateway' } }, 502); });
    w.on.connect({ name: 'md-draft-3', onDisconnect: { addListener() {} }, postMessage() {} });
    const p = w.send(msg('R', '', { draftPort: 'md-draft-3' }));
    while (!n) await sleep(1);
    await w.send({ type: 'rank', tag: 'md-draft-3', seen: false });
    assert.deepEqual([(await p).restart, n], [true, 1]);
  }
  // a page scrolled past does not hand back the crop call that shares its tag
  {
    let n = 0;
    const w = load(async () => { n++; await sleep(40); return n === 1 ? resp({ error: { message: 'bad gateway' } }, 502) : page(1); });
    const p = w.send(msg('S', '', { part: true, tag: 'md-draft-4' }));
    while (!n) await sleep(1);
    w.ev("asked.add({ tag: 'md-draft-4', onDraft() {}, back: true })");
    assert.equal((await p).bubbles?.length, 1);
  }
  // the model check refuses a model that reads the page and hands the English back
  for (const [a, b, ok] of [['WHERE ARE YOU GOING?!', "I'M GOING HOME NOW.", false], ['Cậu đi đâu đấy?!', 'Tớ về nhà đây.', true]]) {
    const w = load(async () => chat({ bubbles: [{ box_2d: [200, 160, 400, 380], src: 'x', text: a }, { box_2d: [625, 620, 825, 850], src: 'y', text: b }] }));
    w.ev("testImage = async () => ({ data: 'x', mime: 'image/png' })");
    const r = await w.ev('probe')({ provider: 'custom', key: 'k', model: 'm', base: 'http://localhost:1/v1' }).then(() => true, (e) => (assert.match(e.message, /không dịch/), false));
    assert.equal(r, ok, a);
  }
  // cancelled before it reached the queue (its image still downloading): never sent to the AI
  {
    let n = 0;
    const w = load(async (u) => { if (/img/.test(u)) { await sleep(40); return { ok: true, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => new ArrayBuffer(4) }; } n++; return page(1); });
    const p = w.send({ ...msg(undefined, '', { tag: 'early' }), url: 'http://x/img.jpg' });
    await sleep(5); await w.send({ type: 'cancel', tag: 'early' });
    assert.deepEqual([(await p).error, n], ['Đã huỷ', 0]);
  }
  // two bubbles saying the same: the one you reworded and moved is the one that changes
  {
    const w = load(async () => page(1)), b = (src) => ({ text: 'Ừ', src, x: 1, y: 1, w: 9, h: 9 });
    w.store['c:1'] = { t: 1, bubbles: [b('Yes'), b('Yeah'), b('')] };
    await w.send({ type: 'move', key: 'c:1', text: 'Ừ', box: [1, 1, 9, 9] });
    await w.send({ type: 'move', key: 'c:1', text: 'Ừ#2', box: [50, 50, 9, 9] });
    await w.send({ type: 'correct', key: 'c:1', src: 'Yeah', ai: 'Ừ', idx: 1, n: 2, fix: 'Vâng' });
    assert.deepEqual(w.store['c:1'].bubbles.map((x) => x.text), ['Ừ', 'Vâng', 'Ừ']);
    assert.deepEqual(w.store['c:1'].moves, { 'ừ': [1, 1, 9, 9], 'vâng': [50, 50, 9, 9] });
  }
  // SFX off hides a cached sound: the lines after it keep their place in the cache
  {
    const w = load(async () => page(1));
    const b = w.ev('shownOf')({ bubbles: [{ text: 'Rầm', sfx: true }, { text: 'Ừ' }, { text: 'Ừ' }] }, false);
    assert.equal(b.map((x) => x.idx).join(), '1,2');
  }
  // two people told apart only by the bracket stay two people
  {
    const w = load(async () => page(1)), two = 'Học sinh (tóc đen): lớp trưởng\nHọc sinh (tóc đỏ): bạn mới';
    assert.equal((await w.ev('learnFromPage')('s/c', mem({ chars: two }), '', [], '', '')).chars, two);
  }
  // cancelled during the polish: its short answer is not asked for again
  {
    let go, at, n = 0; const gate = new Promise((r) => (go = r)), polishing = new Promise((r) => (at = r));
    const w = load(async (u, i) => { if (!isPolish(i)) return page(2); n++; at(); await gate; return polished({ lines: ['một'] }); });
    const t = w.send(msg('M', 's/m', { tag: 'mc' }));
    await polishing; await w.send({ type: 'cancel', tag: 'mc' }); go(); await t; await sleep(60);
    assert.deepEqual([n, Object.keys(w.store).filter((k) => k.startsWith('c:'))], [1, []], 'asked once, the draft is not kept as final');
  }
  // the model is switched while a page waits its turn to be polished: the old model is not called and teaches nothing
  {
    let go, n = 0; const gate = new Promise((r) => (go = r));
    const w = load(async (u, i) => { if (isPolish(i)) { n++; return polished({ glossary: row('Cũ', 'Kỹ') }); } return page(2); });
    w.store['mem:s/w'] = mem({});
    w.ev('seriesTurn')('s/w', () => gate);
    const t = w.send(msg('W', 's/w'));
    await sleep(80); w.ev('settingsGen++'); go();
    assert.deepEqual([(await t).restart, n, w.store['mem:s/w'].glossary], [true, 0, '']);
  }
  // a quota block the call has already waited out twice is not waited out again by the queue (was 9 polish calls)
  {
    let n = 0;
    const w = load(async (u, i) => { if (!isPolish(i)) return page(2); n++; return resp({ error: { message: 'Please try again in 1s' } }, 429); });
    w.ev('setTimeout = ((f) => (g, ms) => f(g, Math.min(ms, 20)))(setTimeout)');
    const r = await w.send(msg('Q', 's/q'));
    assert.ok(r.unpolished && n === 3, 'polish calls: ' + n);
  }
  // "[DONE]" ends the answer even when the gateway never closes the line
  {
    const w = load(async () => ({ ok: true, headers: { get: () => 'text/event-stream' }, body: { getReader: () => { let k = 0; return { cancel: async () => {}, read: () => (k++ ? new Promise(() => {}) : Promise.resolve({ value: new TextEncoder().encode('data: {"t":"xong"}\n\ndata: [DONE]\n\n') })) }; } } }));
    const r = await Promise.race([w.ev('apiStream')('http://x', {}, (e) => ({ text: e.t }), () => {}), sleep(500)]);
    assert.equal(r?.text, 'xong');
  }
  // drafts of a polish that always fails count towards the storage limit too
  {
    const w = load(async (u, i) => (isPolish(i) ? resp({ error: { message: 'x' } }, 500) : page(1)));
    for (let i = 0; i < 505; i++) w.store['d:old' + i] = { t: i, bubbles: [] };
    await w.send(msg('D', 's/d'));
    assert.ok(Object.keys(w.store).filter((k) => k.startsWith('d:')).length <= 500);
  }
  // a page's crop call shares its tag: the port closing after the page is done must not cancel it
  {
    let n = 0;
    const w = load(async () => { n++; await sleep(40); return page(1); });
    let closed; w.on.connect({ name: 'md-draft-2', onDisconnect: { addListener: (f) => (closed = f) }, postMessage() {} });
    const p = w.send(msg('F', '', { part: true, tag: 'md-draft-2' }));
    while (!n) await sleep(1);
    closed();
    assert.equal((await p).bubbles?.length, 1, 'crop finished');
  }
  console.log('queue OK');

  // answers: reasoning before the JSON, a wrong number of lines, a stream without its last newline, a cut-off body
  {
    let n = 0;
    const w = load(async (u, i) => (isPolish(i) ? (n++, chat(n === 1 ? { lines: ['một câu'], glossary: '', names: [], chars: '' } : '<think>hmm</think>{"lines":["Một!","Hai!"],"glossary":"","names":[],"chars":""}')) : page(2)));
    const r = await w.send(msg('G', 's/t'));
    assert.deepEqual([n, r.unpolished, ...r.bubbles.map((b) => b.text)], [2, undefined, 'Một!', 'Hai!']);
    const enc = new TextEncoder();
    const s = load(async () => ({ ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body: new ReadableStream({ start(c) { c.enqueue(enc.encode('data: {"t":"abc"}\n\ndata: {"t":"def"}')); c.close(); } }) }));
    assert.equal((await s.ev('apiStream')('http://x', {}, (e) => ({ text: e.t }), () => {})).text, 'abcdef');
    const slow = load(async (u, i) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: () => new Promise((_, rej) => i.signal.addEventListener('abort', () => rej(i.signal.reason))) }));
    const keep = setTimeout(() => {}, 5000); // AbortSignal.timeout alone does not keep Node running
    await assert.rejects(slow.ev('api')('http://x', { timeoutS: 0.05 }), /không trả lời sau/);
    clearTimeout(keep);
  }
  console.log('answers OK');

  // chapter addresses, the same rule in the page and in the worker
  {
    const c = {}; vm.createContext(c); vm.runInContext(src('series.js'), c);
    const worker = load(async () => page(0)).ev('READER_URL');
    for (const [p, yes] of [['/chapters/01J76XYDD2K4X9G7P2MQQTX1PB', true], ['/chapter/abc/4', true], ['/read/x/en/12', true], ['/x-chapter-12.html', true], ['/episodes/7', true], ['/read/page-turner/12', true],
      ['/manga/x/chapters', false], ['/manga/x/chapters/', false], ['/manga/x/chapters/page/2', false], ['/title/abc', false], ['/', false]]) {
      assert.equal(c.mdIsReader(p), yes, p); assert.equal(worker.test(p), yes, 'worker ' + p);
    }
    const key = (p) => c.mdSeries({ hostname: 'site.com', pathname: p }, { title: '', querySelectorAll: () => [] }).key;
    assert.deepEqual(['/manga/123/neko/chapter-1', '/manga/456/chapter-2', '/comic/7/5', '/read/12/3'].map(key), ['site.com/manga/123/neko', 'site.com/manga/456', 'site.com/comic/7', 'site.com']);
    const chapterOf = (p) => vm.runInNewContext('(() => {' + /const pathOf = [^\n]+\n\s*const chapterOf = [^\n]+/.exec(src('content.js'))[0] + '; return chapterOf(); })()', { location: { pathname: p } });
    const id = '0a1b2c3d-0a1b-0a1b-0a1b-0a1b2c3d4e5f';
    assert.deepEqual(['/chapter/' + id + '/5', '/read/alpha/12', '/read/alpha/13', '/x-chapter-12/3', '/chapter/5', '/chapter/abc/4'].map(chapterOf), ['/chapter/' + id, '/read/alpha/12', '/read/alpha/13', '/x-chapter-12', '/chapter/5', '/chapter/abc']);
    assert.equal(key('/chapters/01J76XYDD2K4X9G7P2MQQTX1PB'), 'site.com', 'not a new, empty memory for every chapter');
    assert.equal(key('/manga/one-piece/chapters/12'), 'site.com/manga/one-piece');
  }
  // where the picture is inside its <img>; a page stacked under another one is not on screen
  {
    const rect = (style, W = 800, H = 1200) => {
      const r = vm.runInNewContext('(() => {' + /const rectOf = [\s\S]+?\n  };/.exec(src('content.js').replace(/\r/g, ''))[0] + '; return rectOf(img); })()', {
        img: { naturalWidth: W, naturalHeight: H, getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 900, width: 1200, height: 900 }) },
        getComputedStyle: () => ({ visibility: 'visible', objectFit: 'fill', objectPosition: '50% 50%', ...style }) });
      return [r.left, r.top, r.width, r.height].map(Math.round);
    };
    assert.deepEqual(rect({}), [0, 0, 1200, 900]);
    assert.deepEqual(rect({ objectFit: 'contain' }), [300, 0, 600, 900]);
    assert.deepEqual(rect({ objectFit: 'contain', objectPosition: '0px 0px' }), [0, 0, 600, 900]);
    assert.deepEqual(rect({ objectFit: 'scale-down' }, 400, 600), [400, 150, 400, 600]);
    assert.deepEqual(rect({ visibility: 'hidden' }), [0, 0, 0, 0]);
  }
  // an auto-translated site starts again at every page change: what you stopped or cancelled stays so
  for (const held of [true, false]) {
    const did = []; const img = { dataset: { mdDone: 'cancel' } };
    const w = { window: { __mdQuiet: true, __md: { overlays: [{ img, el: { remove() {} } }], held: () => held, resume: () => did.push('resume'), pump: () => did.push('pump') } } };
    vm.createContext(w); vm.runInContext(src('content.js'), w);
    assert.deepEqual(did, held ? ['pump'] : ['resume', 'pump']);
    assert.equal(img.dataset.mdDone, 'cancel');
  }
  console.log('pages OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
