import { h, icon, assetDate, fmtRange, fmtDay, plural, placeOf, monthLabel, toast, t } from '../util.js';
import { exportMemory } from '../export.js';
import { api, thumbUrl, fetchMany, spreadPick, isVideo } from '../api.js';
import { assetGrid } from '../grid.js';
import { startSlideshow } from '../slideshow.js';
import { loadMarkers } from './places.js';

// id -> memory, so the detail route can find what the list built
const store = new Map();
let memCache = null; // { t, list } – generated memories for this session

function topBy(items, fn, n = 3, min = 1) {
  const c = new Map();
  for (const it of items) { const k = fn(it); if (k) c.set(k, (c.get(k) || 0) + 1); }
  return [...c.entries()].filter(([, v]) => v >= min).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
}

const joinNames = (n) => (n.length <= 1 ? n[0] || '' : `${n.slice(0, -1).join(', ')} ${t('and')} ${n[n.length - 1]}`);

function summarize(assets, place) {
  const vids = assets.filter(isVideo).length;
  const photos = assets.length - vids;
  const dates = assets.map(assetDate).sort((a, b) => a - b);
  const days = new Set(dates.map((d) => d.toISOString().slice(0, 10))).size;
  const people = topBy(assets.flatMap((a) => a.people || []), (p) => p.name, 3);
  const cities = topBy(assets, (a) => a.exifInfo?.city, 4);
  const camera = topBy(assets, (a) => a.exifInfo?.model, 1, 5)[0];
  const parts = [vids
    ? `${plural(photos, 'photo')} and ${plural(vids, 'video')} across ${plural(days, 'day')}${place ? ` in ${place}` : ''}.`
    : `${plural(photos, 'photo')} across ${plural(days, 'day')}${place ? ` in ${place}` : ''}.`];
  if (cities.length > 1) parts.push(`Stops included ${joinNames(cities)}.`);
  if (people.length) parts.push(`With ${joinNames(people)}.`);
  if (camera) parts.push(`Mostly shot on ${camera}.`);
  return parts.join(' ');
}

function build({ id, kind, title, subtitle, assets, place }) {
  assets = assets.slice().sort((a, b) => assetDate(a) - assetDate(b));
  const dates = assets.map(assetDate);
  const m = {
    id, kind, title, subtitle, assets, place,
    start: dates[0], end: dates[dates.length - 1],
    covers: spreadPick(assets, 7),
    summary: summarize(assets, place),
    people: topBy(assets.flatMap((a) => a.people || []), (p) => p.name, 6),
  };
  store.set(id, m);
  return m;
}

// Split a city's photos into trips wherever there's a gap of more than 4 days.
function splitTrips(assets) {
  const s = assets.slice().sort((a, b) => assetDate(a) - assetDate(b));
  const trips = [];
  let cur = [];
  for (const a of s) {
    if (cur.length && assetDate(a) - assetDate(cur[cur.length - 1]) > 4 * 864e5) { trips.push(cur); cur = []; }
    cur.push(a);
  }
  if (cur.length) trips.push(cur);
  return trips.filter((t) => t.length >= 10);
}

// A slideshow the user described on the "New Slideshow" page, shown with the same detail view as a memory.
export function makeCustomMemory({ id, title, subtitle, assets, place, back, music = null, portrait = false }) {
  const mem = build({ id, kind: 'custom', title, subtitle, assets, place });
  mem.back = back; mem.music = music; mem.portrait = portrait;
  return mem;
}

export async function memoriesView(el) {
  const head = h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Memories'), h('p', {}, 'Moments from your library, gathered for you')), h('a', { class: 'btn primary', href: '#/create', html: `${icon('play', 15)} New Slideshow` }));
  const grid = h('div', { class: 'memory-grid' });
  const status = h('div', { class: 'stream-status' }, 'Gathering memories…');
  el.append(head, grid, status);

  const list = [];
  let dead = false;
  const fromCache = memCache && Date.now() - memCache.t < 10 * 60 * 1000;
  // Cards are created once and then only moved, never rebuilt, so nothing flickers while trips arrive.
  const cards = new Map();
  const skeletons = Array.from({ length: 3 }, () => h('div', { class: 'memory memory-sk' }));
  const draw = (final = false) => {
    if (dead) return;
    list.sort((a, b) => (a.kind === 'day' ? -1 : 0) - (b.kind === 'day' ? -1 : 0) || b.end - a.end);
    const els = list.map((mem, i) => {
      let c = cards.get(mem.id);
      if (!c) { c = memoryCard(mem, i); cards.set(mem.id, c); }
      return c;
    });
    grid.replaceChildren(...els, ...(final ? [] : skeletons));
  };

  if (fromCache) {
    list.push(...memCache.list);
    status.textContent = '';
    draw(true);
    return { title: 'Memories', destroy: () => { dead = true; } };
  }

  // 1) Immich's own "on this day" memories
  try {
    const mems = await api('/memories');
    for (const mm of mems) {
      if (!mm.assets?.length) continue;
      // Label from the photos' own dates, not the server's year field: only call it "N years ago · on this day"
      // when the photos really were taken around today's date, and always show the real date.
      const dated = mm.assets.filter((a) => a.localDateTime || a.fileCreatedAt);
      if (!dated.length) continue;
      const dates = dated.map(assetDate).sort((a, b) => a - b);
      const yearCounts = new Map();
      for (const d of dates) yearCounts.set(d.getUTCFullYear(), (yearCounts.get(d.getUTCFullYear()) || 0) + 1);
      const year = [...yearCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const now = new Date();
      const doy = (d) => Date.UTC(2000, d.getUTCMonth(), d.getUTCDate()) / 864e5;
      const dayDiff = (d) => { const x = Math.abs(doy(d) - doy(now)); return Math.min(x, 366 - x); };
      const onThisDay = dates.filter((d) => dayDiff(d) <= 3).length / dates.length >= 0.6;
      const yrs = now.getUTCFullYear() - year;
      const place = topBy(mm.assets, (a) => a.exifInfo?.city, 1)[0];
      const range = fmtRange(dates[0], dates[dates.length - 1]);
      const real = onThisDay && yrs > 0;
      const mem = build({
        id: `d-${mm.id}`, kind: real ? 'day' : 'trip',
        title: real ? `${yrs} ${yrs === 1 ? 'year' : 'years'} ago` : range,
        subtitle: `${real ? 'On this day · ' + range : 'From your library'}${place ? ' · ' + place : ''}`,
        assets: mm.assets, place,
      });
      if (!real) mem.kicker = 'Memory';
      list.push(mem);
    }
    draw();
  } catch { /* server may not expose memories */ }

  // 2) Trips we synthesise from where the photos were taken
  try {
    const markers = await loadMarkers();
    const by = new Map();
    for (const m of markers) {
      if (!m.city) continue;
      const k = `${m.country || ''}|${m.city}`;
      by.set(k, (by.get(k) || 0) + 1);
    }
    const cities = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([k]) => k.split('|'));
    let idx = 0;
    const worker = async () => {
      while (idx < cities.length && !dead) {
        const [country, city] = cities[idx++];
        try {
          const assets = await fetchMany({ city, ...(country ? { country } : {}) }, 500, { people: true });
          for (const trip of splitTrips(assets)) {
            const d0 = assetDate(trip[0]), d1 = assetDate(trip[trip.length - 1]);
            const m = build({ id: `t-${city}-${d0.getTime()}`, kind: 'trip', title: city, subtitle: `${fmtRange(d0, d1)}${country ? ' · ' + country : ''}`, assets: trip, place: [city, country].filter(Boolean).join(', ') });
            list.push(m);
          }
        } catch { /* skip this city */ }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  } catch { /* no geodata */ }

  status.textContent = list.length ? '' : 'No memories yet — add dated, geotagged photos to Immich and they’ll gather here.';
  draw(true);
  if (!dead && list.length) memCache = { t: Date.now(), list: list.slice() };
  return { title: 'Memories', destroy: () => { dead = true; } };
}

function mosaic(m, count = 5) {
  const size = count > 5 ? 'preview' : 'thumbnail';
  const imgs = m.covers.slice(0, count);
  return h('div', { class: `mosaic n${imgs.length}` }, imgs.map((a) => h('div', { class: 'mo' }, h('img', { src: thumbUrl(a.id, size), loading: 'lazy', alt: '', draggable: 'false' }))));
}

function memoryCard(m, i) {
  const variant = i === 0 ? 'feature' : `v${i % 3}`;
  return h('a', { class: `memory in ${variant}`, href: `#/memories/${encodeURIComponent(m.id)}` },
    mosaic(m, i === 0 ? 7 : 5),
    h('div', { class: 'memory-shade' }),
    h('div', { class: 'memory-text' },
      h('div', { class: 'kicker' }, m.kicker || (m.kind === 'day' ? 'On this day' : 'Trip')),
      h('h3', {}, m.title),
      h('div', { class: 'memory-sub' }, m.subtitle),
      h('p', {}, m.summary)));
}

export async function memoryView(el, { id }) {
  const m = store.get(decodeURIComponent(id));
  if (!m) { location.hash = '#/memories'; return { title: 'Memories' }; }
  const big = mosaic(m, 7);
  el.append(
    h('section', { class: 'memory-hero' },
      big,
      h('div', { class: 'hero-shade' }),
      h('div', { class: 'hero-body' },
        h('div', { class: 'hero-text' },
          h('div', { class: 'kicker' }, m.kicker || (m.kind === 'day' ? 'On this day' : m.kind === 'custom' ? 'Slideshow' : 'Memory')),
          h('h1', {}, m.title),
          h('div', { class: 'memory-sub' }, m.subtitle),
          h('p', {}, m.summary),
          m.people.length ? h('div', { class: 'v-people' }, m.people.map((p) => h('span', { class: 'chip' }, p))) : null),
        h('div', { class: 'hero-btns' },
          h('button', { class: 'btn glass', title: 'Saves the first 2 minutes as an MP4', html: `${icon('download', 17)} Export video`, onclick: async (ev) => {
            const b = ev.currentTarget; b.disabled = true;
            try {
              const r = await exportMemory({ title: m.title, subtitle: m.subtitle, assets: m.assets, portrait: m.portrait, music: m.music });
              if (r) { toast(`Saved ${r.ext.toUpperCase()} — ${r.path}`); window.bridge.reveal(r.path); }
            } catch (e) { toast(`Export failed: ${e.message}`); } finally { b.disabled = false; }
          } }),
          h('button', { class: 'btn primary hero-play', html: `${icon('shuffle', 18)} Play Memory`, onclick: () => startSlideshow({ title: m.title, subtitle: m.subtitle, assets: m.assets, portrait: m.portrait, music: m.music }) })))),
    assetGrid(m.assets));
  return { title: m.title, back: m.back || '#/memories' };
}
