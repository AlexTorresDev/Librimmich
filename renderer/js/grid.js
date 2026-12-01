import { h, icon, iconNode, assetDate, monthKey, monthLabel, dayLabel, parseDuration, fmtDuration, releaseVideos } from './util.js';
import { thumbUrl, videoUrl, searchAssets, isVideo, isLivePhoto, assetDetail, videoKind, kindLabel } from './api.js';
import { openViewer } from './viewer.js';
import { createTimeline } from './timeline.js';
import { wireTile, selectClick } from './select.js';

const ROW_H = window.innerWidth < 600 ? 96 : window.innerWidth < 900 ? 160 : 210; // smaller rows on phones so a few photos fit across
const PAGE = 250;

function aspect(a) {
  const e = a.exifInfo || {};
  let w = e.exifImageWidth, ht = e.exifImageHeight;
  if (!w || !ht) return 1.4;
  if (['5', '6', '7', '8'].includes(String(e.orientation))) [w, ht] = [ht, w];
  return Math.min(2.4, Math.max(0.55, w / ht));
}

// Flexbox "justified" layout: each tile's basis follows its aspect ratio, so rows fill the width.
export function tile(a, onOpen) {
  const ar = aspect(a);
  const el = h('a', { class: 'jitem', style: { width: `${ar * ROW_H}px`, flexGrow: String(ar * ROW_H) }, onclick: (ev) => { if (!selectClick(el, a, ev)) onOpen(ev); } });
  el.append(h('i', { style: { paddingBottom: `${100 / ar}%` } }));
  el.append(h('img', { src: thumbUrl(a.id), loading: 'lazy', decoding: 'async', alt: '', draggable: 'false' }));
  if (isVideo(a)) { el.append(videoBadge(a)); attachPreview(el, a); }
  if (a.isFavorite) el.append(h('span', { class: 'fav' }, iconNode('heart', 14)));
  if (isLivePhoto(a)) el.append(h('span', { class: 'livebadge', title: 'Live Photo' }, iconNode('live', 14)));
  wireTile(el, a);
  return el;
}

// Hover preview: rest the mouse on a video tile and it plays, muted, right in the grid. Only one plays at a time,
// it starts after a short pause (so sweeping across the grid doesn't fire off requests), and leaving the tile stops it and
// cancels the download.
let preview = null; // { tile, video, start, cap }
function stopPreview() {
  if (!preview) return;
  clearTimeout(preview.start); clearTimeout(preview.cap);
  releaseVideos(preview.tile);
  preview.video?.remove();
  preview.tile.classList.remove('previewing');
  preview = null;
}
function attachPreview(tile, a) {
  tile.addEventListener('mouseenter', () => {
    stopPreview();
    const st = { tile, video: null, start: 0, cap: 0 };
    preview = st;
    st.start = setTimeout(() => {
      if (preview !== st) return;
      const v = document.createElement('video');
      v.className = 'jpreview';
      v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto';
      v.addEventListener('playing', () => tile.classList.add('previewing'));
      v.addEventListener('error', () => { if (preview === st) stopPreview(); }); // can't be played here (e.g. HEVC): just keep the still
      v.src = videoUrl(a.id);
      st.video = v;
      tile.append(v);
      v.play().catch(() => {});
      st.cap = setTimeout(() => { if (preview === st) stopPreview(); }, 20000); // never stream indefinitely
    }, 450);
  });
  tile.addEventListener('mouseleave', () => { if (preview?.tile === tile) stopPreview(); });
  tile.addEventListener('click', () => stopPreview());
}
window.addEventListener('blur', () => stopPreview());

// Video length badge. Some servers return 0 or nothing for `duration` in list results, so in that
// case show just the icon and fetch the real length from the asset's detail as it scrolls into view.
// Reads the real length from the video's own metadata (only the first bytes are fetched).
function measureVideo(id) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    const finish = (sec) => { clearTimeout(timer); v.onloadedmetadata = v.onerror = null; v.removeAttribute('src'); try { v.load(); } catch { /* ignore */ } resolve(sec); };
    const timer = setTimeout(() => finish(0), 8000);
    v.onloadedmetadata = () => finish(Number.isFinite(v.duration) ? v.duration : 0);
    v.onerror = () => finish(0);
    v.src = videoUrl(id);
  });
}

const pendingDur = [];
let durActive = 0;
function pumpDurations() {
  while (durActive < 1 && pendingDur.length) {
    const job = pendingDur.shift();
    durActive++;
    (async () => {
      let sec = 0;
      try { sec = parseDuration((await assetDetail(job.a.id)).duration); } catch { /* fall through to the file itself */ }
      if (sec <= 0) sec = await measureVideo(job.a.id); // the server's stored length is missing/0, so ask the video
      if (sec > 0) { job.a.duration = sec; job.set(sec); }
    })().finally(() => { durActive--; pumpDurations(); });
  }
}
const durObserver = new IntersectionObserver((es) => {
  for (const e of es) if (e.isIntersecting) { durObserver.unobserve(e.target); const job = e.target._durJob; if (job) { pendingDur.push(job); pumpDurations(); } }
}, { rootMargin: '300px' });

// "HDR" / "Dolby Vision" on a video, asked for as it scrolls into view and a few at a time (web app only).
const pendingKind = [];
let kindActive = 0;
function pumpKinds() {
  while (kindActive < 3 && pendingKind.length) {
    const job = pendingKind.pop(); // the newest: what is on the screen now
    if (!job.el.isConnected) continue;
    kindActive++;
    videoKind(job.id).then(job.set).finally(() => { kindActive--; pumpKinds(); });
  }
}
const kindObserver = new IntersectionObserver((es) => {
  for (const e of es) if (e.isIntersecting) { kindObserver.unobserve(e.target); const job = e.target._kindJob; if (job) { pendingKind.push(job); pumpKinds(); } }
}, { rootMargin: '150px' });

function videoBadge(a) {
  const el = h('span', { class: 'badge' });
  let mark = '', len = 0;
  const draw = () => { el.replaceChildren(mark ? h('b', { class: 'hdrmark' }, mark) : '', iconNode('video', 11), len > 0 ? ` ${fmtDuration(len)}` : ''); };
  const set = (sec) => { len = sec; draw(); };
  if (window.bridge.videoKind) {
    el._kindJob = { el, id: a.id, set: (k) => { const l = k === 'dv' ? 'DV' : kindLabel(k); if (l) { mark = l; draw(); } } };
    kindObserver.observe(el);
  }
  const sec = parseDuration(a.duration);
  set(sec);
  if (sec <= 0) { el._durJob = { a, set }; durObserver.observe(el); }
  return el;
}

export function assetGrid(assets, { onOpen } = {}) {
  const el = h('div', { class: 'jgrid' });
  assets.forEach((a, i) => el.append(tile(a, () => (onOpen || ((idx) => openViewer(assets, idx)))(i))));
  el.append(h('span', { class: 'jfill' }));
  return el;
}

/**
 * Infinite-scrolling, month-grouped stream backed by /search/metadata, with a timeline scrubber.
 * `months` (optional) is a promise of [{key:'YYYY-MM' (month 00-11), count}] covering the whole
 * collection; without it the scrubber shows only the months loaded so far.
 */
export function assetStream(filter, { grouped = true, timeline: showTimeline = true, mode = 'month', emptyText = 'Nothing here yet.', months = null } = {}) {
  const root = h('div', { class: 'stream' });
  const all = [];
  const groups = new Map(); // monthKey -> { grid, section, n }
  let flat = null;
  let page = 1, done = false, inflight = null, destroyed = false;
  const sentinel = h('div', { class: 'sentinel' });
  const status = h('div', { class: 'stream-status' });
  root.append(sentinel, status);

  const scroller = document.getElementById('content');
  let tl = null;
  let staticMonths = false;

  function append(items) {
    for (const a of items) {
      const idx = all.length;
      all.push(a);
      const t = tile(a, () => openViewer(all, idx));
      if (grouped) {
        const d = assetDate(a);
        const key = mode === 'day' ? `${monthKey(d)}-${String(d.getUTCDate()).padStart(2, '0')}` : monthKey(d);
        let g = groups.get(key);
        if (!g) {
          const grid = h('div', { class: 'jgrid' }, h('span', { class: 'jfill' }));
          g = { grid, n: 0, section: h('section', { class: 'month' }, h('h2', {}, mode === 'day' ? dayLabel(d) : monthLabel(d)), grid) };
          groups.set(key, g);
          root.insertBefore(g.section, sentinel);
        }
        g.n++;
        g.grid.insertBefore(t, g.grid.lastChild);
      } else {
        if (!flat) { flat = h('div', { class: 'jgrid' }, h('span', { class: 'jfill' })); root.insertBefore(flat, sentinel); }
        flat.insertBefore(t, flat.lastChild);
      }
    }
  }

  function refreshTimeline() {
    if (!tl || staticMonths) return;
    const by = new Map();
    for (const [key, g] of groups) by.set(key.slice(0, 7), (by.get(key.slice(0, 7)) || 0) + g.n);
    tl.build([...by.entries()].map(([key, count]) => ({ key, count })));
  }

  function more() {
    if (done || destroyed) return Promise.resolve();
    if (inflight) return inflight;
    status.textContent = all.length ? '' : 'Loading…';
    inflight = (async () => {
      try {
        const r = await searchAssets(filter, page, PAGE);
        append(r.items);
        if (!r.nextPage) done = true; else page = Number(r.nextPage);
        status.textContent = all.length ? '' : emptyText;
        refreshTimeline();
      } catch (e) {
        status.textContent = `Couldn’t load photos: ${e.message}`;
        done = true;
      } finally {
        inflight = null;
        if (!done && !destroyed) { io.unobserve(sentinel); io.observe(sentinel); }
      }
    })();
    return inflight;
  }

  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) more(); }, { root: scroller, rootMargin: '1600px 0px' });

  let jumpSeq = 0;
  async function jump(key) {
    const seq = ++jumpSeq;
    const find = () => [...groups.keys()].find((k) => k.startsWith(key));
    if (!find()) {
      status.textContent = 'Jumping…';
      while (!find() && !done && seq === jumpSeq && !destroyed) await more();
      if (!all.length || groups.size) status.textContent = '';
    }
    if (seq !== jumpSeq) return;
    const g = groups.get(find());
    if (!g) return;
    const top = g.section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8;
    scroller.scrollTo({ top, behavior: 'auto' });
    tl?.markActive();
  }

  if (grouped && showTimeline) {
    tl = createTimeline({ scroller, groups, jump });
    document.querySelector('.main').append(tl.el);
    if (months) {
      months.then((list) => {
        if (destroyed || !list?.length) return;
        staticMonths = true;
        tl.build(list);
      }).catch(() => {});
    }
  }

  more();
  io.observe(sentinel);

  return { el: root, all, jump, destroy: () => { destroyed = true; io.disconnect(); tl?.destroy(); } };
}

/**
 * Timeline grid built from the server's month list (every month with photos, newest first).
 * Every month gets a placeholder section up front, so jumping to any month is instant;
 * a month's photos are only fetched when it scrolls near the viewport.
 *   mode 'month' = one grid per month, mode 'day' = a heading and grid per day.
 */
export function monthStream(months, { mode = 'month' } = {}) {
  const root = h('div', { class: 'stream mstream' });
  const scroller = document.getElementById('content');
  const groups = new Map(); // key -> { section, body, count, assets, loaded, loading }
  let destroyed = false;

  const gridWidth = () => Math.max(280, (scroller.clientWidth || 1000) - 22 * 2 - 54);
  // Rough height of an unloaded month so the scrollbar and jumps are about right.
  const estimate = (count) => {
    const perRow = Math.max(1, Math.floor(gridWidth() / (ROW_H * 1.4 + 3)));
    const rows = Math.ceil(count / perRow);
    const heads = mode === 'day' ? Math.min(31, Math.ceil(count / 6)) * 48 : 56;
    return rows * (ROW_H + 3) + heads;
  };
  const flat = () => { const out = []; for (const g of groups.values()) if (g.assets) out.push(...g.assets); return out; };
  // Make sure the neighbouring months are loaded so the viewer's arrow keys can cross month boundaries.
  const open = async (a) => {
    const keys = [...groups.keys()];
    const i = keys.indexOf(monthKey(assetDate(a)));
    await Promise.all([keys[i - 1], keys[i + 1]].filter(Boolean).map((k) => loadMonth(k)));
    const list = flat();
    openViewer(list, Math.max(0, list.indexOf(a)));
  };

  for (const m of months) {
    const d = new Date(Date.UTC(+m.key.slice(0, 4), +m.key.slice(5), 1));
    const body = h('div', { class: 'mbody', style: { minHeight: `${estimate(m.count)}px` } });
    const section = h('section', { class: 'month mmonth', 'data-key': m.key, style: { containIntrinsicSize: `auto ${estimate(m.count) + 60}px` } },
      mode === 'month' ? h('h2', {}, monthLabel(d)) : h('h2', { class: 'mph-title' }, monthLabel(d)), body);
    groups.set(m.key, { section, body, count: m.count, assets: null, loaded: false, loading: false });
    root.append(section);
  }

  // Big months are built a slice at a time, one slice per frame, so scrolling never stalls while a month fills in.
  const SLICE = 150;
  const later = (fn) => requestAnimationFrame(() => { if (!destroyed) fn(); });
  function render(g, items) {
    g.assets = items;
    g.body.replaceChildren();
    if (mode === 'month') {
      const grid = h('div', { class: 'jgrid' }, h('span', { class: 'jfill' }));
      g.body.append(grid);
      let k = 0;
      const step = () => {
        const frag = document.createDocumentFragment();
        for (const end = Math.min(items.length, k + SLICE); k < end; k++) { const a = items[k]; frag.append(tile(a, () => open(a))); }
        grid.insertBefore(frag, grid.lastChild);
        if (k < items.length) later(step); else g.body.style.minHeight = '';
      };
      step();
      return;
    }
    g.body.style.minHeight = '';
    g.section.querySelector('.mph-title')?.remove(); // day headings replace the month heading
    let curKey = null, grid = null, n = 0;
    const step = () => {
      for (const end = Math.min(items.length, n + SLICE); n < end; n++) {
        const a = items[n], d = assetDate(a);
        const k = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
        if (k !== curKey) {
          curKey = k;
          grid = h('div', { class: 'jgrid' }, h('span', { class: 'jfill' }));
          g.body.append(h('div', { class: 'daygroup' }, h('h2', { class: 'dayh' }, dayLabel(d)), grid));
        }
        grid.insertBefore(tile(a, () => open(a)), grid.lastChild);
      }
      if (n < items.length) later(step);
    };
    step();
  }

  async function loadMonth(key) {
    const g = groups.get(key);
    if (!g || g.loaded || g.loading || destroyed) return g;
    g.loading = true;
    const y = +key.slice(0, 4), mo = +key.slice(5);
    // widen by 14h so timezone offsets can't push a photo out of its month; filtered exactly below
    const after = new Date(Date.UTC(y, mo, 1) - 14 * 36e5).toISOString();
    const before = new Date(Date.UTC(y, mo + 1, 1) + 14 * 36e5).toISOString();
    try {
      const items = [];
      let page = 1;
      for (;;) {
        const r = await searchAssets({ takenAfter: after, takenBefore: before }, page, 1000);
        items.push(...r.items);
        if (!r.nextPage || items.length > 8000) break;
        page = Number(r.nextPage);
      }
      if (destroyed) return g;
      const mine = items.filter((a) => monthKey(assetDate(a)) === key).sort((a, b) => assetDate(b) - assetDate(a));
      g.loaded = true;
      render(g, mine);
    } catch (e) {
      g.loading = false;
      g.body.replaceChildren(h('div', { class: 'stream-status' }, `Couldn’t load: ${e.message}`));
      return g;
    }
    g.loading = false;
    return g;
  }

  const io = new IntersectionObserver((es) => {
    for (const e of es) if (e.isIntersecting) { io.unobserve(e.target); loadMonth(e.target.dataset.key); }
  }, { root: scroller, rootMargin: '1400px 0px' });
  for (const g of groups.values()) io.observe(g.section);
  // the first screenful shouldn't depend on the observer firing
  months.slice(0, 2).forEach((m) => loadMonth(m.key));

  async function jump(key) {
    const g = groups.get(key);
    if (!g) return;
    const align = () => {
      const top = g.section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8;
      scroller.scrollTo({ top, behavior: 'auto' });
    };
    align();                // instant: every month already has a placeholder
    await loadMonth(key);   // then fill it in and re-align in case the real height differs
    if (!destroyed) { align(); tl.markActive(); }
  }

  const tl = createTimeline({ scroller, groups, jump });
  document.querySelector('.main').append(tl.el);
  tl.build(months);

  return { el: root, all: [], jump, destroy: () => { destroyed = true; io.disconnect(); tl.destroy(); } };
}

/**
 * A fixed list of assets (e.g. search results) laid out as month sections with the timeline scrubber.
 * `order` is 'desc' | 'asc'; with `grouped: false` it's one flat grid in the given order (no timeline).
 */
export function staticTimeline(assets, { order = 'desc', grouped = true } = {}) {
  const root = h('div', { class: 'stream' });
  if (!grouped) {
    root.append(assetGrid(assets));
    return { el: root, destroy() {} };
  }
  const scroller = document.getElementById('content');
  const sorted = assets.slice().sort((a, b) => (order === 'asc' ? assetDate(a) - assetDate(b) : assetDate(b) - assetDate(a)));
  const groups = new Map();
  sorted.forEach((a, i) => {
    const d = assetDate(a);
    const key = monthKey(d);
    let g = groups.get(key);
    if (!g) {
      const grid = h('div', { class: 'jgrid' }, h('span', { class: 'jfill' }));
      g = { grid, n: 0, section: h('section', { class: 'month' }, h('h2', {}, monthLabel(d)), grid) };
      groups.set(key, g);
      root.append(g.section);
    }
    g.n++;
    g.grid.insertBefore(tile(a, () => openViewer(sorted, i)), g.grid.lastChild);
  });

  const jump = (key) => {
    const g = groups.get(key);
    if (!g) return;
    scroller.scrollTo({ top: g.section.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8, behavior: 'auto' });
  };
  const tl = createTimeline({ scroller, groups, jump });
  document.querySelector('.main').append(tl.el);
  tl.build([...groups.entries()].map(([key, g]) => ({ key, count: g.n })));
  tl.markActive(true);
  return { el: root, destroy: () => tl.destroy() };
}
