// Real API test (costs a call per page): does each translated line land in the bubble its source text is in?
// The page is read the way the extension reads it: numbered red frames (fit.js pageMarks) drawn on the image, the
// frame instruction in the prompt (background.js markNoteFor), the answer parsed by parseBubbles.
//   node tests/live/marks.js <provider> <model> [page4 page5]      (keys from .env; Python + Pillow to draw)
// A line is matched to a hand-measured bubble by its source text ("src" vs the bubble's id); it is right when its
// centre is inside that bubble.
const ROOT = require('path').join(__dirname, '..', '..');
const fs = require('fs'), vm = require('vm'), path = require('path'), { execFileSync } = require('child_process');
const FX = path.join(ROOT, 'tests', 'fixtures');
for (const l of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.+?)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; }
const [provider, model, ...pages] = process.argv.slice(2);
const key = process.env[{ gemini: 'GEMINI_API_KEY', groq: 'GROQ_API_KEY', openrouter: 'OPENROUTER_API_KEY', custom: 'CUSTOM_API_KEY', openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' }[provider]];
const base = provider === 'custom' ? process.env.CUSTOM_BASE_URL : undefined;

const fit = { ImageData: class {} }; vm.createContext(fit);
vm.runInContext(fs.readFileSync(process.env.FIT || path.join(ROOT, 'manga-dich/fit.js'), 'utf8'), fit);
const bg = { fetch, btoa, AbortSignal, URL, crypto, TextEncoder, TextDecoder, setTimeout, clearTimeout, chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } } } };
vm.createContext(bg);
vm.runInContext(fs.readFileSync(process.env.BG || path.join(ROOT, 'manga-dich/background.js'), 'utf8'), bg);
const [providerFor, parseBubbles, pageJob, markNoteFor] = ['providerFor', 'parseBubbles', 'pageJob', 'markNoteFor'].map((n) => vm.runInContext(n, bg));
const pageMarks = vm.runInContext('pageMarks', fit);

const norm = (s) => String(s || '').toUpperCase().normalize('NFD').replace(/[^A-Z0-9]+/g, ' ').trim();
(async () => {
  let all = 0, marked = 0, matched = 0, right = 0, bubbles = 0, hit = 0;
  for (const pg of pages.length ? pages : ['page4', 'page5']) {
    const truth = JSON.parse(fs.readFileSync(path.join(FX, pg + '.truth.json'), 'utf8'));
    const k = Math.min(1.6, 1568 / Math.max(truth.width, truth.height)), W = Math.round(truth.width * k), H = Math.round(truth.height * k);
    const raw = path.join(FX, `${pg}-${W}x${H}.rgba`);
    if (!fs.existsSync(raw)) execFileSync('python', ['-c', `import sys;from PIL import Image;i=Image.open(sys.argv[1]).convert('RGBA').resize((${W},${H}),Image.LANCZOS);open(sys.argv[2],'wb').write(i.tobytes())`, path.join(FX, pg + '.png'), raw]);
    const px = { width: W, height: H, data: new Uint8ClampedArray(fs.readFileSync(raw)) };
    const marks = pageMarks(px);
    // the frames as content.js grab draws them
    const jpg = path.join(require('os').tmpdir(), `md-marks-${pg}.jpg`);
    execFileSync('python', ['-c', `
import sys, json
from PIL import Image, ImageDraw, ImageFont
W, H = ${W}, ${H}
im = Image.frombytes('RGBA', (W, H), open(sys.argv[1], 'rb').read()).convert('RGB')
d = ImageDraw.Draw(im)
fs = max(12, round(H / 90)); lw = max(2, round(H / 700))
try: font = ImageFont.truetype('arialbd.ttf', fs)
except Exception: font = ImageFont.load_default()
for m in json.loads(sys.argv[2]):
    x = m['x'] / 100 * W - lw * 2; y = m['y'] / 100 * H - lw * 2; w = m['w'] / 100 * W + lw * 4; h = m['h'] / 100 * H + lw * 4
    d.rectangle([x, y, x + w, y + h], outline=(224, 0, 42), width=lw)
    label = str(m['id']); tw = d.textlength(label, font=font) + 6
    ly = y - fs - 4 if y - fs - 4 >= 0 else y + h + 2
    d.rectangle([x, ly, x + tw, ly + fs + 4], fill=(224, 0, 42))
    d.text((x + 3, ly + 2), label, fill=(255, 255, 255), font=font)
im.save(sys.argv[3], quality=88)
`, raw, JSON.stringify(marks), jpg]);
    const page = { data: fs.readFileSync(jpg).toString('base64'), mime: 'image/jpeg' };
    const t0 = Date.now();
    let lines;
    try {
      lines = parseBubbles(await providerFor(provider, base).translate(key, model, page, 'Đây là trang đầu tiên.' + markNoteFor(marks.length), 150, pageJob(true, true)), { w: W, h: H }, marks);
    } catch (e) { console.log(`${pg}: lỗi ${String(e.message).slice(0, 160)}`); continue; }
    const boxes = truth.bubbles.map((b) => ({ id: b.id, key: norm(b.id.replace(/\s+\d+$/, '')), x: b.box[0] / truth.width * 100, y: b.box[1] / truth.height * 100, w: (b.box[2] - b.box[0]) / truth.width * 100, h: (b.box[3] - b.box[1]) / truth.height * 100 }));
    const got = new Set();
    console.log(`\n${pg}: ${marks.length} khung, ${lines.length} câu, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    for (const l of lines) {
      all++; if (l.marked) marked++;
      const s = norm(l.src), cx = l.x + l.w / 2, cy = l.y + l.h / 2;
      const inside = (b) => cx >= b.x - 1 && cx <= b.x + b.w + 1 && cy >= b.y - 1 && cy <= b.y + b.h + 1;
      const cands = boxes.filter((b) => b.key && (s.startsWith(b.key) || s.includes(b.key.split(' ').slice(0, 2).join(' '))));
      const b = cands.find(inside) || cands[0];
      if (!b) { console.log(`   ?  ${l.marked ? 'khung' : 'tự đoán'}  "${String(l.src).slice(0, 30)}"`); continue; }
      matched++;
      const ok = inside(b); if (ok) { right++; got.add(b.id); }
      console.log(`   ${ok ? 'ĐÚNG' : 'LỆCH'} ${l.marked ? 'khung' : 'tự đoán'}  ${b.id}  "${String(l.text).slice(0, 30)}"`);
    }
    bubbles += boxes.length; hit += got.size;
  }
  console.log(`\nTỔNG: ${all} câu, ${marked} theo khung, ${matched} nhận ra bong bóng, ${right}/${matched} đúng bong bóng; ${hit}/${bubbles} bong bóng có câu đúng chỗ`);
})();
