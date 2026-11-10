import { h, icon, plural, toast, debounce } from './util.js';
import { api, searchAssets, fetchMany, thumbUrl, isVideo } from './api.js';

/**
 * A modal library browser for choosing photos/videos to work with. Resolves with an array of assets
 * (or null if cancelled). `type` can restrict it to 'IMAGE' or 'VIDEO'.
 */
export function pickAssets({ title = 'Choose from your library', multiple = false, type = null } = {}) {
  return new Promise((resolve) => {
    const selected = new Map();
    let source = 'recent', query = '', page = 1, done = false, loading = false, token = 0;
    const base = () => (type ? { type } : {});

    const grid = h('div', { class: 'pk-grid' });
    const status = h('div', { class: 'pk-status' });
    const count = h('span', { class: 'pk-count' });
    const okBtn = h('button', { class: 'btn primary', disabled: true, onclick: () => finish(true) }, multiple ? 'Add selected' : 'Choose');
    const sourceSel = h('select', { class: 'sel', onchange: () => { source = sourceSel.value; search.value = ''; query = ''; reset(); } },
      h('option', { value: 'recent' }, 'Recent'), h('option', { value: 'favorites' }, 'Favorites'));
    const search = h('input', { type: 'search', class: 'pk-search', placeholder: 'Search your library — “beach”, “birthday”…' });
    search.addEventListener('input', debounce(() => { query = search.value.trim(); reset(); }, 450));

    api('/albums').then((list) => {
      for (const a of list.slice(0, 80)) sourceSel.append(h('option', { value: `album:${a.id}` }, `Album · ${a.albumName}`));
    }).catch(() => { /* albums are optional */ });

    const card = h('div', { class: 'pk-card' },
      h('div', { class: 'pk-head' },
        h('h2', {}, title),
        h('div', { class: 'pk-tools' }, sourceSel, search),
        h('button', { class: 'icon-btn', title: 'Close (Esc)', html: icon('close'), onclick: () => finish(false) })),
      grid, status,
      h('div', { class: 'pk-foot' }, count, h('div', { class: 'pk-btns' }, h('button', { class: 'btn', onclick: () => finish(false) }, 'Cancel'), okBtn)));
    const overlay = h('div', { class: 'modal pk-modal' }, card);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) finish(false); });
    document.getElementById('overlay-root').append(overlay);

    function onKey(e) { if (e.key === 'Escape') finish(false); }
    document.addEventListener('keydown', onKey);

    function finish(ok) {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      resolve(ok && selected.size ? [...selected.values()] : null);
    }

    function paintCount() {
      count.textContent = selected.size ? `${plural(selected.size, 'item')} selected` : (multiple ? 'Click items to select them' : 'Click an item');
      okBtn.disabled = !selected.size;
    }

    function addTiles(items) {
      for (const a of items) {
        const t = h('div', { class: 'pk-tile' },
          h('img', { src: thumbUrl(a.id), alt: '', loading: 'lazy', draggable: 'false' }),
          isVideo(a) ? h('span', { class: 'pk-vid', html: icon('video', 12) }) : null,
          h('span', { class: 'pk-check', html: icon('heart', 12) }));
        t.addEventListener('click', () => {
          if (selected.has(a.id)) { selected.delete(a.id); t.classList.remove('on'); }
          else {
            if (!multiple) { selected.clear(); grid.querySelectorAll('.pk-tile.on').forEach((x) => x.classList.remove('on')); }
            selected.set(a.id, a); t.classList.add('on');
          }
          paintCount();
        });
        t.addEventListener('dblclick', () => { if (!multiple) { selected.clear(); selected.set(a.id, a); finish(true); } });
        grid.append(t);
      }
    }

    async function more() {
      if (loading || done) return;
      loading = true;
      const mine = token;
      status.textContent = grid.children.length ? 'Loading more…' : 'Loading…';
      try {
        let items = [];
        if (query) { const r = await searchAssets({ query, ...base() }, page, 100); items = r.items; done = !r.nextPage; }
        else if (source === 'recent') { const r = await searchAssets({ ...base() }, page, 100); items = r.items; done = !r.nextPage; }
        else if (source === 'favorites') { const r = await searchAssets({ isFavorite: true, ...base() }, page, 100); items = r.items; done = !r.nextPage; }
        else if (source.startsWith('album:')) { items = (await fetchMany({ albumIds: [source.slice(6)], ...base() }, 1500)).slice().reverse(); done = true; }
        if (mine !== token) return;
        page++;
        addTiles(items);
        status.textContent = grid.children.length ? '' : 'Nothing found.';
      } catch (e) { status.textContent = `Couldn’t load: ${e.message}`; done = true; }
      finally { loading = false; }
      if (mine === token && !done && grid.scrollHeight <= grid.clientHeight + 40) more(); // fill the view
    }

    function reset() { token++; page = 1; done = false; loading = false; grid.replaceChildren(); grid.scrollTop = 0; more(); }
    grid.addEventListener('scroll', () => { if (grid.scrollTop + grid.clientHeight > grid.scrollHeight - 500) more(); });
    paintCount();
    more();
  });
}
