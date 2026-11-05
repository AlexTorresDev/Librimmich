import { shuffle } from './util.js';

export const api = (path, opts) => window.bridge.api(path, opts);

export const thumbUrl = (id, size = 'thumbnail') => `immich://asset/${id}/thumb?size=${size}`;
export const originalUrl = (id) => `immich://asset/${id}/original`;
export const videoUrl = (id) => `immich://asset/${id}/video`;
export const personUrl = (id) => `immich://person/${id}`;

export async function searchAssets(filter, page = 1, size = 200, { people = false } = {}) {
  const { query, ...rest } = filter;
  if (query) {
    // Text query -> Immich's smart (CLIP) search, which accepts the same filters.
    let r;
    try { r = await api('/search/smart', { method: 'POST', body: { query, ...rest, page, size, withExif: true } }); }
    catch { r = await api('/search/smart', { method: 'POST', body: { query, ...rest, page, size } }); }
    return r.assets;
  }
  const r = await api('/search/metadata', {
    method: 'POST',
    body: { ...rest, page, size, withExif: true, ...(people ? { withPeople: true } : {}), order: 'desc' },
  });
  return r.assets;
}

// Pull up to `max` assets for a filter (used to feed slideshows and memories).
export async function fetchMany(filter, max = 1500, opts = {}) {
  const out = [];
  let page = 1;
  while (out.length < max) {
    const r = await searchAssets(filter, page, Math.min(1000, max - out.length), opts);
    out.push(...r.items);
    if (!r.nextPage) break;
    page = Number(r.nextPage);
  }
  return out;
}

// Every month that has photos, newest first, as [{ key: 'YYYY-MM' (month 00-11), count }].
export async function timelineMonths() {
  const r = await api('/timeline/buckets?size=MONTH');
  return r.map((b) => {
    const d = new Date(b.timeBucket);
    return { key: `${d.getUTCFullYear()}-${String(d.getUTCMonth()).padStart(2, '0')}`, count: b.count };
  }).sort((a, b) => (a.key < b.key ? 1 : -1));
}

const detailCache = new Map();
export async function assetDetail(id) {
  if (!detailCache.has(id)) detailCache.set(id, api(`/assets/${id}`));
  return detailCache.get(id);
}

export const isVideo = (a) => a.type === 'VIDEO';

// Spread a handful of cover picks across a list so mosaics show variety.
export function spreadPick(assets, n) {
  const imgs = assets.filter((a) => !isVideo(a));
  const src = imgs.length >= n ? imgs : assets;
  if (src.length <= n) return src.slice();
  const out = [];
  const step = src.length / n;
  for (let i = 0; i < n; i++) out.push(src[Math.min(src.length - 1, Math.floor(i * step + Math.random() * step))]);
  return out;
}

export { shuffle };
