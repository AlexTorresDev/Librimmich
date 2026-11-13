// Shared pieces for the "make something from your photos" pages: One-click reel, Growing up, Year in review,
// Junk finder and the quiz.
import { h, assetDate, shuffle, parseDuration } from './util.js';
import { api, personUrl, thumbUrl, isLivePhoto } from './api.js';

let uid = 0;
export const newId = () => `x${Date.now().toString(36)}${(uid++).toString(36)}`;

/** Everyone with a name, most photographed first (Immich already sorts them that way). */
let peopleP = null;
export function namedPeople() {
  if (!peopleP) peopleP = (async () => {
    const out = [];
    for (let page = 1; page < 20; page++) {
      const r = await api(`/people?size=500&page=${page}&withHidden=false`);
      out.push(...(r.people || []).filter((p) => p.name));
      if (!r.hasNextPage) break;
    }
    return out;
  })().catch((e) => { peopleP = null; throw e; });
  return peopleP;
}

/** A row of round faces to pick one person from, with a search box when there are many. */
export function personPicker({ onPick, selected = null, limit = 60 } = {}) {
  const grid = h('div', { class: 'fx-people' });
  const q = h('input', { class: 'fx-search', type: 'search', placeholder: 'Find a person…' });
  const root = h('div', { class: 'fx-picker' }, q, grid);
  let all = [], sel = selected;
  const draw = () => {
    const s = q.value.trim().toLowerCase();
    const list = all.filter((p) => !s || p.name.toLowerCase().includes(s)).slice(0, limit);
    grid.replaceChildren(...(list.length ? list.map((p) => h('button', { class: `fx-person${sel === p.id ? ' on' : ''}`, type: 'button', onclick: () => { sel = p.id; draw(); onPick?.(p); } },
      h('img', { src: personUrl(p.id), alt: '', loading: 'lazy', draggable: 'false' }), h('span', {}, p.name)))
      : [h('p', { class: 'fx-muted' }, all.length ? 'Nobody by that name.' : 'No named people yet. Name faces in Immich and they show up here.')]));
  };
  q.addEventListener('input', draw);
  grid.append(h('p', { class: 'fx-muted' }, 'Loading people…'));
  namedPeople().then((list) => { all = list; q.style.display = list.length > 12 ? '' : 'none'; draw(); })
    .catch((e) => grid.replaceChildren(h('p', { class: 'fx-muted' }, `Couldn’t load people: ${e.message}`)));
  return root;
}

/** Album covers to pick one album from. */
export function albumPicker({ onPick } = {}) {
  const grid = h('div', { class: 'fx-albums' }, h('p', { class: 'fx-muted' }, 'Loading albums…'));
  let sel = null;
  api('/albums').then((list) => {
    list = list.filter((a) => a.assetCount > 0).sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));
    const draw = () => grid.replaceChildren(...(list.length ? list.slice(0, 60).map((a) => h('button', { class: `fx-album${sel === a.id ? ' on' : ''}`, type: 'button', onclick: () => { sel = a.id; draw(); onPick?.(a); } },
      h('div', { class: 'fx-cover' }, a.albumThumbnailAssetId ? h('img', { src: thumbUrl(a.albumThumbnailAssetId), alt: '', loading: 'lazy', draggable: 'false' }) : null),
      h('b', {}, a.albumName), h('span', {}, `${a.assetCount} items`))) : [h('p', { class: 'fx-muted' }, 'No albums yet.')]));
    draw();
  }).catch((e) => grid.replaceChildren(h('p', { class: 'fx-muted' }, `Couldn’t load albums: ${e.message}`)));
  return grid;
}

/** A row of choice chips. opts: [[value, label], ...]. */
export function chips(opts, get, set) {
  const el = h('div', { class: 'fx-chips' });
  const draw = () => el.replaceChildren(...opts.map(([v, l]) => h('button', { type: 'button', class: `fx-chip${get() === v ? ' on' : ''}`, onclick: () => { set(v); draw(); } }, l)));
  draw();
  return el;
}

/** A photo a person would actually want in a video: not a screenshot, not the hidden half of a Live Photo. */
export const isCameraPhoto = (a) => a.type === 'IMAGE' && !(!a.exifInfo?.make && /\.png$/i.test(a.originalFileName || ''));
export const usable = (a) => !a.isTrashed && !a.isArchived && (a.type === 'VIDEO' || isCameraPhoto(a) || isLivePhoto(a));

/** k items spread evenly through a list. */
export function evenly(list, k) {
  if (k >= list.length) return list.slice();
  return Array.from({ length: k }, (_, i) => list[Math.floor((i + 0.5) * list.length / k)]);
}

/**
 * Chooses n shots for a video: favourites first, then the rest spread through time; near-identical shots
 * (taken seconds apart) count once, and at most a quarter are videos. Returned oldest first.
 */
export function chooseShots(pool, n, { videos = true } = {}) {
  const byDate = pool.filter((a) => (videos ? true : a.type !== 'VIDEO')).sort((a, b) => assetDate(a) - assetDate(b));
  const kept = []; let last = null;
  for (const a of byDate) { // one shot per burst
    const t = assetDate(a).getTime();
    if (last && t - assetDate(last).getTime() < 8000) { if (a.isFavorite && !last.isFavorite) kept[kept.length - 1] = a; continue; }
    kept.push(a); last = a;
  }
  const favs = kept.filter((a) => a.isFavorite);
  const out = new Set(evenly(favs, Math.min(favs.length, Math.ceil(n / 2))));
  const rest = kept.filter((a) => !out.has(a));
  for (const a of evenly(rest, Math.max(0, n - out.size))) out.add(a);
  let list = [...out];
  const maxVid = Math.floor(n / 4);
  const vids = list.filter((a) => a.type === 'VIDEO');
  if (vids.length > maxVid) { const drop = new Set(shuffle(vids).slice(maxVid)); list = list.filter((a) => !drop.has(a)); }
  return list.sort((a, b) => assetDate(a) - assetDate(b));
}

/** A clip for the Video Creator from a library asset. */
export function clipOf(a, { dur = 2, caption = '', focus = null } = {}) {
  if (a.type === 'VIDEO') {
    const src = parseDuration(a.duration);
    return { id: newId(), kind: 'video', assetId: a.id, name: a.originalFileName || a.id, dur: 4, tIn: 0, tOut: Math.max(0.5, Math.min(src || 4, 4)), srcDur: src, caption, volume: 0.25 };
  }
  return { id: newId(), kind: 'photo', assetId: a.id, name: a.originalFileName || a.id, dur, tIn: 0, tOut: 0, srcDur: 0, caption, volume: 1, ...(focus ? { focus } : {}) };
}

/** Big centred text over the start of a video. */
export const titleText = (text, aspect, dur = 2.5) => ({ id: newId(), text, start: 0, dur, x: 0.5, y: aspect === '9:16' ? 0.72 : 0.8, size: aspect === '9:16' ? 0.06 : 0.085, color: '#ffffff', bg: false, bold: true, anim: 'pop', font: 'sans' });

/** Runs jobs a few at a time; onEach(done, total) after each. */
export async function pool(items, worker, { parallel = 6, onEach } = {}) {
  const out = new Array(items.length); let next = 0, done = 0;
  const run = async () => { while (next < items.length) { const i = next++; try { out[i] = await worker(items[i], i); } catch { out[i] = null; } onEach?.(++done, items.length); } };
  await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, run));
  return out;
}

/** Brightness, contrast and sharpness of a photo, measured on its small thumbnail. */
const looks = new Map();
export function measure(a) {
  if (!looks.has(a.id)) looks.set(a.id, (async () => {
    const r = await fetch(thumbUrl(a.id));
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const bmp = await createImageBitmap(await r.blob());
    const W = 160, H = Math.max(8, Math.round(160 * bmp.height / bmp.width));
    const cv = new OffscreenCanvas(W, H), x = cv.getContext('2d', { willReadFrequently: true });
    x.drawImage(bmp, 0, 0, W, H); bmp.close?.();
    const d = x.getImageData(0, 0, W, H).data, g = new Float32Array(W * H);
    let sum = 0, rg = 0, yb = 0, rg2 = 0, yb2 = 0;
    for (let i = 0; i < W * H; i++) {
      const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2], v = 0.299 * r + 0.587 * gg + 0.114 * b; g[i] = v; sum += v;
      const a1 = r - gg, a2 = (r + gg) / 2 - b; rg += a1; yb += a2; rg2 += a1 * a1; yb2 += a2 * a2;
    }
    const N = W * H, colour = Math.sqrt(Math.max(0, rg2 / N - (rg / N) ** 2) + Math.max(0, yb2 / N - (yb / N) ** 2)) + 0.3 * Math.hypot(rg / N, yb / N); // how colourful (Hasler and Süsstrunk)
    const mean = sum / (W * H); let vs = 0; for (let i = 0; i < W * H; i++) vs += (g[i] - mean) ** 2;
    let ls = 0, ls2 = 0, n = 0;
    for (let y = 1; y < H - 1; y++) for (let xx = 1; xx < W - 1; xx++) { const i = y * W + xx, l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - W] - g[i + W]; ls += l; ls2 += l * l; n++; }
    return { mean, contrast: Math.sqrt(vs / (W * H)), sharp: ls2 / n - (ls / n) ** 2, colour };
  })().catch((e) => { looks.delete(a.id); throw e; }));
  return looks.get(a.id);
}
