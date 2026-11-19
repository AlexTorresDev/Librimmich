// How much space each month of the library takes, and sorting months and years by date, item count or space.
// Immich only reports item counts per month, so sizes are added up from each item's file size, a month at a time.
// They are kept on this device and a month is only measured again when its item count changes.
import { h } from './util.js';
import { api, fetchMany } from './api.js';

const SORT_KEY = 'librimmich.monthSort';
export const getSort = () => { try { return localStorage.getItem(SORT_KEY) || 'date'; } catch { return 'date'; } };
const setSort = (v) => { try { localStorage.setItem(SORT_KEY, v); } catch { /* storage unavailable */ } };

let userP = null;
const cacheKey = async () => {
  userP ||= api('/users/me').then((u) => u?.id || 'me').catch(() => 'me');
  return `librimmich.monthSizes.${await userP}`; // per account: two people's libraries never share sizes
};
const readCache = async () => { try { return JSON.parse(localStorage.getItem(await cacheKey()) || '{}'); } catch { return {}; } };
const writeCache = async (c) => { try { localStorage.setItem(await cacheKey(), JSON.stringify(c)); } catch { /* storage full or unavailable */ } };
const range = (key) => { const y = +key.slice(0, 4), mo = +key.slice(5); return { takenAfter: new Date(Date.UTC(y, mo, 1)).toISOString(), takenBefore: new Date(Date.UTC(y, mo + 1, 1) - 1).toISOString() }; };

/** Sizes already measured and still valid (same item count), as Map month key -> bytes. */
export async function knownSizes(months) {
  const c = await readCache(), out = new Map();
  for (const m of months) if (c[m.key] && c[m.key].count === m.count) out.set(m.key, c[m.key].bytes);
  return out;
}

/** Measures every month not measured yet. onProgress(done, total) after each month. */
export async function measureSizes(months, { onProgress, isCancelled } = {}) {
  const c = await readCache(), todo = months.filter((m) => !(c[m.key] && c[m.key].count === m.count));
  let done = 0, next = 0;
  const run = async () => {
    while (next < todo.length && !isCancelled?.()) {
      const m = todo[next++];
      try {
        const items = await fetchMany(range(m.key), 50000);
        c[m.key] = { count: m.count, bytes: items.reduce((s, a) => s + (Number(a.exifInfo?.fileSizeInByte) || 0), 0) };
      } catch { /* try again next time */ }
      onProgress?.(++done, todo.length);
      if (done % 5 === 0) await writeCache(c); // keep what's measured even if the page is left half way
    }
  };
  await Promise.all([run(), run(), run()]);
  await writeCache(c);
  return knownSizes(months);
}

/** The "Sort by" control. onChange(value) when the choice changes. */
export function sortControl(onChange) {
  const opts = [['date', 'Newest first'], ['items', 'Most items'], ['space', 'Most space']];
  const el = h('div', { class: 'seg sort-seg', title: 'Sort' });
  const draw = () => el.replaceChildren(...opts.map(([v, l]) => h('button', { class: getSort() === v ? 'on' : '', onclick: () => { if (getSort() !== v) { setSort(v); draw(); onChange(v); } } }, l)));
  draw();
  return el;
}

/** Orders groups ({ key, count, bytes }) by the current sort; date order is left as it is (newest first). */
export function sortGroups(list, sort = getSort()) {
  if (sort === 'items') return list.slice().sort((a, b) => b.count - a.count || (a.key < b.key ? 1 : -1));
  if (sort === 'space') return list.slice().sort((a, b) => (b.bytes || 0) - (a.bytes || 0) || b.count - a.count);
  return list;
}

/** Sizes for the months; when sorting by space, measures the missing ones first, reporting progress in statusEl. */
export async function sizesFor(months, statusEl, alive) {
  let s = await knownSizes(months);
  if (getSort() === 'space' && s.size < months.length) {
    statusEl.textContent = 'Working out how much space each month takes…';
    s = await measureSizes(months, { onProgress: (d, t) => { statusEl.textContent = `Working out how much space each month takes… ${d} of ${t} months (only needed once)`; }, isCancelled: () => !alive() });
  }
  return s;
}
