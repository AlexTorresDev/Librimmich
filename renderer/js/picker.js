import { h, icon, plural, toast, debounce, parseDuration, fmtDuration } from './util.js';
import { api, searchAssets, fetchMany, thumbUrl, isVideo, personUrl } from './api.js';

/**
 * A modal library browser for choosing photos/videos to work with. Resolves with an array of assets
 * (or null if cancelled). `type` can restrict it to 'IMAGE' or 'VIDEO'.
 */
export function pickAssets({ title = 'Choose from your library', multiple = false, type = null } = {}) {
  return new Promise((resolve) => {
    const selected = new Map();
    let source = 'recent', query = '', person = null, page = 1, done = false, loading = false, token = 0;
    const base = () => ({ ...(type ? { type } : {}), ...(person ? { personIds: [person.id] } : {}) });
    const opts = () => (person ? { people: true } : {});

    const grid = h('div', { class: 'pk-grid' });
    const status = h('div', { class: 'pk-status' });
    const count = h('span', { class: 'pk-count' });
    const okBtn = h('button', { class: 'btn primary', disabled: true, onclick: () => finish(true) }, multiple ? 'Add selected' : 'Choose');
    const sourceSel = h('select', { class: 'sel', onchange: () => { source = sourceSel.value; search.value = ''; query = ''; reset(); } },
      h('option', { value: 'recent' }, 'Recent'), h('option', { value: 'favorites' }, 'Favorites'));
    const search = h('input', { type: 'search', class: 'pk-search', placeholder: 'Search your library — “beach”, “birthday”…' });
    search.addEventListener('input', debounce(() => { query = search.value.trim(); reset(); }, 450));

    // type a name -> dropdown of matching people; pick one to show only their photos and videos
    let everyone = null;
    const loadPeople = async () => { if (everyone) return everyone; everyone = []; for (let pg = 1; pg < 20; pg++) { const r = await api(`/people?size=500&page=${pg}&withHidden=false`); everyone.push(...r.people.filter((x) => x.name)); if (!r.hasNextPage) break; } return everyone; };
    const personInp = h('input', { type: 'text', class: 'pk-search pk-person', placeholder: 'Person…', autocomplete: 'off' });
    const drop = h('div', { class: 'pk-drop' });
    const chip = h('span', { class: 'pk-pchip' });
    const pickPerson = (x) => { person = x; personInp.value = ''; drop.style.display = 'none'; chip.replaceChildren(...(x ? [h('img', { src: personUrl(x.id), alt: '' }), h('span', {}, x.name), h('button', { class: 'pk-px', title: 'Remove', onclick: () => pickPerson(null) }, '×')] : [])); chip.style.display = x ? 'flex' : 'none'; personInp.style.display = x ? 'none' : ''; reset(); };
    chip.style.display = 'none';
    const showDrop = async () => {
      const q = personInp.value.trim().toLowerCase(); const list = (await loadPeople()).filter((x) => !q || x.name.toLowerCase().includes(q)).slice(0, 8);
      drop.replaceChildren(...(list.length ? list.map((x) => h('button', { class: 'pk-opt', onmousedown: (e) => { e.preventDefault(); pickPerson(x); } }, h('img', { src: personUrl(x.id), alt: '' }), h('span', {}, x.name))) : [h('div', { class: 'pk-none' }, 'No matching people')]));
      drop.style.display = 'block';
    };
    personInp.addEventListener('input', showDrop); personInp.addEventListener('focus', showDrop); personInp.addEventListener('blur', () => { drop.style.display = 'none'; });
    api('/albums').then((list) => {
      for (const a of list.slice(0, 80)) sourceSel.append(h('option', { value: `album:${a.id}` }, `Album · ${a.albumName}`));
    }).catch(() => { /* albums are optional */ });

    const card = h('div', { class: 'pk-card' },
      h('div', { class: 'pk-head' },
        h('h2', {}, title),
        h('div', { class: 'pk-tools' }, sourceSel, h('div', { class: 'pk-pwrap' }, personInp, chip, drop), search),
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
          isVideo(a) ? h('span', { class: 'pk-vid' }, h('span', { html: icon('video', 12) }), parseDuration(a.duration) ? fmtDuration(parseDuration(a.duration)) : 'Video') : null,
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
        if (query) { const r = await searchAssets({ query, ...base() }, page, 100, opts()); items = r.items; done = !r.nextPage; }
        else if (source === 'recent') { const r = await searchAssets({ ...base() }, page, 100, opts()); items = r.items; done = !r.nextPage; }
        else if (source === 'favorites') { const r = await searchAssets({ isFavorite: true, ...base() }, page, 100, opts()); items = r.items; done = !r.nextPage; }
        else if (source.startsWith('album:')) { items = (await fetchMany({ albumIds: [source.slice(6)], ...base() }, 1500, opts())).slice().reverse(); done = true; }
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
