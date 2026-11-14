// Junk finder: screenshots, receipts and paperwork, blurry shots and accidental photos, gathered for a quick tidy-up.
// Immich's smart search finds candidates; blurry and accidental ones are then measured on their thumbnails so only
// the real ones are shown. Favourites are never suggested, and nothing is deleted without a confirmation:
// deleted items go to Immich's trash.
import { h, icon, toast, plural, fmtBytes, assetDate, fmtDay } from '../util.js';
import { api, searchAssets, fetchMany, timelineMonths, thumbUrl } from '../api.js';
import { pageHeader } from '../components.js';
import { openViewer } from '../viewer.js';
import { measure, pool } from '../fx.js';

const STATS_KEY = 'librimmich.cleanup.stats'; // shared with Clean Up so the savings add up in one place
const sizeOf = (a) => Number(a.exifInfo?.fileSizeInByte) || 0;

const KINDS = [
  { id: 'shots', label: 'Screenshots', blurb: 'Screenshots from your phone and computer, found by their file name and type as well as by what’s in them.',
    queries: ['a screenshot of a phone screen', 'a screenshot of a computer screen', 'a screenshot of a chat conversation', 'a screenshot of a website', 'a screenshot of a social media post', 'a screenshot of a map'] },
  { id: 'similar', label: 'Similar shots', similar: true, blurb: 'Bursts of near-identical photos taken seconds apart. The sharpest (or your favourite) of each burst is kept; the rest are suggested.' },
  { id: 'blur', label: 'Blurry', measured: 'blur', blurb: 'Out of focus and shaky shots, measured for sharpness.',
    queries: ['a blurry out of focus photo', 'a photo with motion blur', 'a shaky blurry picture', 'an out of focus photo of a person', 'a blurry photo taken from a moving car', 'a blurry photo at night', 'a grainy unclear photo'] },
  { id: 'oops', label: 'Accidental', measured: 'oops', blurb: 'Pocket shots, the floor, the ceiling, a finger over the lens, pitch-black photos.',
    queries: ['a dark black photo taken by accident', 'a completely black photo', 'a photo of the inside of a pocket or bag', 'a photo of the floor taken by accident', 'a photo of shoes and feet', 'a photo of a ceiling', 'a finger covering the camera lens', 'a photo of a plain wall', 'a very dark photo with nothing in it'] },
  { id: 'paper', label: 'Receipts & paperwork', measured: 'paper', blurb: 'Receipts, documents, notes, labels and photos of screens you took once. Check before deleting.',
    queries: ['a photo of a shopping receipt', 'a photo of a printed document or form', 'a photo of handwritten notes', 'a photo of a whiteboard', 'a photo of a label, ticket or barcode', 'a photo of a bill or invoice', 'a photo of a menu', 'a photo of a business card', 'a photo of a page of a book', 'a photo of a computer screen or TV screen', 'a photo of a sign or notice'] },
];
const found = new Map(); // kind id + scope -> promise of { list, groups }, kept while the app is open
const shotLike = (a) => /screen ?shot|screen_shot|^screen|scrnshot/i.test(a.originalFileName || '') || (!a.exifInfo?.make && /\.png$/i.test(a.originalFileName || ''));

/** All results of a smart search, a page at a time, up to max. */
async function smartAll(q, max) {
  const out = [];
  for (let page = 1; out.length < max; page++) {
    const r = await searchAssets({ query: q, type: 'IMAGE' }, page, 250).catch(() => null);
    if (!r) break; out.push(...r.items);
    if (!r.nextPage || !r.items.length) break;
  }
  return out.slice(0, max);
}

async function candidates(kind, say) {
  const seen = new Map();
  const add = (items) => { for (const a of items) if (!seen.has(a.id) && !a.isFavorite && !a.isTrashed && a.type === 'IMAGE') seen.set(a.id, a); };
  let n = 0;
  if (kind.id === 'shots') { // by name and type first: that finds every one, whatever is in it
    for (const name of ['screenshot', 'screen shot', 'screen_shot', '.png']) { say(`Looking for screenshots… ${seen.size} so far`); add(await fetchMany({ originalFileName: name, type: 'IMAGE' }, 20000).catch(() => [])); }
  }
  for (const q of kind.queries) { say(`Searching your library… ${++n} of ${kind.queries.length}`); add(await smartAll(q, kind.measured ? 500 : 250)); }
  let list = [...seen.values()];
  return kind.id === 'shots' ? list.filter(shotLike) : list.filter((a) => !shotLike(a)); // screenshots have their own tab
}

/** Bursts: photos taken within a few seconds of each other. In each, keep the favourite or the sharpest. */
async function similarGroups(scope, say) {
  const months = (await timelineMonths()).slice(0, scope === 'all' ? 1e6 : 12);
  const all = []; let i = 0;
  for (const m of months) {
    const y = +m.key.slice(0, 4), mo = +m.key.slice(5);
    say(`Reading your photos… month ${++i} of ${months.length}`);
    all.push(...await fetchMany({ takenAfter: new Date(Date.UTC(y, mo, 1)).toISOString(), takenBefore: new Date(Date.UTC(y, mo + 1, 1) - 1).toISOString(), type: 'IMAGE' }, 20000).catch(() => []));
  }
  const photos = all.filter((a) => !a.isTrashed && !shotLike(a)).sort((a, b) => assetDate(a) - assetDate(b));
  const groups = []; let cur = [];
  for (const a of photos) {
    if (cur.length && assetDate(a) - assetDate(cur[cur.length - 1]) > 3000) { if (cur.length > 1) groups.push(cur); cur = []; }
    cur.push(a);
  }
  if (cur.length > 1) groups.push(cur);
  const members = groups.filter((g) => !g.some((a) => a.isFavorite)).flat();
  await pool(members, async (a) => { a._m = await measure(a); }, { parallel: 6, onEach: (d, t) => say(`Comparing similar shots… ${d} of ${t}`) });
  return groups.map((g) => {
    const keep = g.find((a) => a.isFavorite) || g.slice().sort((a, b) => (b._m?.sharp || 0) - (a._m?.sharp || 0))[0];
    return { keep, extras: g.filter((a) => a !== keep && !a.isFavorite) };
  }).filter((g) => g.extras.length).reverse(); // newest first
}

export async function junkView(el) {
  let kind = KINDS[0], strict = 0.6, items = [], groups = [], token = 0, scope = 'recent';
  const counts = new Map();
  const picked = new Set();
  const tabs = h('div', { class: 'seg jk-tabs' });
  const blurb = h('p', { class: 'fx-muted jk-blurb' });
  const grid = h('div', { class: 'jk-grid' });
  const count = h('span', { class: 'jk-count' });
  const delBtn = h('button', { class: 'btn danger', disabled: true, onclick: () => confirmDelete() });
  const allBtn = h('button', { class: 'btn', onclick: () => { const shown = visible(); const every = shown.every((a) => picked.has(a.id)); shown.forEach((a) => (every ? picked.delete(a.id) : picked.add(a.id))); paint(); } }, 'Select all');
  const strictIn = h('input', { type: 'range', min: 0, max: 1, step: 0.05, value: strict });
  strictIn.addEventListener('input', () => { strict = Number(strictIn.value); paint(); });
  const strictRow = h('label', { class: 'jk-strict' }, h('span', {}, 'Fewer'), strictIn, h('span', {}, 'More'));
  const scopeRow = h('div', { class: 'seg jk-scope' });
  const drawScope = () => scopeRow.replaceChildren(...[['recent', 'Last 12 months'], ['all', 'All years']].map(([v, l]) => h('button', { class: scope === v ? 'on' : '', onclick: () => { if (scope !== v) { scope = v; drawScope(); load(); } } }, l)));
  drawScope();

  el.append(
    pageHeader('Junk finder', 'Screenshots, receipts, blurry and accidental photos, gathered for a quick tidy-up. Favourites are never included.'),
    tabs, blurb,
    h('div', { class: 'jk-bar' }, count, strictRow, scopeRow, h('span', { class: 'jk-gap' }), allBtn, delBtn),
    grid);

  // how "junky" each measured photo is, from 0 (fine) to 1 (certainly junk)
  const junkness = (a) => {
    const m = a._m; if (!m) return 0;
    if (kind.measured === 'blur') return m.mean < 35 ? 0 : Math.max(0, Math.min(1, 1 - Math.log10(1 + m.sharp) / 3)); // sharp ≈ 1000 → 0, ≈ 30 → 0.5; very dark ones are “Accidental”
    if (kind.measured === 'paper') return Math.max(0, Math.min(1, (m.mean - 90) / 90)) * Math.max(0, 1 - m.colour / 45); // bright and colourless, like paper
    const dark = Math.max(0, (60 - m.mean) / 60), flat = Math.max(0, (22 - m.contrast) / 22);
    const soft = Math.max(0, 1 - Math.log10(1 + m.sharp) / 2.4);
    return Math.max(dark, flat, soft * (m.contrast < 18 ? 1 : 0.4)); // soft and almost featureless, not just a little soft
  };
  const visible = () => {
    if (!kind.measured) return items;
    const cut = 0.72 - strict * 0.5; // the slider moves how junky a photo must be to be shown
    return items.filter((a) => a._m && junkness(a) >= cut).sort((a, b) => junkness(b) - junkness(a));
  };

  function drawTabs() {
    tabs.replaceChildren(...KINDS.map((k) => h('button', { class: k === kind ? 'on' : '', onclick: () => { if (k !== kind) { kind = k; load(); } } }, k.label, counts.has(k.id) ? h('em', {}, String(counts.get(k.id))) : null)));
  }
  function paint() {
    const shown = visible();
    const sel = shown.filter((a) => picked.has(a.id));
    const bytes = sel.reduce((s, a) => s + sizeOf(a), 0);
    count.textContent = shown.length ? `${plural(shown.length, 'photo')}${sel.length ? ` · ${sel.length} selected` : ''}` : '';
    delBtn.disabled = !sel.length;
    delBtn.innerHTML = `${icon('trash', 16)} ${sel.length ? `Move ${sel.length} to trash${bytes ? ` · ${fmtBytes(bytes)}` : ''}` : 'Move to trash'}`;
    allBtn.textContent = shown.length && shown.every((a) => picked.has(a.id)) ? 'Select none' : 'Select all';
    allBtn.disabled = !shown.length;
    strictRow.style.display = kind.measured ? '' : 'none'; scopeRow.style.display = kind.similar ? '' : 'none';
    if (!grid.dataset.loading) counts.set(kind.id, shown.length), drawTabs();
    if (!grid.dataset.loading && kind.similar) { paintGroups(); return; }
    if (!grid.dataset.loading) {
      grid.replaceChildren(...(shown.length ? shown.map((a, i) => {
        const t = h('div', { class: `jk-tile${picked.has(a.id) ? ' on' : ''}`, title: `${a.originalFileName || ''} · ${fmtDay(assetDate(a))}`, onclick: () => { picked.has(a.id) ? picked.delete(a.id) : picked.add(a.id); paint(); } },
          h('img', { src: thumbUrl(a.id), alt: '', loading: 'lazy', draggable: 'false' }),
          h('span', { class: 'jk-ck', html: icon('check', 14) }),
          h('button', { class: 'jk-open', title: 'Look closer', html: icon('expand', 14), onclick: (e) => { e.stopPropagation(); openViewer(shown, i); } }));
        return t;
      }) : [h('p', { class: 'empty' }, kind.measured ? 'Nothing found at this setting. Slide towards “More” to see more.' : 'Nothing found. Your library is tidy here.')]));
    }
  }

  const tileOf = (a, list, i) => h('div', { class: `jk-tile${picked.has(a.id) ? ' on' : ''}`, title: `${a.originalFileName || ''} · ${fmtDay(assetDate(a))}`, onclick: () => { picked.has(a.id) ? picked.delete(a.id) : picked.add(a.id); paint(); } },
    h('img', { src: thumbUrl(a.id), alt: '', loading: 'lazy', draggable: 'false' }),
    h('span', { class: 'jk-ck', html: icon('check', 14) }),
    h('button', { class: 'jk-open', title: 'Look closer', html: icon('expand', 14), onclick: (e) => { e.stopPropagation(); openViewer(list, i); } }));
  function paintGroups() {
    const live = groups.map((g) => ({ ...g, extras: g.extras.filter((a) => items.includes(a)) })).filter((g) => g.extras.length);
    grid.replaceChildren(...(live.length ? live.slice(0, 400).map((g) => {
      const all = [g.keep, ...g.extras];
      return h('div', { class: 'jk-group' },
        h('div', { class: 'jk-ghead' }, `${all.length} shots · ${fmtDay(assetDate(g.keep))}`),
        h('div', { class: 'jk-grid' },
          h('div', { class: 'jk-tile keep', title: 'This one is kept', onclick: () => openViewer(all, 0) }, h('img', { src: thumbUrl(g.keep.id), alt: '', loading: 'lazy', draggable: 'false' }), h('span', { class: 'jk-keep' }, 'Keep')),
          ...g.extras.map((a, i) => tileOf(a, all, i + 1))));
    }) : [h('p', { class: 'empty' }, scope === 'recent' ? 'No bursts of similar shots in the last 12 months. Try “All years”.' : 'No bursts of similar shots found.')]));
  }

  async function load() {
    const my = ++token;
    drawTabs(); blurb.textContent = kind.blurb; items = [];
    grid.dataset.loading = '1'; grid.replaceChildren(h('div', { class: 'stream-status' }, 'Looking through your library…')); paint();
    try {
      const say = (t) => { if (my === token && grid.firstChild) grid.firstChild.textContent = t; };
      const key = kind.similar ? `similar:${scope}` : kind.id;
      if (!found.has(key)) found.set(key, (kind.similar ? similarGroups(scope, say).then((g) => ({ groups: g, list: g.flatMap((x) => x.extras) })) : candidates(kind, say).then((list) => ({ list }))).catch((e) => { found.delete(key); throw e; }));
      const res = await found.get(key);
      if (my !== token) return;
      const list = res.list; groups = res.groups || [];
      if (kind.measured) {
        await pool(list, async (a) => { a._m = await measure(a); }, { parallel: 6, onEach: (n, t) => { if (my === token) grid.firstChild.textContent = `Checking photos… ${n} of ${t}`; } });
        if (my !== token) return;
      }
      items = list;
    } catch (e) { if (my === token) { delete grid.dataset.loading; grid.replaceChildren(h('p', { class: 'empty' }, `Couldn’t search your library: ${e.message}`)); } return; }
    delete grid.dataset.loading; paint();
  }

  function confirmDelete() {
    const sel = visible().filter((a) => picked.has(a.id)); if (!sel.length) return;
    const bytes = sel.reduce((s, a) => s + sizeOf(a), 0);
    const go = h('button', { class: 'btn danger' }, `Move ${sel.length} to trash`), close = h('button', { class: 'btn' }, 'Cancel');
    const modal = h('div', { class: 'modal' }, h('div', { class: 'modal-card' },
      h('h2', {}, `Move ${plural(sel.length, 'photo')} to the trash?`),
      h('p', { class: 'lead' }, `They go to Immich’s trash${bytes ? ` (${fmtBytes(bytes)})` : ''}, where you can restore them until Immich empties it.`),
      h('div', { class: 'jk-preview' }, sel.slice(0, 12).map((a) => h('img', { src: thumbUrl(a.id), alt: '' }))),
      h('div', { class: 'modal-actions' }, close, go)));
    document.getElementById('overlay-root').append(modal);
    close.onclick = () => modal.remove();
    go.onclick = async () => {
      go.disabled = close.disabled = true; go.textContent = 'Moving…';
      try {
        const ids = sel.map((a) => a.id);
        for (let i = 0; i < ids.length; i += 200) await api('/assets', { method: 'DELETE', body: { ids: ids.slice(i, i + 200), force: false } });
        const gone = new Set(ids);
        for (const p of found.values()) p.then(({ list: l }) => { for (let i = l.length - 1; i >= 0; i--) if (gone.has(l[i].id)) l.splice(i, 1); }).catch(() => {});
        items = items.filter((a) => !gone.has(a.id)); ids.forEach((id) => picked.delete(id));
        try { const s = { bytes: 0, items: 0, runs: 0, ...JSON.parse(localStorage.getItem(STATS_KEY) || '{}') }; s.bytes += bytes; s.items += ids.length; s.runs += 1; s.last = Date.now(); localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
        modal.remove(); paint();
        toast(`Moved ${plural(ids.length, 'photo')} to the trash${bytes ? ` · ${fmtBytes(bytes)} freed` : ''}`);
      } catch (e) {
        go.disabled = close.disabled = false; go.textContent = `Move ${sel.length} to trash`;
        toast(/403|permission/i.test(e.message) ? `Immich refused: your API key needs the “asset.delete” permission. (${e.message})` : `Couldn’t delete: ${e.message}`);
      }
    };
  }

  load();
  return { title: 'Junk finder', back: '#/cleanup' };
}
