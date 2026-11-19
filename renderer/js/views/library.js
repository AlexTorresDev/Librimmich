import { h, icon, assetDate, fmtRange, plural, fmtBytes } from '../util.js';
import { getSort, sortControl, sortGroups, sizesFor } from '../sizes.js';
import { api, personUrl, timelineMonths, searchAssets, fetchMany, thumbUrl, shuffle } from '../api.js';
import { assetGrid, assetStream, monthStream } from '../grid.js';
import { heroBanner, coverCard, pageHeader, skeletons } from '../components.js';

// ---------- Photos / Favorites / Search ----------

const LIB_KEY = 'librimmich.libMode';
const getMode = () => { try { return localStorage.getItem(LIB_KEY) || 'all'; } catch { return 'all'; } };
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
let pendingJump = null; // month key to scroll to once Days view opens

// Lazily fetch a cover photo for a date range as the card scrolls into view.
function lazyCover(card, from, to, big = false) {
  let started = false;
  const load = async () => {
    if (started) return;
    started = true;
    try {
      const r = await searchAssets({ takenAfter: from.toISOString(), takenBefore: to.toISOString() }, 1, 40);
      const pick = shuffle(r.items.filter((a) => a.type !== 'VIDEO'))[0] || r.items[0];
      if (!pick) return;
      const img = h('img', { src: thumbUrl(pick.id, big ? 'preview' : 'thumbnail'), alt: '', draggable: 'false' });
      img.onload = () => img.classList.add('in');
      card.querySelector('.cover-slot').append(img);
    } catch { /* leave the gradient */ }
  };
  card._load = load;
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); load(); } }, { root: document.getElementById('content'), rootMargin: '500px 0px' });
  io.observe(card);
  return io;
}
// The first screenful loads straight away; the rest as you scroll.
const kickFirst = (grid) => [...grid.querySelectorAll('.year-card, .month-card')].slice(0, 12).forEach((c) => c._load?.());

export function photosView(el, { favorites = false } = {}) {
  if (favorites) {
    const s = assetStream({ isFavorite: true }, { emptyText: 'No favorites yet — tap the heart on photos you love.' });
    el.append(pageHeader('Favorites', 'The photos you love'), s.el);
    return { title: 'Favorites', destroy: s.destroy };
  }
  return libraryView(el);
}

function libraryView(el) {
  let mode = getMode();
  let year = null; // when set, Months view is limited to this year
  let cur = null;
  const observers = [];
  const monthsP = timelineMonths().catch(() => null);
  const body = h('div', { class: 'lib-body' });
  const seg = h('div', { class: 'seg' });
  const sub = h('p', {}, '');
  const head = h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Library'), sub), seg);
  el.append(head, body);

  const LEVELS = [['years', 'Years'], ['months', 'Months'], ['days', 'Days'], ['all', 'All Photos']];
  const SUBS = { years: 'One cover per year', months: 'Browse month by month', days: 'Grouped by day', all: 'Everything, newest first' };

  function teardown() {
    cur?.destroy?.(); cur = null;
    observers.splice(0).forEach((o) => o.disconnect());
    body.replaceChildren();
  }

  function setMode(m, opts = {}) {
    mode = m;
    if (!opts.keepYear) year = null;
    try { localStorage.setItem(LIB_KEY, m); } catch { /* ignore */ }
    draw();
  }

  async function draw() {
    teardown();
    seg.replaceChildren(...LEVELS.map(([m, l]) => h('button', { class: m === mode ? 'on' : '', onclick: () => setMode(m) }, l)));
    sub.textContent = year ? `${year} · ${SUBS[mode]}` : SUBS[mode];
    document.getElementById('content').scrollTop = 0;

    if (mode === 'all' || mode === 'days') {
      body.append(h('div', { class: 'stream-status' }, 'Loading your library…'));
      const months = await monthsP;
      if (!body.isConnected || (mode !== 'all' && mode !== 'days')) return;
      body.replaceChildren();
      const m = mode === 'days' ? 'day' : 'month';
      // With the server's month list every month is a placeholder (instant jumps, loads on demand);
      // without it fall back to plain infinite scroll.
      const s = months?.length ? monthStream(months, { mode: m }) : assetStream({}, { mode: m });
      cur = s;
      body.append(s.el);
      if (pendingJump) { const k = pendingJump; pendingJump = null; setTimeout(() => s.jump(k), 30); }
      return;
    }

    body.append(h('div', { class: 'stream-status' }, 'Loading…'));
    const months = await monthsP;
    if (!body.isConnected || mode === 'all' || mode === 'days') return;
    if (!months?.length) { body.replaceChildren(h('p', { class: 'empty' }, 'Your server didn’t return a timeline, so Years and Months aren’t available. Use Days or All Photos.')); return; }

    // sizes: shown when known, measured first when sorting by space
    const my = mode, myYear = year;
    const scoped = months.filter((m) => mode === 'years' || !year || m.key.startsWith(year));
    const sizes = await sizesFor(scoped, body.firstChild, () => body.isConnected && mode === my && year === myYear);
    if (!body.isConnected || mode !== my || year !== myYear) return;
    const sort = getSort(), size = (bytes) => (bytes ? ` · ${fmtBytes(bytes)}` : '');
    const bar = h('div', { class: 'sort-row' },
      year ? h('button', { class: 'btn crumb', html: `${icon('back', 15)} All years`, onclick: () => setMode('years') }) : null,
      h('span', { class: 'sort-gap' }), h('span', { class: 'sort-lbl' }, 'Sort'), sortControl(() => draw()));

    if (mode === 'years') {
      const byYear = new Map();
      for (const m of months) {
        const y = m.key.slice(0, 4), g = byYear.get(y) || { key: y, count: 0, bytes: 0, all: true };
        g.count += m.count; if (sizes.has(m.key)) g.bytes += sizes.get(m.key); else g.all = false;
        byYear.set(y, g);
      }
      const grid = h('div', { class: 'year-grid' });
      for (const g of sortGroups([...byYear.values()].map((g) => ({ ...g, bytes: g.all ? g.bytes : 0 })), sort)) {
        const y = g.key;
        const card = h('a', { class: 'year-card', onclick: () => { year = y; setMode('months', { keepYear: true }); } },
          h('div', { class: 'cover-slot' }), h('div', { class: 'cover-shade' }),
          h('div', { class: 'cover-text' }, h('b', {}, y), h('span', {}, plural(g.count, 'item') + size(g.bytes))));
        observers.push(lazyCover(card, new Date(Date.UTC(+y, 0, 1)), new Date(Date.UTC(+y + 1, 0, 1)), true));
        grid.append(card);
      }
      body.replaceChildren(bar, grid);
      kickFirst(grid);
    } else {
      const list = sortGroups(scoped.map((m) => ({ ...m, bytes: sizes.get(m.key) })), sort);
      const grid = h('div', { class: 'month-grid' });
      let lastY = null;
      for (const m of list) {
        const y = +m.key.slice(0, 4), mo = +m.key.slice(5);
        if (!year && sort === 'date' && y !== lastY) { grid.append(h('h2', { class: 'month-year' }, String(y))); lastY = y; }
        const card = h('a', { class: 'month-card', onclick: () => { pendingJump = m.key; setMode('days'); } },
          h('div', { class: 'cover-slot' }), h('div', { class: 'cover-shade' }),
          h('div', { class: 'cover-text' }, h('b', {}, sort === 'date' && !year ? MONTH_NAMES[mo] : `${MONTH_NAMES[mo]} ${y}`), h('span', {}, plural(m.count, 'item') + size(m.bytes))));
        observers.push(lazyCover(card, new Date(Date.UTC(y, mo, 1)), new Date(Date.UTC(y, mo + 1, 1))));
        grid.append(card);
      }
      body.replaceChildren(bar, grid);
      kickFirst(grid);
    }
  }

  draw();
  return { title: 'Library', destroy: () => teardown() };
}

// ---------- media tabs ----------

export function mediaView(el, kind) {
  const defs = {
    videos: { title: 'Videos', sub: 'Everything you’ve recorded', filter: { type: 'VIDEO' }, empty: 'No videos found.' },
    recent: { title: 'Recently Added', sub: 'Uploaded to Immich in the last 30 days', filter: { createdAfter: new Date(Date.now() - 30 * 864e5).toISOString() }, empty: 'Nothing was added in the last 30 days.' },
  };
  const d = defs[kind];
  const s = assetStream(d.filter, { emptyText: d.empty, grouped: kind !== 'recent' });
  el.append(pageHeader(d.title, d.sub), s.el);
  return { title: d.title, destroy: s.destroy };
}

export async function searchView(el, { q }) {
  el.append(pageHeader(`Results for “${q}”`, 'Smart search finds photos by what’s in them'));
  const grid = h('div', {}, ...skeletons(1, 'line'));
  el.append(grid);
  let items = [];
  try {
    const r = await api('/search/smart', { method: 'POST', body: { query: q, size: 200, withExif: true } });
    items = r.assets.items;
  } catch {
    try {
      const r = await api('/search/metadata', { method: 'POST', body: { originalFileName: q, size: 200, withExif: true } });
      items = r.assets.items;
    } catch (e) { grid.replaceChildren(h('p', { class: 'empty' }, `Search failed: ${e.message}`)); return { title: 'Search' }; }
  }
  grid.replaceChildren(items.length ? assetGrid(items) : h('p', { class: 'empty' }, 'No matches.'));
  return { title: 'Search' };
}

// ---------- Albums ----------

export async function albumsView(el) {
  el.append(pageHeader('Albums', 'Loading…'));
  const grid = h('div', { class: 'card-grid' }, ...skeletons(8, 'card-sk'));
  el.append(grid);
  const [mine, shared] = await Promise.all([api('/albums'), api('/albums?shared=true').catch(() => [])]);
  const seen = new Set();
  const albums = [...mine, ...shared].filter((a) => !seen.has(a.id) && seen.add(a.id));
  albums.sort((a, b) => new Date(b.endDate || b.updatedAt) - new Date(a.endDate || a.updatedAt));
  el.querySelector('.page-head p').textContent = `${albums.length} albums`;
  grid.replaceChildren(...albums.map((a) => coverCard({
    cover: a.albumThumbnailAssetId,
    title: a.albumName || 'Untitled',
    sub: `${plural(a.assetCount, 'item')}${a.startDate ? ' · ' + fmtRange(new Date(a.startDate), new Date(a.endDate)) : ''}`,
    href: `#/albums/${a.id}`,
  })));
  if (!albums.length) grid.replaceChildren(h('p', { class: 'empty' }, 'No albums yet.'));
  return { title: 'Albums' };
}

export async function albumView(el, { id }) {
  const a = await api(`/albums/${id}`);
  let list = a.assets || [];
  // Newer Immich versions don't embed assets in the album response, so ask the search API for them.
  if (!list.length && (a.assetCount || 0) > 0) list = await fetchMany({ albumIds: [id] }, 30000);
  const assets = list.slice().sort((x, y) => assetDate(x) - assetDate(y));
  const range = assets.length ? fmtRange(assetDate(assets[0]), assetDate(assets[assets.length - 1])) : '';
  el.append(
    heroBanner({ kicker: 'Album', title: a.albumName, subtitle: `${plural(assets.length, 'item')}${range ? ' · ' + range : ''}${a.description ? ' — ' + a.description : ''}`, assets }),
    assets.length ? assetGrid(assets) : h('p', { class: 'empty' }, 'This album is empty.'));
  return { title: a.albumName, back: '#/albums' };
}

// ---------- People ----------

export async function peopleView(el) {
  let showAll = false;
  let people = [];
  const head = pageHeader('People', '', h('button', { class: 'btn', onclick: () => { showAll = !showAll; draw(); } }, 'Toggle unnamed'));
  const grid = h('div', { class: 'people-grid' });
  el.append(head, grid);
  grid.append(...skeletons(12, 'avatar-sk'));
  let page = 1;
  for (;;) {
    const r = await api(`/people?size=500&page=${page}&withHidden=false`);
    people.push(...r.people);
    if (!r.hasNextPage) break;
    page++;
  }
  function draw() {
    const list = people.filter((p) => showAll || p.name);
    head.querySelector('p') || head.firstChild.append(h('p'));
    head.querySelector('p').textContent = `${people.filter((p) => p.name).length} named · ${people.length} total`;
    grid.replaceChildren(...list.map((p) => h('a', { class: 'person', href: `#/people/${p.id}` },
      h('img', { src: personUrl(p.id), loading: 'lazy', alt: '', draggable: 'false' }),
      h('span', {}, p.name || 'Unnamed'))));
    if (!list.length) grid.replaceChildren(h('p', { class: 'empty' }, 'No named people yet. Name faces in Immich and they appear here.'));
  }
  draw();
  return { title: 'People' };
}

export async function personView(el, { id }) {
  const [p, stats] = await Promise.all([api(`/people/${id}`), api(`/people/${id}/statistics`).catch(() => null)]);
  const filter = { personIds: [id] };
  const s = assetStream(filter);
  el.append(
    heroBanner({ kicker: 'Person', title: p.name || 'Unnamed', subtitle: stats ? plural(stats.assets, 'photo') : '', filter, avatar: personUrl(id), slideshowTitle: p.name }),
    s.el);
  return { title: p.name || 'Person', back: '#/people', destroy: s.destroy };
}
