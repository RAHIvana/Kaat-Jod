// Shared helpers: API calls, time formatting, colours, small UI bits.
const VC = window.VC = {};

VC.api = async (path, body) => {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Token': window.VC_TOKEN, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || ('Request failed: ' + r.status));
  return data;
};
VC.mediaUrl = (id, what) => `/media/${id}/${what}?t=${encodeURIComponent(window.VC_TOKEN)}`;

const p2 = n => String(Math.floor(n)).padStart(2, '0');
VC.fmtTC = t => { t = Math.max(0, t || 0); return `${p2(t / 3600)}:${p2(t % 3600 / 60)}:${p2(t % 60)}:${p2((t % 1) * 30)}`; };
VC.fmtHMS = t => { t = Math.max(0, Math.floor(t || 0)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  return h ? `${h}:${p2(m)}:${p2(s)}` : `${m}:${p2(s)}`; };
VC.fmtLocal = t => { t = Math.max(0, t || 0); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = (t % 60).toFixed(1).padStart(4, '0');
  return h ? `${h}:${p2(m)}:${s}` : `${m}:${s}`; };
VC.fmtPrecise = t => { t = Math.max(0, t || 0); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = (t % 60).toFixed(2).padStart(5, '0');
  return h ? `${h}:${p2(m)}:${s}` : `${m}:${s}`; };
VC.parseTime = str => {
  const parts = String(str).trim().split(':').map(x => parseFloat(x));
  if (!parts.length || parts.some(isNaN)) return null;
  return parts.reduce((a, x) => a * 60 + x, 0);
};
VC.fmtSize = b => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(0) + ' MB';
VC.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
VC.uid = p => p + Math.random().toString(36).slice(2, 10);
VC.PALETTE = ['#3A6FD8', '#2A8F84', '#6E52CC', '#B5692A', '#3B8FB0', '#4F8A3A', '#8A6D1F', '#A2508E'];
VC.AUDIO_COLOR = '#5C6B80';

let toastTimer;
// Hover hints: any element with data-tip="Title|What it does". One floating box, placed above the element.
(() => {
  let box = null, cur = null;
  document.addEventListener('mouseover', e => {
    const el = e.target.closest && e.target.closest('[data-tip]');
    if (el === cur) return;
    cur = el;
    if (box) { box.remove(); box = null; }
    if (!el) return;
    const [title, body] = el.dataset.tip.split('|');
    box = document.createElement('div'); box.className = 'tipbox';
    box.innerHTML = body ? `<b>${VC.esc(title)}</b>${VC.esc(body)}` : VC.esc(title);
    document.body.appendChild(box);
    const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    let x = Math.min(Math.max(6, r.left + r.width / 2 - b.width / 2), innerWidth - b.width - 6);
    let y = r.top - b.height - 8; if (y < 6) y = r.bottom + 8;
    box.style.left = x + 'px'; box.style.top = y + 'px';
  });
  document.addEventListener('pointerdown', () => { if (box) { box.remove(); box = null; } cur = null; });
})();

VC.toast = (msg, ms = 2600) => {
  const el = document.getElementById('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.hidden = true, ms);
};
VC.debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
// Outline icons (24×24, drawn with the text colour). Kept here so the app works offline.
const ICON_PATHS = {
  wave: '<path d="M2 12h2M6 8v8M10 5v14M14 9v6M18 7v10M22 12h-2"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  trackPrev: '<path d="M21 5v14l-8-7z"/><path d="M10 5v14l-8-7z"/>',
  skipBack: '<path d="M20 5v14l-12-7z"/><path d="M4 5v14"/>',
  rotateBack: '<path d="M19.95 11a8 8 0 1 0-.5 4m.5 5v-5h-5"/>',
  caretLeft: '<path d="M14 6l-6 6 6 6z"/>',
  chevronLeft: '<path d="M15 6l-6 6 6 6"/>',
  play: '<path d="M7 4v16l13-8z" fill="currentColor"/>',
  pause: '<path d="M6 5h4v14H6zM14 5h4v14h-4z" fill="currentColor"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  caretRight: '<path d="M10 18l6-6-6-6z"/>',
  rotateFwd: '<path d="M4.05 11a8 8 0 1 1 .5 4m-.5 5v-5h5"/>',
  skipFwd: '<path d="M4 5v14l12-7z"/><path d="M20 5v14"/>',
  trackNext: '<path d="M3 5v14l8-7z"/><path d="M14 5v14l8-7z"/>',
  scissors: '<circle cx="6" cy="7" r="3"/><circle cx="6" cy="17" r="3"/><path d="M8.6 8.6 19 19M8.6 15.4 19 5"/>',
  swap: '<path d="M16 3l4 4-4 4M10 7h10M8 13l-4 4 4 4M4 17h9"/>',
  flag: '<path d="M5 5a5 5 0 0 1 7 0 5 5 0 0 0 7 0v9a5 5 0 0 1-7 0 5 5 0 0 0-7 0zM5 21v-7"/>',
  skipCuts: '<path d="M4 5v14l12-7z"/><path d="M20 5v14"/>',
  pencil: '<path d="M4 20h4L18.5 9.5a2.83 2.83 0 1 0-4-4L4 16v4M13.5 6.5l4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/>',
  upload: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M7 9l5-5 5 5M12 4v12"/>',
  download: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M7 11l5 5 5-5M12 4v12"/>',
  undo: '<path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-4"/>',
  redo: '<path d="m15 14 5-5-5-5M20 9H9a5 5 0 0 0 0 10h4"/>',
  save: '<path d="M6 4h10l4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2"/><circle cx="12" cy="14" r="2"/><path d="M14 4v4H8V4"/>',
  folder: '<path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2"/>',
  contrast: '<circle cx="12" cy="12" r="9"/><path d="M12 17a5 5 0 0 0 0-10z" fill="currentColor"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M10 14h4"/>',
  quiet: '<path d="M15 8a5 5 0 0 1 1.912 4.934m-1.377 2.602A5 5 0 0 1 15 16M6 15H4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h2l3.5-4.5A.8.8 0 0 1 11 5v4M11 15v4a.8.8 0 0 1-1.5.5L6 15M3 3l18 18"/>',
  movie: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 4v16M16 4v16M4 8h4M4 16h4M4 12h16M16 8h4M16 16h4"/>',
};
VC.ic = (name, size = 16, extra = '') => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${ICON_PATHS[name] || ''}</svg>`;
VC.icon = { wave: VC.ic('wave', 20), x: VC.ic('x', 14) };
VC.APP_NAME = 'Kaat-Jod Zat-Pat';

// Parse what someone types into the time box: 1:05:30, 12:40.5, 95 (seconds), +30 / -1:00 (relative).
VC.parseJump = (str, now) => {
  const s = String(str).trim().replace(',', '.');
  const m = s.match(/^([+-]?)\s*(.*)$/);
  const parts = m[2].split(':');
  if (!m[2] || parts.length > 3 || parts.some(p => p === '' || isNaN(+p))) return null;
  const v = parts.reduce((a, x) => a * 60 + parseFloat(x), 0);
  return m[1] === '+' ? now + v : m[1] === '-' ? now - v : v;
};
