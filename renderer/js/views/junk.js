// Junk finder: screenshots, receipts and paperwork, blurry shots and accidental photos, gathered for a quick tidy-up.
// Immich's smart search finds candidates; blurry and accidental ones are then measured on their thumbnails so only
// the real ones are shown. Favourites are never suggested, and nothing is deleted without a confirmation:
// deleted items go to Immich's trash.
import { h, icon, toast, plural, fmtBytes, assetDate, fmtDay } from '../util.js';
import { api, searchAssets, thumbUrl } from '../api.js';
import { pageHeader } from '../components.js';
import { openViewer } from '../viewer.js';
import { measure, pool } from '../fx.js';

const STATS_KEY = 'librimmich.cleanup.stats'; // shared with Clean Up so the savings add up in one place
const sizeOf = (a) => Number(a.exifInfo?.fileSizeInByte) || 0;

const KINDS = [
  { id: 'shots', label: 'Screenshots', icon: 'screenshot', blurb: 'Screenshots from your phone and computer.',
    queries: ['a screenshot of a phone screen', 'a screenshot of a computer screen', 'a screenshot of a chat conversation'], names: ['screenshot', 'screen shot'] },
  { id: 'paper', label: 'Receipts & paperwork', icon: 'edit', blurb: 'Receipts, documents, notes and labels you photographed once: pale, colourless photos that look like paper. Check before deleting.', measured: 'paper',
    queries: ['a photo of a shopping receipt', 'a photo of a printed document or form', 'a photo of handwritten notes or a whiteboard', 'a photo of a label, ticket or barcode'] },
  { id: 'blur', label: 'Blurry', icon: 'eye', blurb: 'Out of focus and shaky shots, measured for sharpness.', measured: 'blur',
    queries: ['a blurry out of focus photo', 'a photo with motion blur', 'a shaky blurry picture'] },
  { id: 'oops', label: 'Accidental', icon: 'close', blurb: 'Pocket shots, the floor, a finger over the lens, pitch-black photos.', measured: 'oops',
    queries: ['a dark black photo taken by accident', 'a photo of the inside of a pocket', 'a photo of the floor taken by accident', 'a finger covering the camera lens'] },
];
const found = new Map(); // kind id -> promise of candidate assets, kept while the app is open

async function candidates(kind) {
  const seen = new Map();
  const add = (items) => { for (const a of items) if (!seen.has(a.id) && !a.isFavorite && !a.isTrashed && a.type === 'IMAGE') seen.set(a.id, a); };
  for (const q of kind.queries) add((await searchAssets({ query: q, type: 'IMAGE' }, 1, kind.measured ? 150 : 60).catch(() => ({ items: [] }))).items);
  for (const n of kind.names || []) add((await searchAssets({ originalFileName: n, type: 'IMAGE' }, 1, 400).catch(() => ({ items: [] }))).items);
  let list = [...seen.values()];
  const shotLike = (a) => /screen ?shot/i.test(a.originalFileName || '') || (!a.exifInfo?.make && /\.png$/i.test(a.originalFileName || ''));
  if (kind.id !== 'shots') list = list.filter((a) => !shotLike(a)); // screenshots have their own tab
  if (kind.id === 'shots') list = list.filter((a) => /screen ?shot/i.test(a.originalFileName || '') || (!a.exifInfo?.make && /\.png$/i.test(a.originalFileName || '')));
  return list;
}

export async function junkView(el) {
  let kind = KINDS[0], strict = 0.5, items = [], token = 0;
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

  el.append(
    pageHeader('Junk finder', 'Screenshots, receipts, blurry and accidental photos, gathered for a quick tidy-up. Favourites are never included.'),
    tabs, blurb,
    h('div', { class: 'jk-bar' }, count, strictRow, h('span', { class: 'jk-gap' }), allBtn, delBtn),
    grid);

  // how "junky" each measured photo is, from 0 (fine) to 1 (certainly junk)
  const junkness = (a) => {
    const m = a._m; if (!m) return 0;
    if (kind.measured === 'blur') return m.mean < 35 ? 0 : Math.max(0, Math.min(1, 1 - Math.log10(1 + m.sharp) / 3)); // sharp ≈ 1000 → 0, ≈ 30 → 0.5; very dark ones are “Accidental”
    if (kind.measured === 'paper') return Math.max(0, Math.min(1, (m.mean - 90) / 90)) * Math.max(0, 1 - m.colour / 45); // bright and colourless, like paper
    const dark = Math.max(0, (60 - m.mean) / 60), flat = Math.max(0, (22 - m.contrast) / 22);
    return Math.max(dark, flat, Math.max(0, 1 - Math.log10(1 + m.sharp) / 2.4));
  };
  const visible = () => {
    if (!kind.measured) return items;
    const cut = 0.62 - strict * 0.3; // the slider moves how junky a photo must be to be shown
    return items.filter((a) => a._m && junkness(a) >= cut).sort((a, b) => junkness(b) - junkness(a));
  };

  function drawTabs() {
    tabs.replaceChildren(...KINDS.map((k) => h('button', { class: k === kind ? 'on' : '', onclick: () => { if (k !== kind) { kind = k; load(); } } }, k.label)));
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
    strictRow.style.display = kind.measured ? '' : 'none';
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

  async function load() {
    const my = ++token;
    drawTabs(); blurb.textContent = kind.blurb; items = [];
    grid.dataset.loading = '1'; grid.replaceChildren(h('div', { class: 'stream-status' }, 'Looking through your library…')); paint();
    try {
      if (!found.has(kind.id)) found.set(kind.id, candidates(kind).catch((e) => { found.delete(kind.id); throw e; }));
      const list = await found.get(kind.id);
      if (my !== token) return;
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
        for (const p of found.values()) p.then((l) => { for (let i = l.length - 1; i >= 0; i--) if (gone.has(l[i].id)) l.splice(i, 1); }).catch(() => {});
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
