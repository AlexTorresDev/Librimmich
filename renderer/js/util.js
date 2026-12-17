import { language, t } from './i18n.js';

export const $ = (s, r = document) => r.querySelector(s);

// The pages build lists like [a, b, condition ? c : null]. The browser's own append/replaceChildren would print
// a null as the word "null" on the page, so empty slots are skipped everywhere instead.
for (const P of [Element.prototype, DocumentFragment.prototype]) {
  for (const m of ['append', 'prepend', 'replaceChildren', 'before', 'after']) {
    const orig = P[m];
    if (orig && !orig._skipsEmpty) { const f = function (...a) { return orig.apply(this, a.filter((x) => x != null && x !== false)); }; f._skipsEmpty = true; P[m] = f; }
  }
}

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [p, val] of Object.entries(v)) {
        if (p.startsWith('--')) el.style.setProperty(p, val); else el.style[p] = val;
      }
    }
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? '' : ['title', 'placeholder', 'aria-label'].includes(k) ? t(v) : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(t(kid)));
  }
  return el;
}

const P = {
  photos: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="M21 15l-5-5L5 21"/>',
  memories: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z"/>',
  albums: '<rect x="3" y="8" width="18" height="13" rx="2.5"/><path d="M6 8V5.5A1.5 1.5 0 017.5 4h9A1.5 1.5 0 0118 5.5V8"/>',
  people: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>',
  places: '<path d="M12 21s7-6.2 7-11a7 7 0 10-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  heart: '<path d="M12 21s-8-5.3-8-11a4.5 4.5 0 018-2.8A4.5 4.5 0 0120 10c0 5.7-8 11-8 11z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  play: '<path d="M7 4.5l12 7.5-12 7.5z" fill="currentColor"/>',
  pause: '<rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor"/><rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor"/>',
  next: '<path d="M5 5l10 7-10 7z" fill="currentColor"/><path d="M19 5v14"/>',
  prev: '<path d="M19 5L9 12l10 7z" fill="currentColor"/><path d="M5 5v14"/>',
  close: '<path d="M5 5l14 14M19 5L5 19"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  volume: '<path d="M11 5L6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 010 7"/>',
  mute: '<path d="M11 5L6 9H2v6h4l5 4z"/><path d="M17 9l5 6M22 9l-5 6"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  shuffle: '<path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  video: '<path d="M8 5l11 7-11 7z" fill="currentColor"/>',
  folder: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  live: '<circle cx="12" cy="12" r="2.4" fill="currentColor"/><circle cx="12" cy="12" r="5.6"/><circle cx="12" cy="12" r="9" stroke-dasharray="2 2.6"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 002 2h6a2 2 0 002-2l1-12M9 7V4h6v3"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.5l5 2.5-5 2.5z" fill="currentColor"/>',
  screenshot: '<path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3"/><rect x="8" y="8" width="8" height="8" rx="1.5"/>',
  select: '<path d="M5 3v3M3 5h3M19 3v3M21 5h-3M5 21v-3M3 19h3M19 21v-3M21 19h-3M9 5h6M9 19h6M5 9v6M19 9v6"/>',
  flame: '<path d="M12 3s5 4 5 9a5 5 0 01-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-8z"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  airplay: '<path d="M6 17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-1"/><path d="M12 15l5 6H7z"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 010 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 000 11H13"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M8 14h2M14 14h2M8 17h2" stroke-width="2.2"/>',
  quiz: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 014.8.9c0 1.7-2.4 2.2-2.4 3.8M12 17.2v.01" stroke-width="2"/>',
  wand: '<path d="M4 20L15 9M14 4v2M19 9h2M17.5 5.5L19 4M12.5 7.5l4 4"/>',
  beat: '<path d="M2.5 12h3.5l2.2-6.5 4 13 3-9.5 1.6 3h4.7"/>',
  text: '<path d="M5 7V4.5h14V7M12 4.5v15M9 19.5h6"/>',
  scissors: '<circle cx="6" cy="6.5" r="2.5"/><circle cx="6" cy="17.5" r="2.5"/><path d="M8.2 7.8L20 18M8.2 16.2L20 6"/>',
  upload: '<path d="M12 16V5M7 9.5l5-5 5 5M5 20h14"/>',
};

/** An icon as a ready-made element, copied from a template: much cheaper than parsing SVG text for every photo tile. */
const iconTpl = new Map();
export function iconNode(name, size = 18) {
  const k = `${name}:${size}`;
  let t = iconTpl.get(k);
  if (!t) { const d = document.createElement('div'); d.innerHTML = icon(name, size); t = d.firstChild; iconTpl.set(k, t); }
  return t.cloneNode(true);
}

export const icon = (name, size = 18) =>
  `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[name] || ''}</svg>`;

// Removing a <video> from the page does NOT stop its download: it keeps pulling data (and holding one of the few
// connections allowed per server) until it is garbage-collected. Always call this before dropping video elements.
export function releaseVideos(root) {
  root?.querySelectorAll?.('video').forEach((v) => { try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* ignore */ } });
}

export const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

export const assetDate = (a) => new Date(a.localDateTime || a.fileCreatedAt || a.createdAt);

const MONTHS = Array.from({ length: 12 }, (_, month) =>
  new Intl.DateTimeFormat(language === 'es' ? 'es-ES' : 'en-US', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2020, month, 1))));
export const monthName = (d) => MONTHS[d.getUTCMonth()];
// Immich's localDateTime is wall-clock time stored as if it were UTC, so read it with UTC getters.
export const monthKey = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth()).padStart(2, '0')}`;
export const monthLabel = (d) => `${monthName(d)} ${d.getUTCFullYear()}`;
const DAYS = Array.from({ length: 7 }, (_, day) =>
  new Intl.DateTimeFormat(language === 'es' ? 'es-ES' : 'en-US', { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2020, 5, 7 + day))));
export const dayLabel = (d) => `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${monthName(d)} ${d.getUTCFullYear()}`;
export const fmtDay = (d) => `${d.getUTCDate()} ${monthName(d)} ${d.getUTCFullYear()}`;
export const fmtDateTime = (a) => {
  const d = assetDate(a);
  const hh = String(d.getUTCHours()).padStart(2, '0'), mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${fmtDay(d)} · ${hh}:${mm}`;
};

export function fmtRange(a, b) {
  if (!a) return '';
  if (!b || monthKey(a) === monthKey(b)) {
    if (!b || a.getUTCDate() === b.getUTCDate()) return fmtDay(a);
    return `${a.getUTCDate()}–${b.getUTCDate()} ${monthName(a)} ${a.getUTCFullYear()}`;
  }
  if (a.getUTCFullYear() === b.getUTCFullYear()) return `${a.getUTCDate()} ${monthName(a).slice(0, 3)} – ${b.getUTCDate()} ${monthName(b).slice(0, 3)} ${a.getUTCFullYear()}`;
  return `${monthLabel(a)} – ${monthLabel(b)}`;
}

export const placeOf = (a) => {
  const e = a.exifInfo || {};
  return [e.city, e.country].filter(Boolean).join(', ');
};

// Immich sends "0:00:05.000000", "00:01:05", a number of seconds, or (rarely) ISO-8601 "PT1M5S".
export const parseDuration = (s) => {
  if (s == null || s === '') return 0;
  // A bare integer (number, or digits only) is milliseconds – your Immich sends e.g. 9343 for a 9.3 second clip.
  if (typeof s === 'number') return Number.isFinite(s) ? s / 1000 : 0;
  const str = String(s).trim();
  if (/^\d+$/.test(str)) return Number(str) / 1000;
  const iso = str.match(/^PT?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
  if (iso && /[HMS]/i.test(str)) return (+iso[1] || 0) * 3600 + (+iso[2] || 0) * 60 + (+iso[3] || 0);
  const p = str.split(':').map(Number);
  if (p.some(Number.isNaN)) return 0;
  return p.reduce((acc, v) => acc * 60 + v, 0); // [h,m,s], [m,s] or [s]
};
export const fmtDuration = (sec) => {
  const t = Math.round(sec);
  const hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
};

export function fmtBytes(n) {
  if (!n || n < 0) return '0 MB';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i < 2 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export const plural = (n, one, many = one + 's') => `${n.toLocaleString(language === 'es' ? 'es-ES' : 'en-US')} ${t(n === 1 ? one : many)}`;

export function toast(msg) {
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 400); }, 3200);
}
