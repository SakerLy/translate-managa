// SFX switch off: Japanese sound effects drawn on the art go even when the model didn't flag them (background.js
// looksSfx); speech never does, whatever script it's in.
const ROOT = require('path').join(__dirname, '..', '..');
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const ctx = { btoa, AbortSignal, URL, crypto, TextEncoder, console, setTimeout, clearTimeout,
  chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } }, storage: { local: { get: async () => ({}), set: async () => {} } } } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'manga-dich/background.js'), 'utf8'), ctx);
const looksSfx = vm.runInContext('looksSfx', ctx), parseBubbles = vm.runInContext('parseBubbles', ctx);

for (const src of ['ドドド', 'ガタッ', 'ぎゅう…', 'ゴゴゴゴゴゴゴゴゴゴゴゴゴゴ', 'バン!!']) assert.equal(looksSfx({ kind: 'art', src }), true, src);
assert.equal(looksSfx({ kind: 'sfx', src: 'GRATAK' }), true, 'kind sfx without the flag');
assert.equal(looksSfx({ kind: 'bubble', src: 'ドドド' }), false, 'in a bubble: speech');
assert.equal(looksSfx({ kind: 'art', src: 'お兄ちゃん' }), false, 'kanji: a word, not a sound');
assert.equal(looksSfx({ kind: 'art', src: 'どうして来たの？' }), false, 'a sentence');
assert.equal(looksSfx({ kind: 'art', src: 'GRATAK' }), false, 'Latin art lettering is left to the model');

// end to end: an unflagged katakana sound on the art comes out flagged
const out = parseBubbles(JSON.stringify({ bubbles: [
  { box_2d: [100, 100, 200, 300], text: 'Rầm rầm', src: 'ドドド', kind: 'art' },
  { box_2d: [400, 100, 500, 300], text: 'Anh đi đâu thế?', src: 'どこ行くの？', kind: 'bubble' },
] }));
assert.deepEqual(out.map((b) => !!b.sfx), [true, false]);
console.log('sfx OK');
