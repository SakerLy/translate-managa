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
}
console.log('columns OK');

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
