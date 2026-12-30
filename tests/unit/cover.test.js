// The cover over the old lettering: paper's own colour, no trace of the letters, the outline left alone; and one block of
// lettering per bubble, even when two bubbles run into one sheet or drawing sits right beside them.
//   node tests/unit/cover.test.js
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const ctx = { ImageData: class {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'manga-dich', 'fit.js'), 'utf8'), ctx);
const [textBlocks, fitBubbles, cleanPatch] = ['textBlocks', 'fitBubbles', 'cleanPatch'].map((n) => vm.runInContext(n, ctx));

const W = 800, H = 600;
const page = (paper) => {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const rect = (x0, y0, x1, y1, v) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.fill(v, (y * W + x) * 4, (y * W + x) * 4 + 3); };
  rect(0, 0, W, H, paper);
  // an "H", 12x20, 3px strokes with a soft grey edge
  const H1 = (x, y) => { rect(x - 1, y - 1, x + 13, y + 21, (paper * 0.8) | 0); rect(x, y, x + 12, y + 20, paper); rect(x, y, x + 3, y + 20, 0); rect(x + 9, y, x + 12, y + 20, 0); rect(x, y + 8, x + 12, y + 11, 0); };
  const text = (x, y, cols, rows) => { for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) H1(x + c * 17, y + r * 28); };
  return { px: { width: W, height: H, data }, rect, text };
};
const pct = (x, y, w, h) => ({ x: x / W * 100, y: y / H * 100, w: w / W * 100, h: h / H * 100 });

// ---------- the cover is the paper's colour, not the middle of its 16-level step ----------
for (const paper of [255, 243, 232]) {
  const p = page(paper);
  p.text(200, 200, 8, 4);
  const [t] = fitBubbles(p.px, [{ ...pct(190, 190, 160, 125), text: 'Xin chào', kind: 'bubble' }]);
  assert.equal(t.bg, `rgb(${paper},${paper},${paper})`);
  const c = cleanPatch(p.px, t), x0 = Math.round(c.x / 100 * W), y0 = Math.round(c.y / 100 * H);
  const at = (x, y) => c.data.slice(((y - y0) * c.pw + x - x0) * 4, ((y - y0) * c.pw + x - x0) * 4 + 4);
  for (let i = 0; i < c.data.length; i += 4) if (c.data[i + 3]) assert.equal(c.data[i], paper, 'every covered pixel is paper');
  assert.equal(at(201, 205)[3], 255, 'the letter is covered');
  assert.equal(at(197, 205)[3], 255, 'and the paper beside it: a page shown smaller must not blend the old edge back in');
}
console.log('cover colour OK');

// ---------- a word run into the panel's border goes, the border stays ----------
{
  const p = page(255);
  p.rect(400, 100, 404, 500, 0);
  p.text(264, 200, 8, 3);
  p.rect(395, 236, 400, 239, 0); // the middle line's last letter touches the border
  const c = cleanPatch(p.px, { ...pct(260, 195, 142, 90), kind: 'bubble', bg: 'rgb(255,255,255)' }), x0 = Math.round(c.x / 100 * W), y0 = Math.round(c.y / 100 * H);
  const shown = (x, y) => { const i = ((y - y0) * c.pw + x - x0) * 4; return c.data[i + 3] ? c.data[i] : p.px.data[(y * W + x) * 4]; };
  assert.equal(shown(384, 240), 255, 'the letter fused with the border is erased');
  for (let y = 200; y < 280; y++) assert.equal(shown(402, y), 0, 'the border is not');
}
// ---------- a rule printed above the text is not lettering ----------
{
  const p = page(255);
  p.text(260, 200, 10, 1);
  p.rect(240, 190, 450, 194, 0);
  const c = cleanPatch(p.px, { ...pct(234, 186, 222, 38), kind: 'art', bg: 'rgb(255,255,255)' }), x0 = Math.round(c.x / 100 * W), y0 = Math.round(c.y / 100 * H);
  assert.equal(c.data[((192 - y0) * c.pw + 320 - x0) * 4 + 3], 0, 'the rule stays');
  assert.equal(c.data[((205 - y0) * c.pw + 261 - x0) * 4 + 3], 255, 'the letters go');
  const q = page(255);
  q.text(230, 200, 4, 1); q.text(440, 200, 4, 1);
  q.rect(302, 209, 434, 213, 0);
  const d = cleanPatch(q.px, { ...pct(220, 190, 300, 42), kind: 'art', bg: 'rgb(255,255,255)' }), qx = Math.round(d.x / 100 * W), qy = Math.round(d.y / 100 * H);
  assert.equal(d.data[((211 - qy) * d.pw + 370 - qx) * 4 + 3], 255, 'a long dash inside the line goes with it');
}
console.log('fused letters OK');

// ---------- two bubbles in one sheet, columns nearly touching and not level: two blocks ----------
{
  const p = page(255);
  p.text(200, 200, 7, 5);
  p.text(200 + 7 * 17 + 3, 172, 6, 4);
  const b = textBlocks(p.px).sort((a, z) => a.x - z.x);
  assert.equal(b.length, 1, 'level lines a word space apart are one paragraph');
  const q = page(255);
  q.text(200, 200, 7, 5);
  q.text(200 + 7 * 17 + 3, 186, 6, 4);
  assert.deepEqual(textBlocks(q.px).map((k) => k.n).sort((a, z) => a - z), [24, 35], 'not level: two bubbles');
  // vertical Japanese: columns of single characters, each of loose strokes, one bubble
  const v = page(255);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 8; r++) for (const dy of [0, 10]) v.rect(300 + c * 21, 200 + r * 22 + dy, 314 + c * 21, 207 + r * 22 + dy, 0);
  assert.deepEqual(textBlocks(v.px).map((k) => k.n), [64], 'vertical columns stay one block');
}
console.log('columns OK');

// ---------- thin round letters: each on the bubble's paper, not on the paper in its own hole ----------
{
  const p = page(255);
  for (let i = 0; i < 6; i++) { p.rect(200 + i * 32, 200, 226 + i * 32, 226, 0); p.rect(202 + i * 32, 202, 224 + i * 32, 224, 255); }
  assert.deepEqual(textBlocks(p.px).map((k) => k.n), [6]);
}
// ---------- lettering beside drawing on other paper: its own block ----------
{
  const p = page(255);
  p.text(200, 200, 6, 4);
  p.rect(302, 180, 306, 330, 0); // the bubble's edge, then short strokes of drawing right behind it
  p.rect(100, 176, 700, 180, 0); p.rect(100, 330, 700, 334, 0); p.rect(100, 176, 104, 334, 0); p.rect(700, 176, 704, 334, 0);
  for (let i = 0; i < 9; i++) p.rect(312 + (i % 3) * 14, 200 + i * 13, 316 + (i % 3) * 14, 212 + i * 13, 0);
  const b = textBlocks(p.px).find((k) => k.n === 24);
  assert.ok(b, 'the 24 letters alone: ' + JSON.stringify(textBlocks(p.px)));
  assert.ok((b.x + b.w) / 100 * W <= 304, 'not past the edge');
}
console.log('one sheet, one block OK');

// ---------- kinds of lettering met on other manga ----------
{
  const n = (p) => textBlocks(p.px).map((k) => k.n).sort((a, z) => a - z);
  const small = (p, x, y, cols, rows) => { for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) p.rect(x + c * 11, y + r * 18, x + 8 + c * 11, y + 12 + r * 18, 0); };
  // lines set wide apart are one text; the same lines in two bubbles joined by a neck are two
  const wide = page(255);
  for (let r = 0; r < 4; r++) wide.text(200, 150 + r * 60, 7, 1);
  assert.deepEqual(n(wide), [28], 'wide-set lines');
  const neck = page(255);
  neck.text(200, 150, 7, 1); neck.text(200, 210, 7, 1);
  neck.rect(100, 188, 230, 192, 0); neck.rect(290, 188, 420, 192, 0);
  assert.deepEqual(n(neck), [7, 7], 'the outline pinches in between: two bubbles');
  // two bubbles side by side with wide-set lines, not level
  const pair = page(255);
  for (let r = 0; r < 4; r++) { pair.text(200, 150 + r * 60, 7, 1); pair.text(340, 180 + r * 60, 7, 1); }
  assert.deepEqual(n(pair), [28, 28], 'wide-set columns');
  // word spaces that line up over the lines
  const words = page(255);
  small(words, 200, 200, 4, 4); small(words, 250, 200, 4, 4);
  assert.deepEqual(n(words), [32], 'aligned word spaces');
  // a short middle line touching neither word under it
  const short = page(255);
  for (const [x, y, k] of [[200, 200, 9], [200, 221, 9], [239, 242, 2], [200, 263, 3], [263, 263, 3], [200, 284, 2], [263, 284, 3]]) small(short, x, y, k, 1);
  assert.deepEqual(n(short), [31], 'short middle line');
  // yellowed scan: no white on the page
  const old = page(175);
  old.text(200, 200, 8, 3);
  assert.deepEqual(n(old), [24], 'yellowed paper');
  // three columns, the middle one not level: the outer two are not one text across it
  const three = page(255);
  for (let c = 0; c < 3; c++) small(three, 200 + c * 50, c === 1 ? 209 : 200, 4, 3);
  assert.deepEqual(n(three), [12, 12, 12], 'three columns');
  // thin letters far apart: joining the two lines must not lose both
  const thin = page(255);
  for (let r = 0; r < 2; r++) for (let c = 0; c < 6; c++) thin.rect(200 + c * 11, 200 + r * 31, 202 + c * 11, 210 + r * 31, 0);
  assert.deepEqual(n(thin), [6, 6], 'thin lines');
  // the dashed outline of a whisper is not text
  const dash = page(255);
  dash.text(352, 290, 6, 2);
  for (let i = 0; i < 48; i++) { const a = i / 48 * 2 * Math.PI, x = Math.round(400 + 170 * Math.cos(a)), y = Math.round(312 + 95 * Math.sin(a)); dash.rect(x, y, x + 10, y + 8, 0); }
  assert.deepEqual(n(dash), [12], 'dashed outline');
  // a scrap of outline beside the text does not stretch its frame
  const scrap = page(255);
  small(scrap, 200, 200, 7, 3);
  scrap.rect(280, 205, 283, 239, 0); scrap.rect(280, 205, 290, 208, 0);
  const [f] = textBlocks(scrap.px);
  assert.ok((f.x + f.w) / 100 * W < 280, 'frame ends with the letters');
  // heavy letters on grainy cream paper: the cover is cream, not black
  const cream = page(240);
  for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) cream.px.data[i * 4 + c] = 255 - c * 20 - (i * 7919 % 30);
  for (let c = 0; c < 8; c++) { cream.rect(200 + c * 17, 200, 213 + c * 17, 221, 0); cream.rect(204 + c * 17, 204, 209 + c * 17, 207, 235); }
  const [k] = textBlocks(cream.px), [t] = fitBubbles(cream.px, [{ x: k.x, y: k.y, w: k.w, h: k.h, text: 'Xin', kind: 'bubble', marked: true }]);
  assert.ok(+/\d+/.exec(t.bg)[0] > 200, 'cream cover: ' + t.bg);
}
console.log('other lettering OK');

// ---------- black letters edged in white, right on the drawing: only they go, the screentone runs on ----------
{
  const [liftOutlined, planLine] = ['liftOutlined', 'planLine'].map((n) => vm.runInContext(n, ctx));
  const tone = (p) => { for (let y = 0; y < H; y += 6) for (let x = 0; x < W; x += 6) p.rect(x, y, Math.min(W, x + 3), Math.min(H, y + 3), 0); };
  const letters = (p, edge) => { for (let r = 0; r < 3; r++) for (let k = 0; k < 7; k++) { // an "H" with a white edge
    const x = 300 + k * 20, y = 250 + r * 28;
    if (edge) p.rect(x - 3, y - 3, x + 15, y + 23, 255);
    p.rect(x, y, x + 3, y + 20, 0); p.rect(x + 9, y, x + 12, y + 20, 0); p.rect(x, y + 8, x + 12, y + 11, 0);
  } };
  const p = page(255);
  tone(p); letters(p, true);
  const box = pct(270, 230, 200, 120), line = { ...box, text: 'Xin chào', kind: 'bubble', fit: 'letters', bg: 'rgb(255,255,255)', core: Object.values(box) };
  const plan = planLine(p.px, line, [line], textBlocks(p.px), Object.values(box), false), c = plan.patch;
  assert.ok(plan.outline && c, 'lifted, and the translation gets an edge of its own');
  const x0 = Math.round(c.x / 100 * W), y0 = Math.round(c.y / 100 * H);
  let wrong = 0, n = 0;
  for (let y = 0; y < c.ph; y++) for (let x = 0; x < c.pw; x++) {
    const i = (y * c.pw + x) * 4, X = x0 + x, Y = y0 + y;
    if (!c.data[i + 3]) continue;
    n++; if (c.data[i] !== (X % 6 < 3 && Y % 6 < 3 ? 0 : 255)) wrong++;
  }
  assert.ok(n > 21 * 18 * 26 * 0.8 && n < 160 * 120, 'the letters and their edge, no slab: ' + n);
  assert.ok(wrong < 0.02 * n, `the dots go on in step: ${wrong} of ${n}`);
  const q = page(255);
  letters(q, false);
  assert.equal(liftOutlined(q.px, box), null, 'letters on plain paper are a bubble');
  const d = page(255);
  tone(d);
  assert.equal(liftOutlined(d.px, box), null, 'dots are no letters');
}
// ---------- a box across three panels, the caption in its corner: the text stays in the caption ----------
{
  const planLine = vm.runInContext('planLine', ctx), p = page(0);
  p.rect(100, 100, 250, 300, 200); p.rect(270, 100, 420, 300, 200); p.rect(440, 100, 640, 300, 200); p.rect(300, 150, 380, 300, 20);
  p.rect(480, 90, 630, 210, 0); p.rect(483, 93, 627, 207, 255); p.text(500, 110, 6, 3);
  const box = pct(230, 100, 400, 110), t = { ...box, text: 'Nếu chỉ cần', kind: 'box', fit: 'letters', bg: 'rgb(255,255,255)', core: Object.values(box) };
  const [x, y, w, h] = planLine(p.px, t, [t], textBlocks(p.px), Object.values(box), false).box;
  assert.ok(x / 100 * W >= 480 && (x + w) / 100 * W <= 632 && y / 100 * H >= 88 && (y + h) / 100 * H <= 212, 'inside the caption: ' + [x * W / 100, y * H / 100, w * W / 100, h * H / 100]);
}
// ---------- nothing beside the text goes: a note next to a box drawn too big, a face taken for text ----------
{
  const planLine = vm.runInContext('planLine', ctx), p = page(255);
  p.rect(60, 60, 740, 64, 0); // open paper, no closed bubble
  p.text(300, 250, 7, 3);
  p.rect(480, 250, 494, 280, 0); p.rect(300, 372, 360, 440, 0); // drawing to the right and below
  const [t] = fitBubbles(p.px, [{ ...pct(280, 235, 240, 165), text: 'Xin chào', kind: 'box' }]), c = planLine(p.px, t, [t], textBlocks(p.px), [t.x, t.y, t.w, t.h], false).patch;
  const x0 = Math.round(c.x / 100 * W), y0 = Math.round(c.y / 100 * H);
  const gone = (x, y) => x >= x0 && y >= y0 && x < x0 + c.pw && y < y0 + c.ph && c.data[((y - y0) * c.pw + x - x0) * 4 + 3] > 0;
  assert.ok(gone(301, 255) && gone(403, 310), 'the letters go');
  assert.ok(!gone(487, 265) && !gone(330, 390), 'the drawing stays');
  const f = page(255);
  [40, 6, 9, 24, 60, 7, 15, 34, 5, 50, 11, 19].forEach((h, i) => f.rect(300 + (i % 4) * 22, 200 + ((i / 4) | 0) * 64, 312 + (i % 4) * 22, 200 + ((i / 4) | 0) * 64 + h, 0));
  assert.equal(textBlocks(f.px).filter((k) => k.n >= 6).length, 0, 'strokes of every height are no text');
}
console.log('lettering on the drawing OK');
