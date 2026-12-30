// The button on the manga page itself: opens the popup right there (popup.html in a frame), so reading never needs a
// trip to the toolbar. background.js adds it to chapter pages, and to any tab where translation was started.
// No innerHTML: see content.js.
(() => {
  if (window.__mdDock) return window.__mdDock.check(); // a single-page site moved on, or the tab was started again
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const svg = (tag, attrs, ...kids) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); e.append(...kids); return e; };

  const LOGO = 'M14 14h100v42H14ZM14 76h36v38H14ZM72 76h42v26H94L80 116v-14h-8Z'; // logo.svg, with a white edge to stand out on any page
  const css = el('style', { textContent: `
    :host{all:initial!important;position:fixed!important;z-index:2147483647!important;inset:0!important;pointer-events:none!important}
    :host([hidden]){display:none!important}
    button{--deep:oklch(from var(--pick,#2f7a52) min(l,.48) min(c,.15) h);
      --s:calc(var(--size)*1px);position:absolute;left:calc((100% - var(--s))*var(--x));top:calc((100% - var(--s))*var(--y));width:var(--s);height:var(--s);
      padding:0;border:0;background:none;cursor:pointer;pointer-events:auto;touch-action:none;opacity:var(--faint)}
    button:hover,button:focus-visible,button[aria-expanded=true]{opacity:1}
    button:focus-visible{outline:3px solid var(--deep);outline-offset:1px;border-radius:14px;box-shadow:0 0 0 6px #fff}
    svg{display:block;width:100%;height:100%;filter:drop-shadow(0 1px 2px #0006);pointer-events:none}
    path{stroke-linejoin:round;stroke-width:12;fill:#fff;stroke:var(--deep)}
    .halo{stroke:#fff;stroke-width:28}
    .talk{fill:var(--deep)}
    i{position:absolute;right:0;top:0;min-width:20px;height:20px;padding:0 5px;box-sizing:border-box;border-radius:10px;background:var(--deep);color:#fff;
      font:600 12px/20px "Segoe UI",system-ui,sans-serif;text-align:center}
    i.err{background:#b3202e} i:empty{display:none}
    /* the panel opens towards the middle of the page, beside the button; --x and --y are 0..1 */
    iframe{--s:calc(var(--size)*1px);position:absolute;pointer-events:auto;top:clamp(8px,calc((100% - var(--s))*var(--y) + var(--s)*.5 - var(--h)*.5px),max(8px,calc(100% - var(--h)*1px - 8px)));
      left:max(8px,min(calc((100% - var(--s))*var(--x) + var(--s) + 10px),100% - 348px));
      width:340px;height:calc(var(--h)*1px);max-height:calc(100% - 16px);border:0;border-radius:14px;box-shadow:0 0 0 1px #0003,0 8px 28px #0006}
    iframe.left{left:max(8px,calc((100% - var(--s))*var(--x) - 350px))}` });
  const badge = el('i');
  const btn = el('button', { type: 'button', ariaExpanded: 'false' }, svg('svg', { viewBox: '-2 -2 132 134', 'aria-hidden': 'true' },
    svg('path', { d: LOGO, class: 'halo' }), svg('path', { d: LOGO, class: 'ink' }), svg('path', { d: LOGO.slice(LOGO.indexOf('M72')), class: 'talk' })), badge);
  const host = el('div', { hidden: true });
  const root = host.attachShadow({ mode: 'closed' }); // the site's CSS and scripts can't reach in
  root.append(css, btn);

  let on = true, frame = null, at = location.pathname;
  let pos = [1, .62]; // share of the free room, so it stays on screen at any window size
  const put = (x, y) => { pos = [x, y].map((v) => Math.max(0, Math.min(1, +v || 0))); host.style.setProperty('--x', pos[0]); host.style.setProperty('--y', pos[1]); };
  const close = () => { const back = root.activeElement === frame; frame?.remove(); frame = null; btn.ariaExpanded = 'false'; if (back) btn.focus(); };
  const check = () => {
    if (!chrome.runtime?.id) { clearInterval(timer); host.remove(); return; } // extension updated under this page: the new one brings its own
    const p = window.__md?.progress?.();
    host.hidden = !on || !(mdIsReader(location.pathname) || p?.running);
    if (host.hidden || at !== location.pathname) close(); // another chapter or series: the open panel speaks of the one before
    at = location.pathname;
    if (!host.isConnected) document.documentElement.append(host); // some readers rebuild the whole page
    badge.textContent = p?.busy || (p?.failed ? '!' : '');
    badge.className = p?.failed && !p.busy ? 'err' : '';
    btn.title = btn.ariaLabel = 'Dịch Manga' + (p?.busy ? `: đang dịch ${p.busy} trang` : p?.failed ? `: ${p.failed} trang bị lỗi` : '');
  };

  let drag = null, moved = false;
  btn.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); // or the browser drags the page's selected text instead
    const r = btn.getBoundingClientRect();
    drag = { x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top }; moved = false;
    btn.setPointerCapture(e.pointerId);
  };
  btn.onpointermove = (e) => {
    if (!drag || (!moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6)) return;
    moved = true; close();
    put((e.clientX - drag.dx) / (host.clientWidth - btn.offsetWidth), (e.clientY - drag.dy) / (host.clientHeight - btn.offsetHeight));
  };
  btn.onpointerup = btn.onpointercancel = (e) => {
    if (e.type === 'pointerup') btn.onpointermove(e); // a busy page skips moves: the release has the last word
    if (drag && moved) chrome.storage.local.set({ dockPos: pos });
    drag = null;
  };
  btn.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }; // not the reader's "next page"
  btn.onclick = (e) => {
    e.stopPropagation();
    if ((moved && e.detail) || !e.isTrusted) { // detail 0: pressed with the keyboard
      moved = false; return;
    }
    if (frame) { close(); return; }
    host.style.setProperty('--h', 420); // until the popup tells its own height
    frame = el('iframe', { src: chrome.runtime.getURL('popup.html'), title: 'Dịch Manga', className: pos[0] > .5 ? 'left' : '' });
    btn.ariaExpanded = 'true';
    root.append(frame);
  };
  addEventListener('pointerdown', (e) => { if (frame && e.target !== host) close(); }, true);

  // for the popup in the frame, which reaches this through chrome.scripting: the site itself can't call it
  window.__mdDock = { check, close, open: () => !!frame, size: (h) => host.style.setProperty('--h', h) };

  const apply = (s) => {
    if ('dock' in s) on = s.dock ?? true;
    if ('dockPos' in s) put(...(s.dockPos || pos));
    if ('dockSize' in s) host.style.setProperty('--size', s.dockSize || 44);
    if ('dockFaint' in s) host.style.setProperty('--faint', (s.dockFaint || 80) / 100);
    if ('accent' in s) host.style.setProperty('--pick', s.accent || '#2f7a52');
    check();
  };
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local') apply(Object.fromEntries(Object.entries(ch).map(([k, v]) => [k, v.newValue]))); });
  const timer = setInterval(check, 1000);
  chrome.storage.local.get({ dock: true, dockPos: pos, dockSize: 44, dockFaint: 80, accent: '' }).then(apply);
})();
