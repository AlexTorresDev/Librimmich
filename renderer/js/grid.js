import { h, icon, assetDate, monthKey, monthLabel, dayLabel, parseDuration, fmtDuration } from './util.js';
import { thumbUrl, searchAssets, isVideo } from './api.js';
import { openViewer } from './viewer.js';
import { createTimeline } from './timeline.js';

const ROW_H = 210;
const PAGE = 500;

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
  const el = h('a', { class: 'jitem', style: { width: `${ar * ROW_H}px`, flexGrow: String(ar * ROW_H) }, onclick: onOpen });
  el.append(h('i', { style: { paddingBottom: `${100 / ar}%` } }));
  el.append(h('img', { src: thumbUrl(a.id), loading: 'lazy', decoding: 'async', alt: '', draggable: 'false' }));
  if (isVideo(a)) el.append(h('span', { class: 'badge', html: `${icon('video', 11)} ${fmtDuration(parseDuration(a.duration))}` }));
  if (a.isFavorite) el.append(h('span', { class: 'fav', html: icon('heart', 14) }));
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
