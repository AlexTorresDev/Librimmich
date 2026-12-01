import { shuffle } from './util.js';

export const api = (path, opts) => window.bridge.api(path, opts);

export const thumbUrl = (id, size = 'thumbnail') => `immich://asset/${id}/thumb?size=${size}`;
export const originalUrl = (id) => `immich://asset/${id}/original`;
export const videoUrl = (id) => `immich://asset/${id}/video`;
// 'dv', 'hlg', 'hdr10', 'sdr' or null (only the web app's server can tell); remembered per video
const kinds = new Map();
export function videoKind(id) {
  if (!window.bridge.videoKind) return Promise.resolve(null);
  if (!kinds.has(id)) kinds.set(id, window.bridge.videoKind(id).then((k) => { if (!k) kinds.delete(id); return k; }));
  return kinds.get(id);
}
export const kindLabel = (k) => (k === 'dv' ? 'Dolby Vision' : k === 'hlg' || k === 'hdr10' ? 'HDR' : '');
export const personUrl = (id) => `immich://person/${id}`;

// A Live Photo is a still plus a short hidden "motion" video. Immich marks the video as not visible, and the
// official apps ask only for visible assets – so must we, or every Live Photo shows up twice. Servers differ in
// what they call that filter (isVisible / visibility), so work out which one this server accepts and remember it.
const VISIBLE_VARIANTS = [{ isVisible: true, visibility: 'timeline' }, { isVisible: true }, { visibility: 'timeline' }, {}];
let visibleVariant = null;
const liveVideoIds = new Set(); // motion clips we've seen referenced by a still; dropped from any later results too

function dropLiveClips(items) {
  for (const x of items) if (x.livePhotoVideoId) liveVideoIds.add(x.livePhotoVideoId);
  return items.filter((x) => !liveVideoIds.has(x.id));
}
export const isLivePhoto = (x) => x.type !== 'VIDEO' && !!x.livePhotoVideoId;

export async function searchAssets(filter, page = 1, size = 200, { people = false } = {}) {
  const { query, ...rest } = filter;
  if (query) {
    // Text query -> Immich's smart (CLIP) search, which accepts the same filters.
    const base = { query, ...rest, ...(visibleVariant || {}), page, size };
    let r;
    try { r = await api('/search/smart', { method: 'POST', body: { ...base, withExif: true } }); }
    catch { r = await api('/search/smart', { method: 'POST', body: base }); }
    r.assets.items = dropLiveClips(r.assets.items);
    return r.assets;
  }
  const bodyFor = (extra) => ({ ...rest, ...extra, page, size, withExif: true, ...(people ? { withPeople: true } : {}), order: 'desc' });
  const variants = visibleVariant ? [visibleVariant] : VISIBLE_VARIANTS;
  let r, lastErr;
  for (const extra of variants) {
    try { r = await api('/search/metadata', { method: 'POST', body: bodyFor(extra) }); visibleVariant = extra; break; }
    catch (e) { lastErr = e; if (!/^400/.test(e.message)) throw e; } // 400 = this server doesn't know that filter; try the next spelling
  }
  if (!r) throw lastErr;
  r.assets.items = dropLiveClips(r.assets.items);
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
