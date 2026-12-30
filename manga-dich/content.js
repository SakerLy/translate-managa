// Auto mode: once started on a tab, keeps translating the page you're looking at first, then the
// next few pages, up to MAX_PARALLEL requests at a time, and picks up new pages as you flip/scroll.
// No innerHTML anywhere: MangaDex enforces Trusted Types, which makes innerHTML assignments throw.
(() => {
  const MAX_PARALLEL = 4; // pages whose text is not up yet; the background queues and throttles the actual API calls
  // pages past the last visible one to translate in advance (setting "ahead", 0-10): hidden preloaded pages
  // of a single-page reader and the next pages of a long strip alike
  let AHEAD = 0; // until the setting arrives (async): the first pick must not run ahead of what you allowed

  if (window.__md) {
    // An auto-translated site starts again at every chapter or page change: that is not you pressing the button. What you
    // stopped stays stopped, a page you cancelled is not paid for.
    if (window.__mdQuiet) { if (!window.__md.held?.()) window.__md.resume(true); return window.__md.pump(); }
    // Button/shortcut pressed again: resume if stopped, retry pages that failed or were cancelled, look for work.
    // A manual press binds translation to the series on screen now (a new series needs its own press).
    window.__md.resume(true);
    for (const o of [...window.__md.overlays]) {
      if (o.img.dataset.mdDone === 'err' || o.img.dataset.mdDone === 'cancel') o.again();
    }
    return window.__md.pump();
  }

  const overlays = [];
  const redo = new WeakMap(); // img -> what you corrected or moved on a draft that was cancelled, for its next translation
  const texts = new WeakMap(); // img -> its translated lines, used as the next page's context
  const shownWhy = new Set(); // polish-failure reasons already told to the reader
  let active = 0;
  const srcOf = (img) => img.currentSrc || img.src;
  // Where the picture itself is shown: "object-fit: contain" centres it in a bigger <img>, and every line landed beside its
  // bubble. A page kept under another one with "visibility: hidden" is a preloaded page, not one on screen.
  // shortcut: an <img> with its own padding or border is not measured inside it, subtract them if a reader has one
  const rectOf = (img) => {
    const r = img.getBoundingClientRect(), cs = getComputedStyle(img), W = img.naturalWidth, H = img.naturalHeight;
    if (cs.visibility === 'hidden') return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    if (!r.width || !W || !/^(contain|scale-down)$/.test(cs.objectFit)) return r;
    const k = Math.min(r.width / W, r.height / H, cs.objectFit === 'contain' ? Infinity : 1), width = W * k, height = H * k;
    const [x, y] = (cs.objectPosition || '50% 50%').split(' ');
    const at = (v, room) => (/%$/.test(v) ? room / 100 : 1) * (parseFloat(v) || 0);
    const left = r.left + at(x, r.width - width), top = r.top + at(y, r.height - height);
    return { left, top, right: left + width, bottom: top + height, width, height };
  };
  // Memory key: the series being read (series.js), re-read on every page because readers like MangaDex
  // switch series without a page load. Falls back to the hostname when the series can't be told.
  const SITE = location.hostname.replace(/^www\./, '');
  // chrome.runtime.id is gone once the extension is reloaded; sendMessage then throws synchronously
  // ("Uncaught Error: Extension context invalidated", live report), which .catch() can't swallow
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  const quiet = (m) => { if (alive()) try { chrome.runtime.sendMessage(m).catch(() => {}); } catch { /* gone */ } };
  const lineKey = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}#]+/gu, ''); // "#": spot() in content.js
  // Where a line was dragged is kept by its words; the second "Hả?" of a page is "Hả?#2", or both went to one spot.
  // shortcut: rewording the first of two equal lines forgets the second one's spot, give lines an id if that is reported
  const number = (list) => { const seen = new Map(); for (const t of list) { const k = lineKey(t.text); seen.set(k, t.n = (seen.get(k) || 0) + 1); } return list; };
  const spot = (t) => (t.n > 1 ? t.text + '#' + t.n : t.text);
  const tagged = (list) => list.map((b, idx) => ({ idx, ...b })); // its place in the worker's list, kept through every fit and copy
  const series = () => (typeof mdSeries === 'function' ? mdSeries() : { key: SITE, label: SITE });
  // The page's own answer, or - when it only knows the site - the site's API (MangaDex: chapter -> series),
  // cached per chapter URL so every page of a chapter asks once
  const seriesByUrl = new Map();
  const seriesNow = async () => {
    const s = series();
    if (s.key !== SITE) return s;
    const url = location.href.split('#')[0];
    if (!seriesByUrl.has(url)) {
      seriesByUrl.set(url, chrome.runtime.sendMessage({ type: 'series-info', url }).then((r) => (r?.key ? r : s), () => s));
    }
    return seriesByUrl.get(url);
  };
  const reader = () => typeof mdIsReader !== 'function' || mdIsReader(location.pathname);
  // Chapters already in Vietnamese are never sent to the AI (live request: no paid call for nothing). MangaDex
  // says so in its chapter API (free); anywhere else the first page the model reads tells (background viPage) and
  // the rest of the chapter is skipped. "Vẫn dịch" on one page lets the whole chapter through.
  // /chapter/<id>/5 -> /chapter/<id>, but /read/alpha/12 is chapter 12: only a page number after a chapter goes, or one
  // Vietnamese chapter made the whole series count as Vietnamese
  const pathOf = () => location.pathname.replace(/\/\d+\/?$/, '');
  const chapterOf = () => (/\/(chapters?|chap|ch|episodes?|ep)\/[^/]+$|[/_-](chapters?|chap|ch|episodes?|ep)[-_.]?\d[^/]*$|\/(\d+([._-]\d+)*|[0-9a-f-]{36})$/i.test(pathOf()) ? pathOf() : location.pathname);
  const viChapters = new Set(), viForced = new Set(), langByChapter = new Map();
  const chapterVi = async () => {
    const ch = chapterOf();
    if (window.__md.skipVi === false || viForced.has(ch)) return false; // the settings switch
    if (viChapters.has(ch)) return true;
    if (SITE !== 'mangadex.org' || !reader()) return false;
    if (!langByChapter.has(ch)) {
      langByChapter.set(ch, chrome.runtime.sendMessage({ type: 'series-info', url: location.href.split('#')[0] }).then((r) => r?.lang || '', () => ''));
    }
    return /^vi\b/i.test(await langByChapter.get(ch));
  };
  const VI_SKIP = 'Chương này đã là tiếng Việt - không gửi cho AI để tiết kiệm lượt gọi';

  const css = document.createElement('style');
  css.textContent = `
    .md-layer{--md-deep:oklch(from var(--md-pick,#2f7a52) min(l,.48) min(c,.15) h);--md-pale:oklch(from var(--md-pick,#2f7a52) max(l,.84) min(c,.1) h);
      position:fixed;pointer-events:none;z-index:2147483646;--md-font:"Segoe UI",Arial,sans-serif}
    .md-layer.manga-font{--md-font:"MangaDich","Segoe UI",Arial,sans-serif}
    .md-patch{position:absolute;pointer-events:none;image-rendering:auto}
    .md-patch.off{display:none}
    .md-b{position:absolute;pointer-events:auto;cursor:pointer;display:flex;align-items:center;justify-content:center;
      text-align:center;background:#fff;color:#111;border-radius:8px;padding:2px;box-sizing:border-box;overflow:hidden;
      font-family:var(--md-font);font-weight:600;line-height:1.15;white-space:normal;text-wrap:balance;overflow-wrap:normal;word-break:normal}
    .md-b.shaped{white-space:pre;text-wrap:nowrap}
    .md-b.clean{background:transparent!important;box-shadow:none!important}
    /* an SFX that could not be erased is a note beside its art, never a block over it (live GPT 822342aa/7: white
       blocks over a face and a cheek) - outlined text on no background */
    .md-b.k-sfx:not(.clean){background:transparent!important;box-shadow:none!important}
    .md-b.k-sfx,.md-b.clean.k-art{text-shadow:0 0 2px var(--md-bg),0 0 2px var(--md-bg),0 0 3px var(--md-bg),0 0 4px var(--md-bg)}
    .md-b.md-edge{color:#111!important;-webkit-text-stroke:.26em #fff;paint-order:stroke fill;stroke-linejoin:round;overflow:visible;text-shadow:none!important}
    .md-b.md-edge.editing,.md-b.md-edge.off{-webkit-text-stroke:0}
    .md-b.editing{outline:2px solid var(--md-deep);cursor:text;background:#fffffff2!important;color:#111!important;text-shadow:none!important}
    .md-b.off{color:transparent!important;background:transparent!important;box-shadow:none!important;text-shadow:none!important}
    .md-b.off:hover{outline:1.5px dashed var(--md-deep)}
    .md-b:focus-visible,.md-miss:focus-visible,.md-retry:focus-visible{outline:3px solid var(--md-deep);box-shadow:0 0 0 5px #fff!important}
    .md-b{touch-action:none;user-select:none}
    .md-b.md-wait{visibility:hidden}
    .md-b.md-float:not(.off){background:transparent!important;box-shadow:none!important;text-shadow:0 0 2px #fff,0 0 2px #fff,0 0 3px #fff,0 0 4px #fff;color:#111!important}
    .md-b.dragging{cursor:grabbing;opacity:.85;outline:2px dashed var(--md-deep)}
    .md-b.st-small,.md-b.st-whisper{line-height:1.05;letter-spacing:-.2px}
    .md-b.st-big{line-height:1.05;font-weight:800}
    .md-b.st-shout{line-height:1;font-weight:800;font-style:italic;letter-spacing:.5px}
    .md-b.st-narration{font-weight:500}
    /* st-vertical: no writing-mode - Vietnamese is never set top-to-bottom; the tall narrow box itself gives the
       one-or-two-words-per-line column scanlators use (live report: a logo and a name label in tiny vertical text) */
    .md-b.k-box{border-radius:2px}
    .md-b.k-art{border-radius:40%/30%;box-shadow:0 0 6px 5px var(--md-bg,#fff)}
    .md-status{position:absolute;top:4px;left:4px;max-width:calc(100% - 24px);background:#1c1f22f0;color:#fff;font:13px/1.45 "Segoe UI",system-ui,sans-serif;padding:6px 6px 6px 12px;border-radius:8px;pointer-events:auto}
    .md-status .md-retry.ghost{background:transparent;color:#fff;box-shadow:inset 0 0 0 1px #ffffff80}
    .md-miss{position:absolute;transform:translate(-50%,-50%);width:26px;height:26px;border-radius:50%;border:2px solid var(--md-deep);
      background:#fff;color:var(--md-deep);font:700 17px/20px sans-serif;padding:0;cursor:pointer;pointer-events:auto;opacity:.7;z-index:2}
    .md-miss:hover,.md-miss:focus-visible{opacity:1}
    .md-retry{margin-left:10px;min-height:26px;padding:2px 12px;border:0;border-radius:6px;background:var(--md-pale);color:#1c1f22;font:600 13px "Segoe UI",system-ui,sans-serif;cursor:pointer}`;
  const tint = document.createElement('style'); // the colour chosen in the settings; ui.css makes the same two shades from it
  const setTint = (v) => { tint.textContent = /^#[0-9a-f]{6}$/i.test(v) ? `.md-layer{--md-pick:${v}}` : ''; };
  document.head.append(css, tint);

  // Chống đè nhau: model trả box chồng nhau (ảnh chụp lỗi thật: 2 khung giao 35x170px) -> dịch
  // khung NHỎ hơn ra hướng còn trống gần nhất. Khung to giữ vị trí (thường khớp bong bóng thật).
  // Mỗi bước: thử 4 hướng đẩy 2%, chọn hướng giảm TỔNG DIỆN TÍCH chồng lấn nhiều nhất, tiến theo
  // hướng đó (gradient descent cho khung chữ). Tối đa 40 bước - đủ trượt qua khung rộng 40%.
  function separate(list) {
    const PAD = 1.2; // % khoảng hở tối thiểu giữa hai khung
    const overlaps = (a, b) => !(a.x + a.w + PAD <= b.x || b.x + b.w + PAD <= a.x || a.y + a.h + PAD <= b.y || b.y + b.h + PAD <= a.y);
    const interArea = (a, b) => {
      const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
      const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      return x * y;
    };
    const clamp = (b, x, y) => ({ ...b, x: Math.max(0, Math.min(100 - b.w, x)), y: Math.max(0, Math.min(100 - b.h, y)) });
    // khung to đặt trước và giữ nguyên; khung nhỏ nhường đường
    const order = list.map((b, i) => ({ b, i })).sort((a, z) => (z.b.w * z.b.h) - (a.b.w * a.b.h));
    const placed = [];
    for (const { b, i } of order) {
      let cur = { x: b.x, y: b.y, w: b.w, h: b.h };
      for (let step = 0; step < 40 && placed.some((p) => overlaps(cur, p)); step++) {
        let best = null;
        for (const [dx, dy] of [[0, -2], [0, 2], [-2, 0], [2, 0]]) {
          const cand = clamp(cur, cur.x + dx, cur.y + dy);
          const cost = placed.reduce((s, p) => s + interArea(cand, p), 0);
          if (!best || cost < best.cost) best = { cand, cost };
        }
        cur = best.cand;
      }
      placed.push(cur);
      list[i] = { ...b, ...cur };
    }
    return list;
  }

  // fixed layer tracks the image; capture catches scrolls inside the reader's own scroll container
  const place = () => {
    for (let i = overlays.length - 1; i >= 0; i--) {
      const o = overlays[i];
      if (!o.img.isConnected || srcOf(o.img) !== o.src) { // page changed (reader reused the <img>)
        o.el.remove(); overlays.splice(i, 1); delete o.img.dataset.mdDone;
        if (o.busy) quiet({ type: 'cancel', tag: o.tag }); // gone from the page: not read if its turn has not come, its crops neither
      }
    }
    const rects = overlays.map((o) => rectOf(o.img)); // all read before any is written: no layout per page
    for (const [i, o] of overlays.entries()) {
      const r = rects[i];
      const far = r.bottom < -2 * innerHeight || r.top > 3 * innerHeight || r.right < -2 * innerWidth || r.left > 3 * innerWidth;
      if (o.px && o.settled !== false && !o.busy && (!r.width || far)) o.px = null; // pixels()
      if (o.stale && r.width && !far) { o.stale = false; o.redraw?.(); }
      o.el.style.display = r.width ? '' : 'none';
      o.el.inert = !(r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) && !o.el.querySelector('.editing'); // Tab goes to the lines you can see
      Object.assign(o.el.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      if (r.width && o.fitW !== r.width) { o.fitW = r.width; o.el.querySelectorAll('.md-b').forEach(fit); harmonize(o.el); } // refit only on resize
    }
  };

  // Largest font at which the translation fits its box, found by binary search (the old top-down
  // 1px scan capped every bubble at 22px, so big bubbles got needlessly tiny text). Floor 8px,
  // ceiling 30px: past that the box is bigger than any bubble's text should be.
  // 1px steps (not 2): with pre-wrapped lines the text no longer reflows when the font changes,
  // so the fit is exact and the extra iterations are cheap (≤4 more).
  // Style hint từ model nới trần/đáy theo ngữ nghĩa: big/shout to hơn (38px), small/whisper nhỏ
  // hơn (18px), narration vừa (24px) + in nghiêng văn kể - đúng yêu cầu "chỉnh size chữ theo nghĩa".
  const fits = (b) => b.scrollHeight <= b.clientHeight + 1 && b.scrollWidth <= b.clientWidth + 1;
  // Source-relative sizing (real reports: "chỗ cần bé thì to, chỗ cần to thì bé"): the original
  // lettering's height on screen (data-lh, from fit.js) is the reference a letterer would use. The
  // translation may not grow past ~1.5x it (a 3-word line in a roomy bubble stayed huge), and when the
  // box is so tight the text would drop well below it, the box widens around its centre once instead
  // (a long Vietnamese line squeezed into a narrow Spanish column came out unreadable).
  // Speech bubbles get lines shaped like the bubble (ellipseLines in fit.js: short top/bottom, long middle),
  // measured on a canvas with the box's own font; boxes, captions and art text keep balanced wrapping.
  const mctx = document.createElement('canvas').getContext('2d');
  const shapeAt = (b, size) => {
    const cs = getComputedStyle(b);
    mctx.font = `${cs.fontStyle} ${cs.fontWeight} ${size}px ${cs.fontFamily}`;
    const lh = size * (parseFloat(cs.lineHeight) / parseFloat(cs.fontSize) || 1.15);
    return ellipseLines(b.dataset.raw || b.textContent, (t) => mctx.measureText(t).width * 1.04, b.clientWidth - 6, b.clientHeight - 4, lh);
  };
  const shaped = (b) => b.dataset.shape === '1' && typeof ellipseLines === 'function' && !b.classList.contains('editing');
  const search = (b, lo, hi) => {
    let best = lo, bestLines = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      b.style.fontSize = mid + 'px';
      let ok;
      if (shaped(b)) { const lines = shapeAt(b, mid); ok = !!lines; if (ok) bestLines = lines; } else ok = fits(b);
      if (ok) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    b.style.fontSize = best + 'px';
    if (shaped(b)) {
      const lines = bestLines && parseFloat(b.style.fontSize) === best ? bestLines : shapeAt(b, best);
      if (lines) { b.classList.add('shaped'); b.textContent = lines.join('\n'); }
      else { b.classList.remove('shaped'); b.textContent = b.dataset.raw; } // not even the floor fits: let CSS wrap
    }
    // The shaped path above trusts a canvas measurement; the page may draw wider/taller (the comic font not
    // loaded yet, synthetic bold/italic). Check the real box and step down until it really fits - text past
    // the box is cut by overflow:hidden on BOTH ends (user report: first and last lines half gone).
    for (let s = best - 1; s >= 6 && !fits(b); s--) {
      b.style.fontSize = s + 'px'; best = s;
      if (b.classList.contains('shaped')) {
        const lines = shapeAt(b, s);
        if (lines) b.textContent = lines.join('\n'); else { b.classList.remove('shaped'); b.textContent = b.dataset.raw; }
      }
    }
    return best;
  };
  // Last resort, never lose words: still overflowing at the smallest size, the box grows to its text (kept
  // centred, past the bubble's outline if it must) and stops clipping. A few letters over the art beat a
  // translation with its first and last lines cut off.
  const unclip = (b) => {
    if (fits(b) || !b.parentElement) return;
    // a box with a known edge (its bubble, its lettering's room) never grows past it: the text goes a size smaller
    // instead (live report: "lớp phủ tràn ra bên ngoài")
    if (b.dataset.limit) {
      for (let s = parseFloat(b.style.fontSize) - 1; s >= 8 && !fits(b); s--) {
        b.style.fontSize = s + 'px';
        if (b.classList.contains('shaped')) { const lines = shapeAt(b, s); if (lines) b.textContent = lines.join('\n'); else { b.classList.remove('shaped'); b.textContent = b.dataset.raw; } }
      }
      if (fits(b)) return; // at 8px and still too long: past the edge beats unreadable
    }
    const P = b.parentElement, pw = P.clientWidth, ph = P.clientHeight;
    if (!pw || !ph) return;
    const needW = Math.max(b.clientWidth, b.scrollWidth + 2), needH = Math.max(b.clientHeight, b.scrollHeight + 2);
    const w = Math.min(100, needW / pw * 100), h = Math.min(100, needH / ph * 100);
    const x = parseFloat(b.style.left) || 0, y = parseFloat(b.style.top) || 0, w0 = parseFloat(b.style.width) || w, h0 = parseFloat(b.style.height) || h;
    const nx = Math.max(0, Math.min(100 - w, x - (w - w0) / 2)), ny = Math.max(0, Math.min(100 - h, y - (h - h0) / 2));
    Object.assign(b.style, { left: nx + '%', top: ny + '%', width: w + '%', height: h + '%', overflow: 'visible' });
  };
  // place a box at (x, y, w, h) %, never past the bubble's own outline when it is known (cleanPatch inner)
  const setBox = (b, x, y, w, h) => {
    if (b.dataset.limit) {
      const [lx, ly, lw, lh] = JSON.parse(b.dataset.limit);
      const x1 = Math.min(x + w, lx + lw), y1 = Math.min(y + h, ly + lh);
      x = Math.max(x, lx); y = Math.max(y, ly); w = Math.max(0.5, x1 - x); h = Math.max(0.5, y1 - y);
    }
    Object.assign(b.style, { left: x + '%', top: y + '%', width: w + '%', height: h + '%' });
  };
  const fit = (b) => {
    // the bubble's outline arrives after the first fit (erase step): a box harmonize() already widened stayed past
    // it, its lines spilling over the art and the next bubble (live Dragon Musume 146/4). Pull it back in first.
    if (b.dataset.limit && !b.dataset.user) setBox(b, ...['left', 'top', 'width', 'height'].map((k) => parseFloat(b.style[k]) || 0));
    const st = b.dataset.style || '';
    let lo = 8, hi = 30;
    if (st === 'big' || st === 'shout') hi = 38;
    else if (st === 'small' || st === 'whisper') { lo = 7; hi = 18; }
    else if (st === 'narration') hi = 24;
    const src = (+b.dataset.lh || 0) / 100 * (b.parentElement?.clientHeight || 0); // source letter height, px
    // never capped below ~13px: a measured height can come from a tiny romaji line under a big logo (live run:
    // the series title in 5px text inside its own black block)
    if (src) hi = Math.max(lo, Math.min(hi, Math.max(13, Math.round(src * (st === 'big' || st === 'shout' ? 1.9 : 1.5)))));
    const best = search(b, lo, hi);
    if (src && best < src * 0.9 && !b.dataset.grown && !b.dataset.user && b.dataset.box) { // a box you placed keeps your size
      const [x, y, w, h] = JSON.parse(b.dataset.box);
      const w2 = Math.min(100, w * 1.3), h2 = Math.min(100, h * 1.2);
      const nx = Math.max(0, Math.min(100 - w2, x - (w2 - w) / 2)), ny = Math.max(0, Math.min(100 - h2, y - (h2 - h) / 2));
      b.dataset.grown = '1';
      // never grow into another translation: two narration lines a step apart were drawn over each other
      // (live GPT b480d7dd/5)
      const hits = (q) => nx < q[0] + q[2] && q[0] < nx + w2 && ny < q[1] + q[3] && q[1] < ny + h2;
      const others = [...(b.parentElement?.querySelectorAll('.md-b') || [])].filter((o) => o !== b && o.dataset.box).map((o) => JSON.parse(o.dataset.box));
      if (!others.some(hits)) { setBox(b, nx, ny, w2, h2); search(b, lo, hi); }
    }
    unclip(b);
  };

  // The page's pixels at the size everything is measured at. ~7 MB each: a long chapter kept every page's copy (40 pages
  // = 280 MB), so place() drops them far from the screen and pixels() reads them again when a line is dragged or redrawn.
  const pixels = (o) => (o.px ||= o.clean && grab(o.clean, o.clean.naturalWidth, o.clean.naturalHeight, true).px);
  const grab = (src, w, h, only) => {
    // Claude's useful max edge. Small scans are scaled UP to it (at most 1.6x), as an editor would before working
    // on them: on a 650x924 page (live MangaDex 6b101d55/5) "OUCH!" was 10px of hair-thin strokes the pixel fit
    // could not verify, and the model reads small lettering better on a bigger image too.
    const k = Math.min(1.6, 1568 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, c.width, c.height);
    // pixels stay in the page (for fitBubbles); only the JPEG goes to the worker. Throws on a tainted canvas.
    const px = g.getImageData(0, 0, c.width, c.height);
    if (only) return { px };
    // Numbered text blocks (the way open-source translators work: they find the text, the model only reads it).
    // Lettering the pixels already found gets a thin red frame and a number on the copy the model sees - never on
    // `px` - and the model names the number for each line, so those lines land exactly where the lettering is
    // instead of where GPT guessed (swapped x/y, boxes off by a bubble). Text in no frame keeps the model's box.
    const marks = typeof pageMarks === 'function' ? pageMarks(px) : [];
    const fs = Math.max(12, Math.round(c.height / 90)), lw = Math.max(2, Math.round(c.height / 700));
    g.lineWidth = lw; g.font = `bold ${fs}px sans-serif`; g.textBaseline = 'top';
    for (const m of marks) {
      const x = m.x / 100 * c.width - lw * 2, y = m.y / 100 * c.height - lw * 2, w = m.w / 100 * c.width + lw * 4, h = m.h / 100 * c.height + lw * 4;
      g.strokeStyle = '#e0002a'; g.strokeRect(x, y, w, h);
      const label = String(m.id), tw = g.measureText(label).width + 6, ly = y - fs - 4 >= 0 ? y - fs - 4 : y + h + 2; // label outside the frame
      g.fillStyle = '#e0002a'; g.fillRect(x, ly, tw, fs + 4);
      g.fillStyle = '#fff'; g.fillText(label, x + 3, ly + 2);
    }
    return { msg: { data: c.toDataURL('image/jpeg', 0.88).split(',')[1], mime: 'image/jpeg', w: c.width, h: c.height, ...(marks.length && { marks }) }, px, clean: src };
  };
  // Pages served from another host (MangaDex's image servers, most CDNs) taint the canvas: no pixels, so
  // no box fitting, no source-sized font, no missed-text pass - raw model boxes only (real reports: huge
  // white blocks with tiny text). The worker may fetch any host, so it hands back the bytes and the page
  // redraws them from a data: URL, which never taints. `clean` is the copy later crops are cut from.
  // One page, one lettering size (real report: "to nhỏ bất thường không đồng nhất"). After every box has
  // its own best size, plain dialogue takes one size that most boxes hold: bigger ones come down to it, smaller ones get
  // their box widened (twice at most) to climb up to it. (A band of 0.85-1.15x around the median still showed 18px beside
  // 23px in one bubble.) Lettering clearly bigger or smaller in the original, and styled text, keeps its difference.
  const grow = (b, k) => {
    const [x, y, w, h] = JSON.parse(b.dataset.box || '[0,0,0,0]');
    const n = (+b.dataset.grownK || 1) * k, w2 = Math.min(100, w * n), h2 = Math.min(100, h * Math.sqrt(n));
    const nx = Math.max(0, Math.min(100 - w2, x - (w2 - w) / 2)), ny = Math.max(0, Math.min(100 - h2, y - (h2 - h) / 2));
    // not into another translation (same rule as fit()'s one-time widening)
    const others = [...(b.parentElement?.querySelectorAll('.md-b') || [])].filter((o) => o !== b && o.dataset.box).map((o) => JSON.parse(o.dataset.box));
    if (others.some((q) => nx < q[0] + q[2] && q[0] < nx + w2 && ny < q[1] + q[3] && q[1] < ny + h2)) return;
    b.dataset.grownK = n;
    setBox(b, nx, ny, w2, h2);
  };
  const harmonize = (el) => {
    const plain = [...el.querySelectorAll('.md-b')].filter((b) => (!b.dataset.style || b.dataset.style === 'narration') && !b.dataset.user); // your boxes keep your size
    if (plain.length < 2) return;
    const lhs = plain.map((b) => +b.dataset.lh).filter(Boolean).sort((a, z) => a - z), lh = lhs[lhs.length >> 1];
    const weight = (b) => { const r = b.dataset.lh / lh; return r >= 1.5 ? Math.min(r, 1.8) : r <= 0.65 ? 0.8 : 1; };
    // (a box at the smallest size never fitted its words: on a page of two it took the other bubble from 24px to 7px)
    const sizes = plain.filter((b) => parseFloat(b.style.fontSize) > 8).map((b) => parseFloat(b.style.fontSize) / weight(b)).sort((a, z) => a - z);
    if (!sizes.length) return;
    const size = sizes[Math.floor(sizes.length * 0.35)];
    for (const b of plain) {
      const want = Math.round(size * weight(b));
      if (parseFloat(b.style.fontSize) > want) search(b, 7, want); // lines broken again for the size they are shown in
      for (let i = 0; i < 2 && parseFloat(b.style.fontSize) < want * 0.95; i++) { grow(b, 1.2); search(b, 7, want); }
      unclip(b);
    }
  };

  const encode = async (img) => {
    try { return grab(img, img.naturalWidth, img.naturalHeight); } catch { /* tainted: fetch a clean copy */ }
    try {
      const r = await chrome.runtime.sendMessage({ type: 'fetch-image', url: srcOf(img) });
      if (r?.error || !r?.data) throw new Error(r?.error);
      const im = new Image();
      im.src = `data:${r.mime};base64,${r.data}`;
      await im.decode();
      return grab(im, im.naturalWidth, im.naturalHeight);
    } catch { return { msg: { url: srcOf(img) } }; } // still nothing: translate without pixel fitting
  };

  // Second chance for text the model skipped: textBlocks() (fit.js) finds lettering on the page by
  // pixels; every block no translation box covers is cropped from the full-resolution image and sent
  // alone (a small crop is read far more reliably than the same bubble inside a whole page). At most
  // MAX_RECOVER crops a page; each is cached like a page, so F5 costs nothing.
  const MAX_RECOVER = 8; // one API call for all of them (stacked crops), so more is cheap
  const blockKey = (t) => Math.round(t.x) + ',' + Math.round(t.y);
  async function recover(img, have, o, only) {
    if (typeof textBlocks !== 'function' || !pixels(o)) return [];
    // A block counts as translated only when a pixel-verified box covers most of it. A box that merely
    // touches it (the model merged two bubbles and parked the line next door, live Sangeki run: "VENDIÓ MI
    // PAPÁ LA MONTAÑA?" never re-read) or a blind box the pixels didn't confirm does not.
    const covered = (t) => have.some((b) => {
      if (b.fit === 'kept') return false;
      const x = Math.max(0, Math.min(t.x + t.w, b.x + b.w) - Math.max(t.x, b.x));
      const y = Math.max(0, Math.min(t.y + t.h, b.y + b.h) - Math.max(t.y, b.y));
      return x * y >= 0.6 * t.w * t.h;
    });
    const missing = only || textBlocks(o.px).filter((t) => !t.faded && !covered(t)).sort((a, b) => b.n - a.n).slice(0, MAX_RECOVER);
    if (!missing.length) return [];
    o.asked ||= new Set();
    for (const t of missing) o.asked.add(blockKey(t));
    o.say(`Dịch bù ${missing.length} khối chữ bị sót…`);
    const src = o.clean || img; // untainted copy: cropping a cross-origin <img> would throw
    const NW = src.naturalWidth, NH = src.naturalHeight;
    // All missed blocks go out as ONE image: the crops stacked with black bars between them, then each
    // returned box is mapped back to the crop it sits in. One API call instead of up to four (free tiers
    // allow ~15 a minute), and the model still reads every block at full resolution.
    const crops = missing.map((t) => ({ t, ...(() => {
      const padX = Math.max(t.w * 0.5, 4), padY = Math.max(t.h * 0.5, 3); // the block plus room for its bubble
      const x = Math.max(0, t.x - padX), y = Math.max(0, t.y - padY);
      const w = Math.min(100 - x, t.w + 2 * padX), h = Math.min(100 - y, t.h + 2 * padY);
      const sw = w / 100 * NW, sh = h / 100 * NH;
      const k = Math.min(2, 900 / Math.max(sw, sh)); // upscale small crops: tiny text reads better bigger
      return { x, y, w, h, sx: x / 100 * NW, sy: y / 100 * NH, sw, sh, cw: Math.round(sw * k), ch: Math.round(sh * k) };
    })() }));
    const GAP = 16;
    const sheet = document.createElement('canvas');
    sheet.width = Math.max(...crops.map((c) => c.cw));
    sheet.height = crops.reduce((n, c) => n + c.ch, 0) + GAP * (crops.length - 1);
    const sg = sheet.getContext('2d');
    sg.fillStyle = '#000'; sg.fillRect(0, 0, sheet.width, sheet.height);
    let top = 0;
    for (const c of crops) { c.top = top; sg.drawImage(src, c.sx, c.sy, c.sw, c.sh, 0, top, c.cw, c.ch); top += c.ch + GAP; }
    let found = [];
    try {
      // The page you are reading jumps the queue: without `urgent` its crop call went behind the pages queued
      // ahead of it and its missing bubbles appeared only after the next pages were done (user report). A "+"
      // press is always urgent. Judged now, not when the page started: you may have turned the page since.
      const r0 = rectOf(img), urgent = !!only || (r0.width > 0 && r0.bottom > 0 && r0.top < innerHeight && r0.right > 0 && r0.left < innerWidth);
      const r = await chrome.runtime.sendMessage({ type: 'translate', data: sheet.toDataURL('image/jpeg', 0.9).split(',')[1], mime: 'image/jpeg', w: sheet.width, h: sheet.height,
        context: have.map((b) => b.text).join('\n'), site: (o.series || series()).key, seriesLabel: (o.series || series()).label, part: true, tag: o.tag, urgent });
      o.recoverError = r.error || ''; // the reader's "+" says why nothing came back
      if (!r.error && r.bubbles?.length) {
        // Each crop was cut around ONE detected block, so the block's own rectangle is where its translation
        // goes - the model's coordinates only say which returned line belongs to which crop. Placing by the
        // model's box inside the crop lost lines (anchoring/dropping moved them off). A crop also shows bits
        // of neighbouring bubbles: keep the line(s) sitting on the block, else the one nearest to it.
        const mapped = r.bubbles.map((b) => {
          const cy = (b.y + b.h / 2) / 100 * sheet.height, cx = (b.x + b.w / 2) / 100 * sheet.width;
          const c = crops.find((q) => cy >= q.top && cy < q.top + q.ch && cx < q.cw);
          if (!c) return null; // on a black bar or past a narrow crop: not a real block
          return { b, c, px: c.x + cx / c.cw * c.w, py: c.y + (cy - c.top) / c.ch * c.h }; // centre in page %
        }).filter(Boolean);
        const placed = crops.flatMap((c) => {
          const mine = mapped.filter((m) => m.c === c);
          if (!mine.length) return [];
          const t = c.t, near = (m) => Math.hypot(m.px - (t.x + t.w / 2), m.py - (t.y + t.h / 2));
          const on = mine.filter((m) => m.px > t.x - t.w * 0.3 && m.px < t.x + t.w * 1.3 && m.py > t.y - t.h * 0.3 && m.py < t.y + t.h * 1.3);
          const pick = on.length ? on.sort((a, z) => a.py - z.py) : [mine.sort((a, z) => near(a) - near(z))[0]];
          const text = pick.map((m) => m.b.text).join(' ').trim();
          if (!text) return [];
          const first = pick[0].b;
          return [{ x: t.x, y: t.y, w: t.w, h: t.h, text, ...(first.src && { src: pick.map((m) => m.b.src).join(' ') }),
            ...(first.kind && { kind: first.kind }), ...(first.style && { style: first.style }), ...(first.sfx && { sfx: true }), rec: r.key, idx: r.bubbles.indexOf(first) }];
        });
        found = typeof fitBubbles === 'function' ? fitBubbles(pixels(o), placed, false) : placed;
        // A crop of a false block (a blood smudge on a bandage, live GPT 6b101d55/5) got an invented line ("Tôi…")
        // drawn as a blob over a face. On light paper real lettering is always verified by the fit; a recovered
        // line with no letters under it there came from nothing. (On dark art white text can't be verified: kept.)
        const lum = (b) => { const m = /(\d+),\s*(\d+),\s*(\d+)/.exec(b.bg || ''); return m ? 0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3] : 255; };
        found = found.filter((b) => !(b.fit === 'kept' && lum(b) > 200));
      }
    } catch { /* recovery is best-effort */ }
    if (o.cancelled) return []; // its note now holds "Dịch lại"
    o.status.remove();
    // a recovered box landing on text another box already holds is the model re-reading it: drop it
    return found.filter((b) => !covered({ x: b.x + b.w * 0.25, y: b.y + b.h * 0.25, w: b.w * 0.5, h: b.h * 0.5 }));
  }

  // Pages worth translating now, best first: visible (0), within one screen (1-2), hidden next pages (3+).
  // Anything else waits until you get near it, so reading costs only what you read.
  function next() {
    // Natural size alone isn't enough: MangaDex's avatar is 1065x1065 but shown at 40x40. Skip anything
    // rendered small; hidden (0-width) preloaded pages stay eligible through the AHEAD rule below.
    const pages = [], rects = [];
    for (const i of document.images) {
      if (!i.complete || i.naturalWidth < 400 || i.naturalHeight < 400) continue;
      const w = i.getBoundingClientRect().width, r = rectOf(i);
      if (w && w < 200) continue;
      // Only chapter pages cost tokens (live reports: the home page banner, a series page's covers). Not a
      // known chapter URL - MangaDex also moves to its home page without reloading - means: auto-started
      // tabs skip everything; a manual start only takes images shown like a reader page, portrait and at
      // least ~45% of the window wide (covers and chapter-list thumbnails never are).
      // portrait both as a file and as shown: the home page hero is a square file cropped into a wide strip
      if (!reader() && (window.__mdQuiet || i.naturalHeight < i.naturalWidth * 1.15 || r.height < r.width * 1.15 || r.width < innerWidth * 0.45)) continue;
      pages.push(i); rects.push(r);
    }
    const vh = innerHeight;
    const onScreen = (r) => r.width && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < innerWidth; // side by side readers too
    let cur = -1;
    rects.forEach((r, i) => { if (onScreen(r)) cur = i; }); // last page on screen
    // a page translated in advance needs its image: readers that load images late only fetched it once you were nearly there
    if (cur >= 0 && AHEAD) {
      const all = [...document.images], at = all.indexOf(pages[cur]) + 1;
      for (const i of all.slice(at, at + AHEAD)) if (i.loading === 'lazy') i.loading = 'eager';
    }
    let best = null;
    pages.forEach((img, idx) => {
      const r = rects[idx];
      let s = null;
      if (onScreen(r)) s = 0;
      else if (cur >= 0 && idx > cur && idx <= cur + AHEAD) s = idx - cur + (r.width ? 0.5 : 0.6);
      else if (r.width && AHEAD && r.right > 0 && r.left < innerWidth && r.bottom <= 0 && r.bottom > -vh) s = 1 + AHEAD; // just above: scrolling back
      if (img.dataset.mdDone) {
        // asked for already, no text yet: tell the queue when it comes on screen, or when you have gone past it
        const o = cur >= 0 && img.dataset.mdDone === '1' && overlays.find((x) => x.img === img && x.waiting);
        const seen = s === 0 ? true : s === null ? false : o?.seen;
        if (o && seen !== o.seen) { o.seen = seen; quiet({ type: 'rank', tag: o.tag, seen }); }
        return;
      }
      if (s !== null && (!best || s < best.s)) best = { img, s, prev: pages[idx - 1] };
    });
    return best;
  }

  // free: called once the page shows text - its polish waits its turn in the series and must not keep the next page unread
  async function translate(img, context, urgent, forced = false, free = () => {}) {
    img.dataset.mdDone = '1';
    const el = document.createElement('div');
    el.className = 'md-layer';
    const status = document.createElement('div');
    status.className = 'md-status';
    const o = { img, el, src: srcOf(img), status, busy: true, chapter: chapterOf(), tag: 'md-draft-' + Math.random().toString(36).slice(2) };
    // Huỷ: stop waiting for this page and drop its queued API call. A call already in flight finishes in
    // the background and lands in the cache, so "Dịch lại" later costs nothing.
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'md-retry ghost';
    cancelBtn.textContent = 'Huỷ';
    cancelBtn.title = 'Huỷ dịch trang này, các trang khác vẫn dịch';
    o.cancel = () => {
      if (!o.busy || o.cancelled) return;
      o.cancelled = true; o.busy = false;
      clearInterval(timer);
      quiet({ type: 'cancel', tag: o.tag });
      img.dataset.mdDone = 'cancel'; // not picked again until "Dịch lại", the popup or the shortcut
      const again = document.createElement('button');
      again.className = 'md-retry';
      again.textContent = 'Dịch lại';
      again.onclick = () => { window.__md.resume(); o.again(); };
      const draft = el.querySelector('.md-b'); // already up: keep it
      status.replaceChildren(draft ? 'Đã dừng ở bản nháp' : 'Đã huỷ dịch trang này', again);
      if (draft) el.append(status); else el.replaceChildren(status);
    };
    cancelBtn.onclick = (e) => { e.stopPropagation(); o.cancel(); };
    o.say = (text) => { if (!o.cancelled) { status.replaceChildren(text, cancelBtn); el.append(status); } };
    // drop this page's overlay and flag so next() picks it again ("Thử lại", a model switch, a failed page retried)
    const again = () => {
      const k = overlays.indexOf(o); // -1 if the reader already dropped this page; splice(-1) would hit another page
      if (k >= 0) overlays.splice(k, 1);
      el.querySelector('.editing')?.blur();
      if (o.lines) redo.set(img, { src: o.src, lines: o.lines, moves: o.moves });
      o.el.remove(); delete img.dataset.mdDone; pump();
    };
    o.again = again;
    const was = redo.get(img)?.src === o.src ? redo.get(img) : {};
    redo.delete(img);
    // Not sent to the AI (no text on the page, or the chapter is already Vietnamese): a small badge with an override.
    o.skip = (text, onForce) => {
      if (!overlays.includes(o)) return; // the answer came after the reader put another page in this <img>
      o.redraw = null;
      img.dataset.mdDone = 'skip'; // not '1': "Vẫn dịch" must be able to retry it
      status.textContent = text;
      const force = document.createElement('button');
      force.className = 'md-retry';
      force.textContent = 'Vẫn dịch';
      force.onclick = () => { // override once: mark translated and re-enter the pipeline
        onForce?.();
        const k = overlays.indexOf(o);
        if (k >= 0) overlays.splice(k, 1);
        o.el.remove();
        translate(img, context, urgent, true); // forced: skips the checks, straight to the API
      };
      status.append(force);
      el.replaceChildren(status);
      clearInterval(timer);
      o.busy = false;
    };
    const t0 = Date.now();
    const tick = () => o.say(`Đang dịch… ${Math.round((Date.now() - t0) / 1000)}s`);
    tick();
    const timer = setInterval(tick, 1000);
    document.body.append(el);
    overlays.push(o);
    place();
    // Draw the bubbles we have right now; used for the draft (fast first paint) and the final result.
    // quick: a streamed preview - no erasing (the heavy pixel work), the full answer redraws it properly
    const draw = (all, faded, quick) => {
      const list = window.__md.sfx ? number(all) : number(all).filter((t) => !t.sfx);
      o.lines = all;
      o.redraw = () => {
        pixels(o); draw(all, faded, quick);
        if (o.busy || o.cancelled) el.append(status); // still being polished, or stopped at the draft: keep its note and button
        o.offer?.();
      };
      el.replaceChildren();
      el.classList.toggle('manga-font', fontReady);
      const patches = document.createElement('div'); // erased source text, always below every translation
      patches.style.cssText = 'position:absolute;inset:0;pointer-events:none';
      el.append(patches);
      if (!list.length) { // say so instead of silently clearing the status
        status.textContent = o.marked ? 'AI chưa đọc được chữ trên trang này' : 'Không thấy chữ nào để dịch trên trang này';
        if (o.marked && !faded) { // the page does have lettering
          const reread = document.createElement('button');
          reread.className = 'md-retry'; reread.textContent = 'Đọc lại'; reread.onclick = again;
          status.append(reread);
        }
        el.append(status);
      }
      // tách các khung chồng nhau TRƯỚC khi vẽ (lỗi "khung dịch đè lên nhau" trong ảnh chụp)
      // Pixel-fitted boxes already sit on their own letters and never overlap (fit.js stops each one at its
      // neighbours); pushing them apart moved a translation off its bubble (real run: "Với lại…" shoved up
      // over the art, its Indonesian text left showing). Only raw model boxes still need separate().
      const separated = list.some((t) => t.fit) ? (typeof trimOverlaps === 'function' ? trimOverlaps(list) : list.slice()) : separate(list.slice());
      o.drawn = separated; // what the reader actually sees (unverified boxes may have been dropped here)
      separated.sort((a, z) => (a.text || '').length - (z.text || '').length); // still overlapping: longer text drawn on top
      // boxes without their own letter height (blind/anchored) borrow the page's typical one
      const lhs = separated.map((t) => t.lh).filter(Boolean).sort((a, z) => a - z);
      const pageLh = lhs.length ? lhs[lhs.length >> 1] : 0;
      const made = [], jobs = [];
      const gen = (o.drawGen = (o.drawGen || 0) + 1); // a newer draw (draft -> final) abandons this one's work
      o.settled = false;
      const blocks = o.px && typeof textBlocks === 'function' ? textBlocks(o.px) : [];
      for (const t of separated) {
        const b = document.createElement('div');
        // kind (from the model: bubble/box/art/sfx) decides the look: text drawn on the art gets a soft-edged
        // patch in the art's own colour instead of a hard rectangle, captions keep square corners
        b.className = 'md-b' + (t.style ? ' st-' + t.style : '') + (t.kind ? ' k-' + t.kind : '');
        if (t.bg) b.style.setProperty('--md-bg', t.bg);
        b.dataset.style = t.style || '';
        // Line breaks chosen for THIS bubble's shape (a narrow bubble gets short, few-word lines),
        // then white-space:pre-line renders them verbatim - the fit below only scales the font.
        // The browser wraps at the box's real width with balanced lines (text-wrap: balance). Pre-broken
        // lines from wrapText() were re-wrapped by CSS whenever the font cap left them wider than the box
        // (real run: "…đến đây / khi / hôm nay được / nghỉ / học…"); a word never splits mid-syllable.
        b.textContent = t.text;
        b.dataset.raw = t.text;
        if (!t.kind || t.kind === 'bubble') b.dataset.shape = '1';
        b.dataset.ar = t.w / t.h;
        if (t.lh || pageLh) b.dataset.lh = t.lh || pageLh;
        b.dataset.box = JSON.stringify([t.x, t.y, t.w, t.h]);
        b.title = 'Bấm để xem bản gốc, bấm lại để hiện bản dịch\nBấm đúp để sửa câu\nKéo để di chuyển, kéo mép để đổi cỡ, Alt+bấm để trả về chỗ cũ';
        b.tabIndex = 0; b.role = 'button'; // keyboard: Enter shows the original, F2 edits (a mouse press never focuses it: onpointerdown)
        Object.assign(b.style, { left: t.x + '%', top: t.y + '%', width: t.w + '%', height: t.h + '%' },
          t.bg && { background: t.bg, color: t.fg }); // dark/coloured bubbles keep their look
        if (faded) b.style.opacity = '.75';
        // Erase the source lettering itself (cleanPatch, fit.js) instead of covering it with a block: the
        // translation then sits on clean paper / continued screentone, like a real scanlation. Boxes the
        // pixels couldn't verify (kept) still get the coloured block.
        let patch = null, solid = null; // solid: the area a half-erased line covers with a panel instead
        const mine = o.moves?.[lineKey(spot(t))]; // where the reader put this line (drag), kept across reloads
        if (mine) {
          Object.assign(b.style, { left: mine[0] + '%', top: mine[1] + '%', width: mine[2] + '%', height: mine[3] + '%' });
          b.dataset.box = JSON.stringify(mine); b.dataset.ar = mine[2] / mine[3]; b.dataset.user = '1';
        }
        // Erasing and the slant are pixel work (~50-100ms a box): done in small chunks after the page is drawn,
        // so scrolling never freezes while a page is being translated (live report: the page stuttered)
        const addPatch = (c) => {
          patch?.remove();
          patch = document.createElement('canvas');
          patch.className = 'md-patch';
          patch.width = c.pw; patch.height = c.ph;
          patch.getContext('2d').putImageData(new ImageData(c.data, c.pw, c.ph), 0, 0);
          Object.assign(patch.style, { left: c.x + '%', top: c.y + '%', width: c.w + '%', height: c.h + '%' });
          patches.append(patch);
          b.classList.add('clean');
        };
        // A see-through (erased) box shows the page under it: moved off the spot it erased, its text sat on top of
        // source lettering nobody erased (live report: "chèn text không xoá text cũ, chồng chữ lên nhau"). A box you
        // placed stays see-through only while it mostly covers erased paper; otherwise it gets its solid panel back.
        const coverOwn = () => {
          if (!b.dataset.user) return;
          const [x, y, w, h] = JSON.parse(b.dataset.box);
          const r = patch && ['left', 'top', 'width', 'height'].map((k) => parseFloat(patch.style[k]) || 0);
          const ov = r ? Math.max(0, Math.min(x + w, r[0] + r[2]) - Math.max(x, r[0])) * Math.max(0, Math.min(y + h, r[1] + r[3]) - Math.max(y, r[1])) : 0;
          b.classList.toggle('clean', !!r && ov >= 0.7 * w * h);
        };
        // A line dropped onto lettering takes that bubble over the way the automatic pass would have placed it
        // (live report: a dragged line stayed a grey slab wider than its narrow bubble, the English still under it):
        // the letters under the drop are found, the box fitted to them, the source erased and the text laid inside
        // the bubble's outline. Dropped on the art, or nothing verifiable there: it stays exactly where it was put.
        // from: the box before the drag - lettering it already sat on is its own, so a nudge there is you fine-tuning
        // the spot, not a drop on a new bubble (live report: a nudged line jumped straight back). keep: only erase the
        // lettering under the box, never move it (a reload: the spot you chose stays exactly where you left it).
        const snap = ({ from, keep } = {}) => {
          if (!pixels(o) || typeof textBlocks !== 'function' || typeof fitBubbles !== 'function') return;
          const [x, y, w, h] = JSON.parse(b.dataset.box);
          const over = (k, q) => Math.max(0, Math.min(k.x + k.w, q[0] + q[2]) - Math.max(k.x, q[0])) * Math.max(0, Math.min(k.y + k.h, q[1] + q[3]) - Math.max(k.y, q[1]));
          // lettering another translation already holds is not free: two lines dropped near one bubble were both
          // snapped onto it and drawn over each other and its own line (live Gokuaku 4e141a79/20)
          const others = [...el.querySelectorAll('.md-b')].filter((q) => q !== b && q.dataset.box).map((q) => JSON.parse(q.dataset.box));
          // a third of a block under the drop is enough (half missed drops that only partly covered the lettering, live
          // report: the drag-snap "lúc chạy lúc không")
          const under = textBlocks(o.px).filter((k) => !k.faded && over(k, [x, y, w, h]) >= 0.3 * k.w * k.h && !others.some((q) => over(k, q) >= 0.3 * k.w * k.h));
          if (!under.length) return;
          if (from && under.every((k) => over(k, from) >= 0.3 * k.w * k.h)) return;
          const x0 = Math.min(...under.map((k) => k.x)), y0 = Math.min(...under.map((k) => k.y));
          const x1 = Math.max(...under.map((k) => k.x + k.w)), y1 = Math.max(...under.map((k) => k.y + k.h));
          // the blocks are verified lettering: when the fit can't confirm it (kept), the blocks themselves are the place
          let [f] = fitBubbles(o.px, [{ ...t, x: x0, y: y0, w: x1 - x0, h: y1 - y0 }], false);
          if (!f || !f.fit || f.fit === 'kept') f = { ...t, x: x0, y: y0, w: x1 - x0, h: y1 - y0, fit: 'block', core: [x0, y0, x1 - x0, y1 - y0], full: undefined };
          // then exactly what the automatic pass does with a line there (fit.js planLine): erase, bubble or room, size
          const near = [...el.querySelectorAll('.md-b')].filter((q) => q !== b && q.dataset.box).map((q) => { const [qx, qy, qw, qh] = JSON.parse(q.dataset.box); return { x: qx, y: qy, w: qw, h: qh }; });
          const p = planLine(o.px, f, [f, ...near], blocks, [f.x, f.y, f.w, f.h], false);
          if (p.patch) addPatch(p.patch);
          b.classList.toggle('md-edge', !!p.outline);
          if (keep) return;
          const box = p.box || [f.x, f.y, f.w, f.h];
          if (f.bg) { b.style.setProperty('--md-bg', f.bg); Object.assign(b.style, { background: f.bg, color: f.fg || '' }); }
          Object.assign(b.style, { left: box[0] + '%', top: box[1] + '%', width: box[2] + '%', height: box[3] + '%', transform: p.deg ? `rotate(${p.deg}deg)` : '' });
          b.dataset.box = JSON.stringify(box); b.dataset.ar = box[2] / box[3];
          if (f.lh) b.dataset.lh = f.lh;
          if (p.plain) { delete b.dataset.shape; b.classList.remove('shaped'); b.textContent = b.dataset.raw; }
        };
        const dress = () => {
          // a line you placed by hand: its lettering is under YOUR box (the snapped spot from a drop), not the model's
          // ...and when nothing is under it (nudged half off its lettering), its own source is still erased as usual: the
          // steps below never move a box you placed (live report: the English came back after a nudge and F5)
          const nearOwn = mine && mine[0] < t.x + t.w && t.x < mine[0] + mine[2] && mine[1] < t.y + t.h && t.y < mine[1] + mine[3];
          if (mine && !nearOwn) { snap({ keep: true }); if (patch) { coverOwn(); return; } } // dropped on another bubble: erase there
          // the decisions live in fit.js planLine (pixels only, measured offline by tests/live/placement.js)
          const p = planLine(o.px, t, separated, blocks, JSON.parse(b.dataset.box), !!b.dataset.user);
          if (p.patch) addPatch(p.patch);
          b.classList.toggle('md-edge', !!p.outline);
          if (p.bg) { b.style.setProperty('--md-bg', p.bg); Object.assign(b.style, { background: p.bg, color: p.fg || '' }); }
          if (p.box) {
            Object.assign(b.style, { left: p.box[0] + '%', top: p.box[1] + '%', width: p.box[2] + '%', height: p.box[3] + '%' }, p.deg && { transform: `rotate(${p.deg}deg)` });
            b.dataset.box = JSON.stringify(p.box); b.dataset.ar = p.box[2] / p.box[3];
          }
          if (p.limit === false) delete b.dataset.limit; else if (p.limit) b.dataset.limit = JSON.stringify(p.limit);
          if (p.plain) { delete b.dataset.shape; b.classList.remove('shaped'); b.textContent = b.dataset.raw; }
          b.classList.toggle('md-float', p.float); // no slab over the art (fit.js planLine)
          coverOwn();
        };
        // Erased first, then shown (live request: "xoá sạch rồi hãy đưa text vào"): the text appears once its source
        // lettering is gone, never over it while the erase work is still queued.
        if (!quick) { b.classList.add('md-wait'); jobs.push(() => { try { dress(); } finally { b.classList.remove('md-wait'); } }); }
        // Drag a translation to move it, Shift+drag to resize it. The spot is kept for this page and teaches the
        // extension where this model's boxes tend to land (background.js learnPlacement).
        let dragged = false;
        // Resize by grabbing an edge or a corner (the old way - Shift held before pressing, bottom-right corner only,
        // text re-laid only on release - was hard to find and to aim, live request). Shift+drag still works.
        const edges = (ev) => {
          const r = b.getBoundingClientRect(), z = Math.min(10, r.width / 4, r.height / 4);
          return { l: ev.clientX - r.left < z, r: r.right - ev.clientX < z, t: ev.clientY - r.top < z, b: r.bottom - ev.clientY < z };
        };
        const CURSOR = { lt: 'nwse-resize', rb: 'nwse-resize', rt: 'nesw-resize', lb: 'nesw-resize', l: 'ew-resize', r: 'ew-resize', t: 'ns-resize', b: 'ns-resize' };
        const cursorOf = (ed) => CURSOR[(ed.l ? 'l' : ed.r ? 'r' : '') + (ed.t ? 't' : ed.b ? 'b' : '')] || '';
        b.addEventListener('pointermove', (ev) => { if (!b.classList.contains('dragging') && !b.classList.contains('editing')) b.style.cursor = cursorOf(edges(ev)); });
        b.addEventListener('pointerleave', () => { if (!b.classList.contains('dragging')) b.style.cursor = ''; });
        b.onpointerdown = (e) => {
          if (b.classList.contains('editing') || e.button !== 0) return;
          // the reader under the box must not take this drag too (MangaDex dimmed the page and opened a side preview)
          e.preventDefault(); e.stopPropagation();
          b.endDrag?.(); // a drag whose release never arrived (pointer lost): drop its listeners first
          try { b.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
          // start from the box as shown, not dataset.box: the auto-fit and harmonize widen a box on screen only, and
          // dragging from the smaller stored box shrank the text the moment it moved (live report)
          const L = el.getBoundingClientRect(), sx = e.clientX, sy = e.clientY;
          let ed = edges(e);
          if (e.shiftKey && !cursorOf(ed)) ed = { r: true, b: true }; // Shift+drag anywhere: bottom-right corner
          const resize = !!cursorOf(ed);
          const [x0, y0, w0, h0] = ['left', 'top', 'width', 'height'].map((k, i) => parseFloat(b.style[k]) || JSON.parse(b.dataset.box)[i]);
          dragged = false;
          let frame = 0;
          const mv = (ev) => {
            if (!dragged && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return; // a click, not a drag
            if (!dragged && resize) { b.dataset.user = '1'; delete b.dataset.limit; delete b.dataset.grown; delete b.dataset.grownK; } // the size is yours now
            dragged = true; b.classList.add('dragging');
            const dx = (ev.clientX - sx) / L.width * 100, dy = (ev.clientY - sy) / L.height * 100;
            let box = [x0 + dx, y0 + dy, w0, h0];
            if (resize) { // the edge you hold follows the pointer, the opposite one stays put
              // never smaller than a readable box: a box dragged down to a sliver lost its text from sight (live report)
              const w = Math.max(4, ed.l ? w0 - dx : ed.r ? w0 + dx : w0), h = Math.max(3, ed.t ? h0 - dy : ed.b ? h0 + dy : h0);
              box = [ed.l ? x0 + w0 - w : x0, ed.t ? y0 + h0 - h : y0, w, h];
            }
            Object.assign(b.style, { left: box[0] + '%', top: box[1] + '%', width: box[2] + '%', height: box[3] + '%' });
            b.dataset.box = JSON.stringify(box);
            // the text follows the new size while you drag, once a frame
            if (resize && !frame) frame = requestAnimationFrame(() => { frame = 0; b.dataset.ar = box[2] / box[3]; fit(b); });
          };
          const end = () => { cancelAnimationFrame(frame); removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', end); b.endDrag = null; b.classList.remove('dragging'); b.style.cursor = ''; };
          const up = () => {
            end();
            if (!dragged) return;
            b.dataset.user = '1'; b.style.transform = '';
            delete b.dataset.limit; delete b.dataset.grown; delete b.dataset.grownK;
            const fs0 = parseFloat(b.style.fontSize) || 0, dropped = b.dataset.box;
            if (!resize) snap({ from: [x0, y0, w0, h0] }); // a size you set by hand is kept as drawn
            let box = JSON.parse(b.dataset.box);
            b.dataset.ar = box[2] / box[3];
            fit(b);
            // the snap found only a small piece of lettering there and the text shrank to a dot (live report: "I can't
            // tell where it went"): the line stays where you dropped it, at its size
            if (b.dataset.box !== dropped && parseFloat(b.style.fontSize) < Math.max(10, fs0 * 0.6)) {
              box = JSON.parse(dropped);
              Object.assign(b.style, { left: box[0] + '%', top: box[1] + '%', width: box[2] + '%', height: box[3] + '%' });
              b.dataset.box = dropped; b.dataset.ar = box[2] / box[3];
              fit(b);
            }
            coverOwn();
            (o.moves ||= {})[lineKey(spot(t))] = box;
            quiet({ type: 'move', key: o.key, text: spot(t), box });
          };
          addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', end);
          b.endDrag = end;
        };
        b.onclick = (e) => {
          if (dragged) { dragged = false; return; }
          if (e.altKey && b.dataset.user) { // Alt+click: undo your drag, the line goes back to its automatic spot
            delete o.moves?.[lineKey(spot(t))];
            quiet({ type: 'move', key: o.key, text: spot(t), box: null });
            o.redraw();
            return;
          }
          if (b.classList.contains('editing')) return;
          b.ariaPressed = String(b.classList.toggle('off')); patch?.classList.toggle('off', b.classList.contains('off'));
        };
        // Double-click: fix the line. The fix replaces it in the cache and becomes an example the AI imitates
        // on the next pages of this series.
        b.ondblclick = (e) => {
          e.stopPropagation();
          b.classList.remove('off'); b.ariaPressed = 'false'; patch?.classList.remove('off');
          b.classList.add('editing'); b.classList.remove('shaped');
          b.textContent = b.dataset.raw; b.contentEditable = 'plaintext-only'; b.role = 'textbox';
          b.focus();
          toast('Sửa câu dịch: Enter hoặc bấm ra ngoài để lưu, Esc để bỏ.');
          const done = (save) => {
            b.contentEditable = 'false'; b.classList.remove('editing'); b.role = 'button';
            const fix = b.textContent.replace(/\s+/g, ' ').trim();
            if (save && fix && fix !== t.text) {
              toast('Đã lưu. AI sẽ theo cách sửa này ở các trang sau.');
              quiet({ type: 'correct', site: (o.series || series()).key, seriesLabel: (o.series || series()).label, key: t.rec || o.key, src: t.src || '', ai: t.text, idx: t.idx, n: t.n, fix }); // a recovered line is stored with its crop, not with the page
              const kept = list.find((x) => x !== t && x.text === t.text && x.n === t.n); // t is a copy (trimOverlaps): a redraw brought the old words back
              if (kept) Object.assign(kept, { text: fix, n: 1, ...(!o.key && { fix }) }); // no key: still a draft, the final text takes it over
              const was = lineKey(spot(t)), at = lineKey(fix); // a line you had also moved keeps its spot
              if (o.moves?.[was] && at !== was) {
                o.moves[at] = o.moves[was]; delete o.moves[was];
                if (t.rec) quiet({ type: 'move', key: o.key, text: fix, box: o.moves[at] }); // spots are all kept with the page
              }
              Object.assign(t, { text: fix, n: 1, ...(!o.key && { fix }) }); b.dataset.raw = fix;
            }
            b.textContent = b.dataset.raw; fit(b);
          };
          b.onblur = () => { b.onblur = null; done(true); };
        };
        b.onkeydown = (k) => {
          if (b.classList.contains('editing')) {
            k.stopPropagation(); // the reader's shortcuts: an arrow key turned the page mid-edit
            if (k.key === 'Enter' && !k.shiftKey) { k.preventDefault(); b.blur(); }
            if (k.key === 'Escape') { b.textContent = t.text; b.blur(); }
          } else if (k.key === 'Enter' || k.key === ' ' || k.key === 'F2') {
            k.preventDefault(); k.stopPropagation();
            if (k.key === 'F2') b.ondblclick(k); else b.click();
          }
        };
        made.push(b);
      }
      // Opaque blocks (boxes whose source text couldn't be erased) go UNDER every transparent one: a white
      // block drawn later sat on top of a neighbour's translation and hid it (live reports). Within each
      // group the order stays: longer text on top.
      made.sort((a, z) => a.classList.contains('clean') - z.classList.contains('clean'));
      el.append(...made);
      o.fitW = null; // force a fit for the new bubbles
      place();
      const step = () => {
        if (o.drawGen !== gen || !el.isConnected) return; // (a cancelled page keeps its draft: finish drawing it)
        const t0 = performance.now();
        while (jobs.length && performance.now() - t0 < 12) jobs.shift()(); // ~one frame of work, then let the page breathe
        if (jobs.length) { setTimeout(step, 0); return; }
        // all patches in: opaque blocks go under the transparent (erased) ones again, then re-lay the text
        const order = made.slice().sort((a, z) => a.classList.contains('clean') - z.classList.contains('clean'));
        for (const m of order) if (m.isConnected) el.append(m);
        o.fitW = null; o.settled = true;
        place();
      };
      setTimeout(step, 0);
    };
    try {
      if (!forced && await chapterVi()) { o.skip(VI_SKIP, () => viForced.add(chapterOf())); return; }
      const { msg, clean, ...enc } = await encode(img);
      o.clean = clean; // none: the page's pixels can't be read at all
      o.px = enc.px; delete enc.px; // held by o only, so place() can free it
      const px = !!o.px;
      o.marked = !!msg.marks;
      // Textless pages (cover art, full-page illustrations) cost a full API call for nothing.
      // The pixel detector runs locally on the same ImageData the fit already uses; when it says
      // no text, show a small badge with an override instead of calling the model. A tainted
      // canvas (px == null) can't be checked, so those pages always translate. A page with a text block found for the
      // numbered frames is never skipped: hasText alone dropped 13 of 107 pages with a single line on them.
      if (px && typeof hasText === 'function' && window.__md.textOnly && !forced && !msg.marks && !hasText(o.px).has) {
        o.skip('Trang không có chữ - bỏ qua để tiết kiệm lượt gọi');
        return;
      }
      // Draft-first: open a port so the worker can push the read pass's boxes the moment they
      // exist, then swap in the polished text when it lands. Visible page = 1 call to first paint.
      o.series = await seriesNow();
      if (o.cancelled || !overlays.includes(o)) return; // stopped, or the page was turned, while its image was being read: not sent
      const portName = o.tag;
      const port = chrome.runtime.connect({ name: portName });
      let stage = 'waiting'; // waiting -> draft -> final: a late draft must never overwrite the final
      // Streamed preview: bubbles appear as the model finishes writing each one (live request: faster text). Each is
      // fitted once on arrival, the page is redrawn at most every 300ms, and nothing is erased until the full read.
      const previewed = [];
      // A line dragged or reworded while a preview or draft was showing: the page had no cache entry yet, so nothing was
      // saved, and the next text put it back (live report). Polish rewrites the words, never
      // the source text or the box: found by both. A line split over bubbles needs its box, the piece is not the sentence.
      const carry = (list, saved) => {
        const moves = { ...was.moves, ...o.moves }, pairs = [];
        o.moves = { ...saved };
        number(list);
        for (const d of [...(was.lines || []), ...(o.lines || [])]) {
          const box = moves[lineKey(spot(d))], same = list.filter((x) => (x.src || '') === (d.src || ''));
          const ln = same.find((x) => Math.abs(x.x - d.x) < 0.5 && Math.abs(x.y - d.y) < 0.5) || same.find((x) => x.idx === d.idx && !x.split && !d.split);
          if (!ln || (!box && !d.fix)) continue;
          if (d.fix && d.fix !== ln.text) { if (o.key) quiet({ type: 'correct', key: o.key, src: ln.src || '', ai: ln.text, idx: ln.idx, n: ln.n, fix: d.fix }); ln.text = d.fix; }
          if (d.fix) ln.fix = d.fix;
          if (box) pairs.push([ln, box]);
        }
        number(list); // the words changed: count again before the spots are stored under them
        for (const [ln, box] of pairs) { o.moves[lineKey(spot(ln))] = box; if (o.key) quiet({ type: 'move', key: o.key, text: spot(ln), box }); }
      };
      let previewAt = 0, previewTimer = 0;
      const showPreview = () => {
        previewTimer = 0;
        if (stage !== 'waiting' || o.cancelled) return;
        previewAt = Date.now();
        draw(previewed, true, true);
      };
      const draft = new Promise((res) => {
        port.onMessage.addListener((m) => {
          if (m.type !== 'draft') return;
          if (!m.partial) { clearTimeout(previewTimer); res(m.bubbles); return; }
          if (stage !== 'waiting' || o.cancelled || !px || typeof fitBubbles !== 'function' || m.bubbles.length <= previewed.length) return;
          previewed.push(...fitBubbles(pixels(o), tagged(m.bubbles).slice(previewed.length)));
          if (!previewTimer) previewTimer = setTimeout(showPreview, Math.max(0, 300 - (Date.now() - previewAt)));
        });
      });
      if (!window.__mdQuiet && !boundKey && o.series.key !== SITE) boundKey = o.series.key;
      o.waiting = !forced; o.seen = urgent || undefined;
      const final = chrome.runtime.sendMessage({ type: 'translate', ...msg, context, site: o.series.key, seriesLabel: o.series.label, urgent, draftPort: portName, ...(forced && { noVi: true }) })
        .finally(() => { stage = 'final'; o.waiting = false; try { port.disconnect(); } catch { /* already gone */ } });
      let early = null; // the missed-text pass, started on the draft's boxes while polish still runs
      draft.then((bubbles) => { // read pass done, polish still running: show the draft now
        o.waiting = false;
        if (overlays.includes(o)) texts.set(img, bubbles.map((b) => b.text).join('\n')); // the next page is read now: context for it
        free();
        if (stage !== 'waiting' || o.cancelled || !px || typeof fitBubbles !== 'function') return;
        stage = 'draft';
        const fitted = fitBubbles(pixels(o), tagged(bubbles));
        el.querySelector('.editing')?.blur();
        carry(fitted);
        draw(fitted, true);
        // polish changes words, never boxes: what the draft misses the final misses too. Starting the crop
        // call now saves a whole API round trip per page (live GPT run: read 21s + polish 15s + crops after)
        if (window.__md.recover) early = recover(img, fitted, o).catch(() => []);
        clearInterval(timer);
        o.say('Đang trau chuốt văn phong…');
      }).catch(() => {});
      const res = await final;
      if (o.cancelled) return;
      // the model was changed in the settings while this page waited for the old one: translate it again, quietly
      if (res.restart) { if (overlays.includes(o)) again(); return; } // (the <img> shows another page now: it has its own request)
      if (res.error) throw new Error(res.error);
      if (res.vi) { // the model read Vietnamese: this page stays as it is, and so does the rest of the chapter
        const ch = o.chapter;
        viChapters.add(ch);
        const force = () => { viChapters.delete(ch); viForced.add(ch); };
        for (const x of overlays) if (x !== o && x.chapter === ch && x.busy && !x.cancelled) { x.cancel(); x.skip(VI_SKIP, force); } // their queued calls go too
        o.skip(VI_SKIP, force);
        return;
      }
      if (!overlays.includes(o)) return; // another page is in this <img> now, its lines are not that page's context
      el.querySelector('.editing')?.blur(); // saves what you are typing before the final text replaces the draft
      o.key = res.key;
      // the polish pass kept failing: the draft is shown and the AI learnt nothing from this page - say so,
      // once per kind of error (a reopen polishes it again without resending the image)
      if (res.unpolished && !shownWhy.has(res.reason)) {
        shownWhy.add(res.reason);
        toast(`Chưa trau chuốt được trang này nên AI chưa học xưng hô/tên từ nó (${res.reason || 'lỗi model'}). Mở lại trang để thử lại - ảnh không bị gửi lại.`);
      }
      // snap boxes to the real bubbles and take their colours (fit.js, injected before this file)
      res.bubbles = tagged(res.bubbles);
      if (px && typeof fitBubbles === 'function') res.bubbles = fitBubbles(pixels(o), res.bubbles);
      carry(res.bubbles, res.moves);
      draw(res.bubbles);
      texts.set(img, res.bubbles.map((t) => t.text).join('\n'));
      if (px && window.__md.recover) {
        // Round 2 only when round 1 dropped a misplaced duplicate: that box sat on a bubble of its own
        // (live Sangeki run: "POR CUÁNTO..." left bare after its merged line moved to "VENDIÓ…").
        for (let round = 0, dropped = 0; round < 2 && (round === 0 || dropped) && !o.cancelled; round++) {
          const extra = round === 0 && early ? await early : await recover(img, res.bubbles, o);
          dropped = absorb(extra);
        }
      }
      o.offer = offerMissing;
      offerMissing();
      // Recovered lines join the page: re-reads of an existing line are folded into it, a line the page pass
      // put in the wrong place gives way to the crop's copy. Returns how many page lines were dropped.
      function absorb(extra) {
        const before = res.bubbles.length;
        let lost = 0;
        if (extra.length && !o.cancelled) {
          // The model often merges two neighbouring bubbles into one line and leaves the second bubble's
          // text untranslated; the recovered crop then repeats that part (live Sangeki run: "Thôi nào,
          // Roka. Giúp tớ một tay đi chứ." shown twice). Keep it in its own bubble only.
          // Same sentence twice = the page pass put that line in the wrong place (live Sangeki run: on a
          // character's hair beside the bubble) and the crop found its real bubble; the crop sits on verified
          // lettering, so it wins and the misplaced copy goes.
          const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
          // A recovered crop that only re-reads part of a caption the page pass already translated (it covered
          // the caption only partly, live GPT run: "Santa-sama được triệu hồi…" drawn twice, a narrow strip
          // "Nhưng... có... vấn đề..." beside "Nhưng chuyện đó lại có một vấn đề..."): same words nearby =
          // the same text. The page line stays (it was polished with context) and grows over the crop's
          // block, so its source letters get erased too; the crop's copy goes.
          const words = (t) => String(t || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
          const similar = (a, b) => {
            const A = words(a), B = new Set(words(b));
            if (A.length < 2 || B.size < 2) return false;
            return A.filter((w) => B.has(w)).length / Math.min(A.length, B.size) >= 0.6;
          };
          const near = (x, b) => x.x < b.x + b.w * 1.5 && x.x + x.w > b.x - b.w * 0.5 && x.y < b.y + b.h * 1.5 && x.y + x.h > b.y - b.h * 0.5;
          extra.splice(0, extra.length, ...extra.filter((x) => {
            const dup = res.bubbles.find((b) => norm(b.text) !== norm(x.text) && near(x, b) && (similar(x.text, b.text) || similar(x.src, b.src)));
            // the same sentence already translated and verified anywhere else on the page: the crop (cut around a
            // false block - collar ruffles, live GPT 6b101d55/5) only re-read a bit of that bubble. Drop it.
            if (!dup) return !res.bubbles.some((b) => b.fit && b.fit !== 'kept' && norm(b.text) !== norm(x.text) && similar(x.text, b.text));
            const f = dup.full || dup, x0 = Math.min(f.x, x.x), y0 = Math.min(f.y, x.y);
            dup.full = { ...f, x: x0, y: y0, w: Math.max(f.x + f.w, x.x + x.w) - x0, h: Math.max(f.y + f.h, x.y + x.h) - y0 };
            if (dup.fit === 'kept') Object.assign(dup, { x: x.x, y: x.y, w: x.w, h: x.h, fit: x.fit }); // the crop found its real place
            return false;
          }));
          // a crop that copied back a line already verified on the page (the crop prompt asks for that when its
          // text only continues that line): the line stays where it is and also erases the crop's lettering
          extra.splice(0, extra.length, ...extra.filter((x) => {
            const same = res.bubbles.find((b) => b.fit && b.fit !== 'kept' && norm(b.text) === norm(x.text));
            if (!same) return true;
            const f = same.full || same, x0 = Math.min(f.x, x.x), y0 = Math.min(f.y, x.y);
            same.full = { ...f, x: x0, y: y0, w: Math.max(f.x + f.w, x.x + x.w) - x0, h: Math.max(f.y + f.h, x.y + x.h) - y0 };
            return false;
          }));
          // Same sentence twice = the page line was misplaced - for a real sentence. Short cries ("Hư…", "Hả…", "Ha…")
          // repeat all over a page: the crop's "Hư…" deleted the right "Hư…" in another bubble and stacked a second one
          // on its own spot (live Inbi ch.4/7). A short one that lands on a line already saying it is just dropped.
          const ovl = (a, z) => Math.max(0, Math.min(a.x + a.w, z.x + z.w) - Math.max(a.x, z.x)) * Math.max(0, Math.min(a.y + a.h, z.y + z.h) - Math.max(a.y, z.y));
          extra.splice(0, extra.length, ...extra.filter((x) => norm(x.text).length >= 8 || !res.bubbles.some((b) => norm(b.text) === norm(x.text) && ovl(x, b) > 0.3 * Math.min(x.w * x.h, b.w * b.h))));
          const again = new Set(extra.map((x) => norm(x.text)).filter((k) => k.length >= 8));
          res.bubbles = res.bubbles.filter((b) => !again.has(norm(b.text)));
          lost = before - res.bubbles.length;
          for (const x of extra) for (const b of res.bubbles) {
            const t = (x.text || '').trim();
            if (t.length >= 6 && b.text !== t && b.text.includes(t)) b.text = b.text.replace(t, '').replace(/\s{2,}/g, ' ').trim();
          }
          res.bubbles = res.bubbles.filter((b) => /[\p{L}\p{N}]/u.test(b.text)).concat(extra);
          draw(res.bubbles);
          texts.set(img, res.bubbles.map((t) => t.text).join('\n'));
        }
        return lost;
      }
      // A faint "+" on lettering still left untranslated, so the reader can ask for that spot alone (live
      // request). Only where the pixels are sure: a dialogue-sized block (6+ letters) that no translation
      // touches, that sits on clean paper, and that the automatic pass hasn't already shown to the AI.
      function offerMissing() {
        let px = pixels(o);
        if (!px || typeof textBlocks !== 'function' || o.cancelled) return;
        el.querySelectorAll('.md-miss').forEach((m) => m.remove());
        const over = (t, b) => Math.max(0, Math.min(t.x + t.w, b.x + b.w) - Math.max(t.x, b.x)) * Math.max(0, Math.min(t.y + t.h, b.y + b.h) - Math.max(t.y, b.y));
        // lettering sits on paper: most of a ring around the block is plain light (hair, dark art are not)
        const onPaper = (t) => {
          const W = px.width, H = px.height, d = px.data, pad = Math.max(3, t.h / 100 * H * 0.6);
          const x0 = Math.max(0, Math.floor(t.x / 100 * W - pad)), x1 = Math.min(W, Math.ceil((t.x + t.w) / 100 * W + pad));
          const y0 = Math.max(0, Math.floor(t.y / 100 * H - pad)), y1 = Math.min(H, Math.ceil((t.y + t.h) / 100 * H + pad));
          const ix0 = t.x / 100 * W, ix1 = (t.x + t.w) / 100 * W, iy0 = t.y / 100 * H, iy1 = (t.y + t.h) / 100 * H;
          let n = 0, light = 0;
          for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
            if (x >= ix0 && x < ix1 && y >= iy0 && y < iy1) continue;
            const i = (y * W + x) * 4; n++;
            if (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] > 215) light++;
          }
          return n > 0 && light >= 0.6 * n;
        };
        // the AI already looked at it (automatic recovery) and found no text: not offered again
        // 12+ letters: real dialogue blocks measured 12-125, the drawing that fooled the detector 6-8
        // inside a closed speech bubble (its own outline found around the letters): text for sure, even where the
        // AI already looked and came back empty (live report: two English bubbles left, no button shown)
        const inBubble = (t) => typeof cleanPatch === 'function' && !!cleanPatch(px, { x: t.x, y: t.y, w: t.w, h: t.h, kind: 'bubble', bg: 'rgb(255,255,255)' })?.inner;
        const shown = o.drawn || res.bubbles;
        const open = textBlocks(px).filter((t) => !t.faded && t.n >= 12 && onPaper(t)
          && !shown.some((b) => over(t, b) > 0.3 * t.w * t.h || over(t, b.full || b) > 0.3 * t.w * t.h)
          && (!o.asked?.has(blockKey(t)) || inBubble(t)));
        for (const t of open.slice(0, 6)) {
          const m = document.createElement('button');
          m.className = 'md-miss';
          m.textContent = '+';
          m.title = 'Còn chữ chưa dịch ở đây. Bấm để dịch riêng chỗ này';
          m.ariaLabel = m.title;
          Object.assign(m.style, { left: t.x + t.w / 2 + '%', top: t.y + t.h / 2 + '%' });
          m.onclick = async (e) => {
            e.stopPropagation();
            m.disabled = true; m.textContent = '…';
            const extra = await recover(img, res.bubbles, o, [t]).catch(() => []);
            if (extra.length) { absorb(extra); offerMissing(); return; }
            if (o.recoverError) { // API trouble (quota, network): keep the button for another try
              m.disabled = false; m.textContent = '+';
              toast('Lỗi: ' + String(o.recoverError).split('\n')[0].slice(0, 120));
              return;
            }
            m.remove(); toast('Không thấy chữ cần dịch ở chỗ đó');
          };
          el.append(m);
        }
        px = null; // the buttons' handlers keep this scope alive: 7 MB a page that place() could not free
      }
    } catch (e) {
      if (o.cancelled) return;
      // The extension was reloaded/updated under this page: this script can't reach it any more and retrying
      // can't help (live report: "Extension context invalidated" with a useless Thử lại button).
      if (/context invalidated|Extension context/i.test(String(e.message))) {
        stopped = true;
        status.textContent = 'Extension vừa được cập nhật - bấm F5 để dịch tiếp';
        el.replaceChildren(status);
        return;
      }
      status.textContent = 'Chưa dịch được trang này. ' + String(e.message).split('\n')[0].slice(0, 160);
      status.title = String(e.message);
      const retry = document.createElement('button');
      retry.className = 'md-retry';
      retry.textContent = 'Thử lại';
      retry.onclick = () => { window.__md.resume(); again(); }; // covers timeouts too; also after "Dừng": it only took the message away
      o.failed = true; o.redraw = null;
      status.append(retry);
      el.replaceChildren(status);
      if (overlays.includes(o)) img.dataset.mdDone = 'err'; // no auto-retry loop; the button (or popup) retries
    } finally {
      clearInterval(timer);
      o.busy = false;
    }
  }

  let stopped = false, held = false; // held: stopped by you (popup), not by leaving the series
  // A manual start (button/shortcut, not a site set to auto-translate) belongs to the series it was pressed
  // on: moving to another series, the home page or a series' info page stops translating until the button is
  // pressed again - no tokens spent on something you didn't ask for (live request). The next page or chapter
  // of the same series carries on. MangaDex changes the URL without reloading, so every URL change is checked
  // before the next page is picked.
  let boundKey = null, boundPath = '', lastUrl = location.href, checking = false;
  const leftSeries = (why) => {
    stop();
    toast(why + ' - bấm nút Dịch Manga (hoặc Alt+Shift+D) để dịch tiếp.');
  };
  const checkPlace = async () => {
    checking = true;
    try {
      if (!reader() && location.pathname !== boundPath && (pathOf() === location.pathname || pathOf() !== boundPath.replace(/\/\d+\/?$/, ''))) { leftSeries('Đã dừng dịch vì bạn rời trang đọc truyện'); return; }
      const s = await seriesNow();
      if (boundKey && s.key !== boundKey && s.key !== SITE) leftSeries('Đã dừng dịch vì bạn chuyển sang bộ truyện khác');
    } finally { checking = false; }
  };
  let ready = false; // your switches have been read: a page judged by the defaults could be skipped or paid for against them
  function pump() {
    if (!stopped && !window.__mdQuiet && location.href !== lastUrl) { lastUrl = location.href; checkPlace().then(() => pump()); return; }
    if (checking || !ready) return;
    // extension reloaded/updated under this tab: every chrome.* call now throws, so stop picking pages
    if (!stopped && !alive()) { stopped = true; toast('Extension vừa được cập nhật - bấm F5 để dịch tiếp'); return; }
    while (!stopped) {
      const n = next();
      if (!n || (active >= MAX_PARALLEL && n.s !== 0)) return; // the page on screen never waits for the ones before it
      active++;
      let held = true;
      const free = () => { if (held) { held = false; active--; pump(); } };
      // context = previous page's lines if already translated; never wait for it
      translate(n.img, (n.prev && texts.get(n.prev)) || '', n.s === 0, false, free).finally(free);
    }
  }

  document.addEventListener('scroll', () => { place(); pump(); }, { capture: true, passive: true });
  document.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') pump(); }, true); // new page image loaded
  addEventListener('resize', place);
  setInterval(() => { place(); pump(); }, 700); // page flips by keyboard/click don't scroll

  // SFX toggle from the popup: each page is drawn again from its own lines - no API call, no page flip, works on drafts
  // too. (Taking only the text away left the erased art as a blank spot, and switching back on brought nothing back.)
  const setSfx = (on) => {
    window.__md.sfx = on;
    for (const o of overlays) if (o.lines?.some((t) => t.sfx)) o.stale = true; // place() redraws it once it is near the screen
    place();
  };

  // Dừng dịch cả tab (popup): cancel every page in progress and stop picking new ones. Pages already
  // translated stay on screen. resume() (popup/shortcut again, or "Dịch lại" on a page) starts again.
  const stop = () => { stopped = true; for (const o of overlays) o.cancel?.(); };
  const bindHere = () => { // the series on screen when the button is pressed
    if (window.__mdQuiet) return;
    lastUrl = location.href; boundPath = location.pathname; // a site whose chapter address isn't recognised: flips to another page number stay in it
    seriesNow().then((s) => { if (s.key !== SITE) boundKey = s.key; }, () => {});
  };
  const resume = (rebind) => { stopped = held = false; if (rebind) { boundKey = null; bindHere(); } };
  // Comic lettering font (Mali, OFL, full Vietnamese) bundled with the extension. Loaded as bytes through
  // FontFace, not a url(): the manga site's CSP font-src can't block an ArrayBuffer. "system" = old look.
  let fontReady = false;
  const loadFont = async () => {
    try {
      const { font = 'manga' } = await chrome.storage.local.get('font');
      if (font === 'system' || !chrome.runtime.getURL) return;
      for (const [file, weight] of [['fonts/Mali-SemiBold.ttf', '600'], ['fonts/Mali-Bold.ttf', '800']]) {
        const buf = await (await fetch(chrome.runtime.getURL(file))).arrayBuffer();
        const face = new FontFace('MangaDich', buf, { weight });
        await face.load();
        document.fonts.add(face);
      }
      fontReady = true;
      for (const o of overlays) { o.el.classList.add('manga-font'); o.fitW = null; }
      place();
    } catch { /* system font */ }
  };
  loadFont();

  // for the popup: the pages this reader has loaded, by what became of them (mdDone is '1' from the start: busy comes first)
  const progress = () => {
    const n = { running: !stopped, busy: 0, done: 0, failed: 0, cancelled: 0, skipped: 0 };
    for (const o of overlays) n[o.busy ? 'busy' : { err: 'failed', cancel: 'cancelled', skip: 'skipped' }[o.img.dataset.mdDone] || 'done']++;
    return n;
  };
  bindHere();
  window.__md = { overlays, pump, setSfx, stop: () => { held = true; stop(); }, resume, held: () => held, running: () => !stopped, progress, textOnly: true, sfx: true, recover: true, site: SITE };
  chrome.storage.local.get(['sfx', 'textOnly', 'recover', 'ahead', 'skipVi', 'accent']).then((s) => {
    setTint(s.accent);
    window.__md.skipVi = s.skipVi ?? true;
    AHEAD = s.ahead ?? 2;
    window.__md.sfx = s.sfx ?? true;
    window.__md.textOnly = s.textOnly ?? true;
    window.__md.recover = s.recover ?? true;
  }).catch(() => {}).then(() => { ready = true; pump(); });
  // the popup flips the switches while this script keeps running: apply them live
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.accent) setTint(ch.accent.newValue);
    if (ch.sfx) setSfx(ch.sfx.newValue ?? true);
    if (ch.textOnly) window.__md.textOnly = ch.textOnly.newValue ?? true;
    if (ch.recover) window.__md.recover = ch.recover.newValue ?? true;
    if (ch.skipVi) window.__md.skipVi = ch.skipVi.newValue ?? true;
    // a new model / key / provider: pages that failed with the old one try again with it (the worker hands back the
    // ones still waiting on the old model by itself, see background.js settingsAbort)
    if (['provider', 'models', 'keys', 'bases', 'polishModels'].some((k) => k in ch)) for (const o of overlays.slice()) if (o.failed && !o.busy) o.again();
    if (ch.ahead) { AHEAD = ch.ahead.newValue ?? 2; pump(); }
  });
  // small self-dismissing notice instead of alert(): never blocks the page; silent on auto-started sites
  let note = null; // one at a time: they share the same corner
  const toast = (text) => {
    note?.remove();
    const t = note = document.createElement('div');
    t.role = 'status';
    t.textContent = text;
    t.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:320px;padding:10px 14px;border-radius:10px;'
      + 'background:#1c1f22f0;color:#fff;font:14px/1.45 "Segoe UI",system-ui,sans-serif;box-shadow:0 4px 16px #0005;pointer-events:none';
    document.body.append(t);
    setTimeout(() => t.remove(), 2500 + text.length * 45); // long enough to be read
  };
  if (next()) { if (!window.__mdQuiet) toast('Dịch Manga: đang dịch trang này…'); }
  else if (!window.__mdQuiet) toast('Dịch Manga: chưa thấy trang truyện nào - sẽ tự dịch khi trang truyện hiện ra.');
})();
