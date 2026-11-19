import { h, icon, iconNode, toast } from './util.js';
import { api } from './api.js';

// Multi-select for every photo grid. Tick the circle on a photo (or Shift-click to tick a range); once anything is
// ticked, clicking photos ticks them instead of opening them. A bar at the bottom offers the bulk actions.
const picked = new Map(); // id -> asset
let lastEl = null;
let bar = null;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export const selectedCount = () => picked.size;
export const isPicked = (id) => picked.has(id);

function paint() {
  document.body.classList.toggle('selecting', picked.size > 0);
  for (const el of document.querySelectorAll('.jitem')) el.classList.toggle('picked', !!el._asset && picked.has(el._asset.id));
  drawBar();
}

export function clearSelection() { picked.clear(); lastEl = null; paint(); }

/** Called from a tile's click handlers. `range` = Shift held. */
export function toggle(el, a, range = false) {
  if (range && lastEl && lastEl !== el && lastEl.isConnected) {
    const all = [...document.querySelectorAll('.jitem')].filter((x) => x._asset);
    const i = all.indexOf(lastEl), j = all.indexOf(el);
    if (i >= 0 && j >= 0) {
      const on = !picked.has(a.id);
      for (const x of all.slice(Math.min(i, j), Math.max(i, j) + 1)) { if (on) picked.set(x._asset.id, x._asset); else picked.delete(x._asset.id); }
      lastEl = el; paint(); return;
    }
  }
  if (picked.has(a.id)) picked.delete(a.id); else picked.set(a.id, a);
  lastEl = el;
  paint();
}

/** Decorate a grid tile; returns true if the click was a selection click (so the caller shouldn't open the viewer). */
export function wireTile(el, a) {
  el._asset = a;
  if (picked.has(a.id)) el.classList.add('picked');
  el.append(h('span', { class: 'selck', title: 'Select', onclick: (e) => { e.preventDefault(); e.stopPropagation(); toggle(el, a, e.shiftKey); } }, iconNode('check', 14)));
}
export function selectClick(el, a, ev) {
  if (picked.size || ev.shiftKey || ev.ctrlKey || ev.metaKey) { ev.preventDefault(); toggle(el, a, ev.shiftKey); return true; }
  return false;
}

// ---------- the action bar ----------
function drawBar() {
  if (!picked.size) { bar?.remove(); bar = null; return; }
  if (!bar) { bar = h('div', { class: 'selbar' }); document.body.append(bar); }
  const mk = (ic, label, fn, cls = '') => h('button', { class: `btn ${cls}`, html: `${icon(ic, 15)} <span>${label}</span>`, onclick: fn });
  bar.replaceChildren(
    h('button', { class: 'icon-btn', title: 'Clear selection (Esc)', html: icon('close', 16), onclick: clearSelection }),
    h('b', { class: 'selcount' }, `${picked.size} selected`),
    h('button', { class: 'btn sel-link', onclick: selectAllShown }, 'Select all shown'),
    h('span', { class: 'selgap' }),
    mk('albums', 'Add to album', addToAlbum),
    mk('download', 'Download', downloadAll),
    mk('trash', 'Delete', deleteAll, 'danger'),
  );
}

function selectAllShown() {
  for (const el of document.querySelectorAll('.jitem')) if (el._asset) picked.set(el._asset.id, el._asset);
  paint();
}

const items = () => [...picked.values()];
const modal = (...kids) => { const m = h('div', { class: 'modal' }, h('div', { class: 'modal-card' }, ...kids)); document.getElementById('overlay-root').append(m); m.addEventListener('mousedown', (e) => { if (e.target === m) m.remove(); }); return m; };
const permMsg = (e, what) => /403|permission/i.test(e.message) ? `Immich refused: your API key can’t ${what}. Create a key with all permissions in Immich and paste it in Settings. (${e.message})` : e.message;

// ---------- add to album ----------
async function addToAlbum() {
  const sel = items(), ids = sel.map((a) => a.id);
  const list = h('div', { class: 'sel-albums' }, h('p', { class: 'lead' }, 'Loading albums…'));
  const nameInp = h('input', { type: 'text', placeholder: 'New album name', maxlength: 100 });
  const msg = h('p', { class: 'lead' });
  const m = modal(h('h2', {}, `Add ${plural(ids.length, 'item')} to an album`), msg, h('div', { class: 'sel-new' }, nameInp, h('button', { class: 'btn primary', onclick: () => run(null, nameInp.value.trim()) }, 'Create & add')), h('hr'), list,
    h('div', { class: 'modal-actions' }, h('button', { class: 'btn', onclick: () => m.remove() }, 'Cancel')));
  nameInp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') run(null, nameInp.value.trim()); });
  const busy = (b) => m.querySelectorAll('button, input').forEach((x) => { x.disabled = b; });
  async function run(album, newName) {
    if (!album && !newName) { nameInp.focus(); return; }
    busy(true); msg.textContent = 'Adding…';
    try {
      let name, added = 0;
      if (album) {
        const r = await api(`/albums/${album.id}/assets`, { method: 'PUT', body: { ids } });
        added = Array.isArray(r) ? r.filter((x) => x.success).length : ids.length; name = album.albumName;
      } else {
        await api('/albums', { method: 'POST', body: { albumName: newName, assetIds: ids } });
        added = ids.length; name = newName;
      }
      m.remove();
      toast(added < ids.length ? `Added ${added} to “${name}” (${ids.length - added} already in it)` : `Added ${plural(added, 'item')} to “${name}”`);
      clearSelection();
    } catch (e) { busy(false); msg.textContent = `Couldn’t add them: ${permMsg(e, 'change albums')}`; }
  }
  try {
    const albums = (await api('/albums')).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    list.replaceChildren(...(albums.length ? albums.map((al) => h('button', { class: 'sel-album', onclick: () => run(al) },
      h('span', { class: 'sa-name' }, al.albumName), h('span', { class: 'sa-n' }, plural(al.assetCount ?? 0, 'item')))) : [h('p', { class: 'lead' }, 'No albums yet — name one above.')]));
  } catch (e) { list.replaceChildren(h('p', { class: 'lead' }, `Couldn’t load albums: ${e.message}`)); }
  nameInp.focus();
}

// ---------- download ----------
let dlBusy = false;
async function downloadAll() {
  if (dlBusy) return;
  const sel = items();
  dlBusy = true;
  window.__bulkProgress = (p) => { const s = bar?.querySelector('.selcount'); if (s) s.textContent = `Downloading ${p.done}/${p.total}…`; };
  try {
    const r = await window.bridge.downloadMany(sel.map((a) => ({ id: a.id, name: a.originalFileName || `${a.id}${a.type === 'VIDEO' ? '.mp4' : '.jpg'}` })));
    if (r) {
      toast(r.failed ? `Saved ${r.done}, ${r.failed} failed — ${r.dir}` : `Saved ${plural(r.done, 'original')} to ${r.dir}`);
      if (r.done) window.bridge.reveal(r.dir);
    }
  } catch (e) { toast(`Download failed: ${e.message}`); }
  finally { dlBusy = false; window.__bulkProgress = null; drawBar(); }
}
window.bridge.onBulkProgress((p) => window.__bulkProgress?.(p));

// ---------- delete ----------
function deleteAll() {
  const sel = items(), ids = sel.map((a) => a.id);
  const permanent = h('input', { type: 'checkbox' });
  const msg = h('p', { class: 'lead' }, `${plural(ids.length, 'item')} will be moved to Immich’s trash. You can restore them there until it’s emptied.`);
  permanent.onchange = () => { msg.textContent = permanent.checked ? `${plural(ids.length, 'item')} will be permanently deleted from your Immich server. This can’t be undone.` : `${plural(ids.length, 'item')} will be moved to Immich’s trash. You can restore them there until it’s emptied.`; ok.className = `btn danger`; ok.textContent = label(); };
  const label = () => `${permanent.checked ? 'Permanently delete' : 'Move to trash'} · ${ids.length}`;
  const ok = h('button', { class: 'btn danger' }, label());
  const cancel = h('button', { class: 'btn', onclick: () => m.remove() }, 'Cancel');
  const m = modal(h('h2', {}, `Delete ${plural(ids.length, 'item')}?`), msg, h('label', { class: 'check' }, permanent, h('span', {}, 'Delete permanently (skip the trash)')), h('div', { class: 'modal-actions' }, cancel, ok));
  ok.onclick = async () => {
    ok.disabled = cancel.disabled = true;
    const force = permanent.checked;
    let done = 0;
    try {
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        ok.textContent = `Deleting… ${done}/${ids.length}`;
        await api('/assets', { method: 'DELETE', body: { ids: chunk, force } });
        done += chunk.length;
      }
    } catch (e) {
      msg.textContent = `Couldn’t delete everything (${done} of ${ids.length} done): ${permMsg(e, 'delete assets')}`;
      ok.disabled = cancel.disabled = false; ok.textContent = 'Try again';
    }
    if (done) {
      const gone = new Set(ids.slice(0, done));
      for (const a of sel) if (gone.has(a.id)) a.deleted = true;
      for (const el of document.querySelectorAll('.jitem')) if (el._asset && gone.has(el._asset.id)) el.remove();
      for (const id of gone) picked.delete(id);
      paint();
    }
    if (done === ids.length) { m.remove(); toast(force ? `Deleted ${plural(done, 'item')}` : `Moved ${plural(done, 'item')} to the trash`); }
  };
}

// Esc clears the selection (unless the viewer or a dialog is open); leaving the page clears it too.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && picked.size && !document.getElementById('overlay-root').children.length && !e.target.matches?.('input, textarea')) clearSelection();
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && picked.size && !e.target.matches?.('input, textarea')) { e.preventDefault(); selectAllShown(); }
});
window.addEventListener('hashchange', () => { if (picked.size) clearSelection(); });
