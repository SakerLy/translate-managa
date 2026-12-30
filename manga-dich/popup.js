// Compact popup: says what is going on in this tab, starts / stops it, switches auto-translate for this site.
// Opened from the toolbar, or in a frame on the manga page by the button there (dock.js).
// Everything that needs typing lives in the settings page (options.html), which opens in a tab and
// survives focus changes - a popup closes and drops unsaved input as soon as you click elsewhere.
const $ = (id) => document.getElementById(id);
const POPUP_API = 8; // must equal API in background.js
const NAMES = { gemini: 'Gemini', openrouter: 'OpenRouter', groq: 'Groq', anthropic: 'Claude', openai: 'OpenAI', custom: 'Tùy chỉnh' };
chrome.storage.local.get('accent').then(({ accent }) => { if (accent) document.documentElement.style.setProperty('--pick', accent); });
const AUTO_NOTE = $('auto-note').textContent;

const framed = window !== window.top;
const here = framed ? chrome.tabs.getCurrent() : chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => t);
// runs in the page beside content.js and dock.js, out of the site's own reach
const inTab = async (func, ...args) => (await chrome.scripting.executeScript({ target: { tabId: (await here).id }, func, args }).catch(() => []))[0]?.result;
const close = () => (framed ? inTab(() => window.__mdDock?.close()) : window.close());

const openSettings = (tab, series = {}) => {
  const url = chrome.runtime.getURL('options.html') + '?' + new URLSearchParams({ tab, ...series });
  chrome.tabs.create({ url });
  close();
};
$('settings').onclick = () => openSettings('translate');
$('change').onclick = () => openSettings('ai');

// What the bubble says and which buttons go with it. p: window.__md.progress() of the tab, null before the first start.
// The counts are the pages this reader has loaded, not the chapter: no percentage, no time left.
function tabState(p) {
  if (!p) return { say: 'Sẵn sàng dịch trang này', go: 'Dịch trang này' };
  const also = [p.done && `Xong ${p.done} trang.`, p.failed && `${p.failed} trang bị lỗi.`, p.cancelled && `${p.cancelled} trang đã huỷ.`, p.skipped && `Bỏ qua ${p.skipped} trang.`].filter(Boolean).join(' ');
  const go = p.failed && p.cancelled ? 'Dịch lại trang lỗi và đã huỷ' : p.failed ? 'Thử lại trang lỗi' : p.cancelled ? 'Dịch lại trang đã huỷ' : '';
  if (!p.running) return { say: 'Đã dừng dịch ở tab này', note: also, go: 'Dịch tiếp' };
  if (p.busy) return { say: `Đang dịch ${p.busy} trang…`, note: also, go, stop: true };
  if (p.failed) return { say: `${p.failed} trang chưa dịch được`, note: 'Lý do ghi ở góc trang truyện đó.', err: true, go, stop: true };
  if (p.done) return { say: `Đã dịch ${p.done} trang đang mở`, note: 'Bấm vào câu dịch để xem bản gốc, bấm đúp để sửa câu.', go, stop: true };
  if (go || p.skipped) return { say: also, go, stop: true };
  return { say: 'Đang chờ trang truyện hiện ra', stop: true };
}
function show({ say, note = '', err = false, go = '', stop = false }) {
  if ($('say').dataset.said !== say + note) { // read aloud when it changes, not at every look
    $('say').dataset.said = say + note;
    $('say').replaceChildren(say, ...(note ? [Object.assign(document.createElement('small'), { textContent: note })] : []));
  }
  $('say').classList.toggle('err', err);
  $('go').hidden = !go; $('go').textContent = go;
  $('stop').hidden = !stop;
}

(async () => {
  if (framed) {
    if (!await inTab(() => window.__mdDock?.open())) return; // framed by the site, not by our button: stay blank and dead
    new ResizeObserver(() => inTab((h) => window.__mdDock?.size(h), document.body.offsetHeight)).observe(document.body);
    addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    focus();
  }
  const hello = await chrome.runtime.sendMessage({ type: 'hello' }).catch(() => null);
  if (hello?.api !== POPUP_API) {
    show({ say: 'Extension vừa cập nhật', note: 'Tải lại extension, rồi bấm F5 ở trang truyện.', go: 'Tải lại extension' });
    $('go').onclick = () => chrome.runtime.reload();
    return;
  }
  const st = await chrome.storage.local.get(['provider', 'keys', 'models', 'sfx', 'autoSites']);
  const p = st.provider || 'gemini', model = st.models?.[p];
  const ready = Boolean(model && (st.keys?.[p] || p === 'custom'));
  const tab = await here;
  let host = '';
  try { if (/^https?:/.test(tab?.url)) host = new URL(tab.url).hostname.replace(/^www\./, ''); } catch { /* chrome:// etc. */ }

  if (!ready) {
    show({ say: 'Kết nối AI để bắt đầu', note: 'Cần một API key. Google Gemini có gói miễn phí.', go: 'Kết nối AI' });
    $('go').onclick = () => openSettings('ai');
    return;
  }

  $('quick').hidden = $('facts').hidden = false;
  $('model').textContent = `${NAMES[p] || p}: ${model}`;
  $('model').title = model;
  $('sfx').checked = st.sfx ?? true;
  $('sfx').onchange = () => chrome.storage.local.set({ sfx: $('sfx').checked });

  if (!host) {
    show({ say: 'Mở một chapter truyện để dịch', note: 'Rồi bấm icon này lần nữa, hoặc nhấn Alt+Shift+D.' });
    $('auto-row').hidden = true;
    return;
  }
  $('host').textContent = host;
  const autoSites = st.autoSites || [];
  $('auto').checked = autoSites.includes(host);
  $('auto').onchange = async () => {
    const on = $('auto').checked;
    const list = (await chrome.storage.local.get('autoSites')).autoSites || [];
    await chrome.storage.local.set({ autoSites: on ? [...new Set([...list, host])] : list.filter((s) => s !== host) });
    if (on) chrome.runtime.sendMessage({ type: 'start', tabId: tab.id }); // start right away on this page too
    $('auto-note').textContent = on || $('stop').hidden ? AUTO_NOTE : 'Đã tắt cho lần mở sau. Tab này vẫn dịch tới khi bạn bấm Dừng.';
  };

  $('go').onclick = async () => {
    $('go').disabled = true;
    const r = await chrome.runtime.sendMessage({ type: 'start', tabId: tab.id }).catch((e) => ({ error: e.message }));
    if (r?.error) { $('go').disabled = false; failed = true; show({ say: 'Không chạy được trên trang này', note: 'Tải lại trang (F5) rồi thử lại.', err: true, go: 'Thử lại' }); return; }
    close();
  };

  $('stop').onclick = async () => { // pages already translated stay on screen
    await inTab(() => window.__md?.stop());
    look();
  };
  let failed = false; // the start itself: keep that message up
  const look = async () => { const p = await inTab(() => window.__md?.progress?.() ?? null); if (!failed) show(tabState(p)); };
  await look();
  setInterval(look, 1000); // only while the popup is open

  // what the AI has learned about this series (series.js runs in the tab: it reads the page's own links)
  let ser = await inTab(mdSeries);
  // the page only knew the site: ask the site's API (MangaDex chapter -> series), as the page itself does
  if (!ser || ser.key === host) {
    const r = await chrome.runtime.sendMessage({ type: 'series-info', url: tab.url }).catch(() => null);
    if (r?.key) ser = r;
  }
  const series = { key: ser?.key || host, label: ser?.label && ser.key !== host ? ser.label : '' };
  const { mem } = await chrome.runtime.sendMessage({ type: 'mem', site: series.key }).catch(() => ({}));
  const pairs = (mem?.glossary || '').split('\n').filter((l) => l.trim()).length;
  $('mem').hidden = false; // also with nothing learnt yet: you may know who is who before the AI does
  $('mem-text').textContent = `${pairs ? `Nhớ ${pairs} cặp xưng hô` : 'Chưa có xưng hô'} của ${series.label || host}`;
  $('mem-text').title = $('mem-text').textContent;
  $('mem-open').onclick = () => openSettings('memory', { site: series.key, label: series.label });
})();

// version from the manifest (one source of truth, bumped per release)
try { const m = chrome.runtime.getManifest(); document.getElementById('ver').textContent = 'v' + (m.version_name || m.version); /* -beta while a version waits for its test */ } catch { /* outside the extension */ }
