import { h, icon, plural, toast } from '../util.js';
import { api, personUrl, fetchMany } from '../api.js';
import { staticTimeline } from '../grid.js';
import { pageHeader } from '../components.js';

// ---------- saved searches (stored on this PC) ----------
const KEY = 'librimmich.savedSearches';
export const loadSaved = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
function writeSaved(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage unavailable */ }
  window.dispatchEvent(new Event('savedsearches'));
}

export const searchHref = (f) => `#/search/${encodeURIComponent(JSON.stringify(f))}`;
export function parseSearchArg(arg) {
  if (!arg) return {};
  const s = decodeURIComponent(arg);
  try { const o = JSON.parse(s); if (o && typeof o === 'object') return o; } catch { /* plain text query */ }
  return { query: s };
}
// `sort` only changes how results are ordered, so it doesn't count as a filter.
export const isEmpty = (f) => !Object.entries(f).some(([k, v]) => k !== 'sort' && (Array.isArray(v) ? v.length : v !== undefined && v !== '' && v !== false));

// UI filter -> Immich search body
export function toApi(f) {
  const o = {};
  if (f.query) o.query = f.query;
  if (f.people?.length) o.personIds = f.people;
  if (f.city) o.city = f.city;
  if (f.country) o.country = f.country;
  if (f.make) o.make = f.make;
  if (f.model) o.model = f.model;
  if (f.type) o.type = f.type;
  if (f.from) o.takenAfter = `${f.from}T00:00:00.000Z`;
  if (f.to) o.takenBefore = `${f.to}T23:59:59.999Z`;
  if (f.fav) o.isFavorite = true;
  return o;
}

const suggest = (type, extra = '') => api(`/search/suggestions?type=${type}${extra}`).then((r) => (Array.isArray(r) ? r.filter(Boolean) : [])).catch(() => []);

export async function searchView(el, { f = {} }) {
  const state = { ...f, people: [...(f.people || [])] };
  const head = pageHeader('Search', 'Combine what’s in the photo with who, where, when and how it was taken');
  const form = h('form', { class: 'sf', onsubmit: (e) => { e.preventDefault(); run(); } });
  const results = h('div', { class: 'sf-results' });
  const savedBox = h('div', { class: 'sf-saved' });
  el.append(head, form, savedBox, results);

  // ----- load option lists in parallel -----
  const [peopleRes, cities, countries, makes] = await Promise.all([
    api('/people?size=500&withHidden=false').catch(() => ({ people: [] })),
    suggest('city'), suggest('country'), suggest('camera-make'),
  ]);
  const people = (peopleRes.people || []).filter((p) => p.name);
  const byId = new Map(people.map((p) => [p.id, p]));

  // ----- controls -----
  const q = h('input', { type: 'search', class: 'sf-q', placeholder: 'Describe what’s in the photo — “dog on a beach”, “birthday cake”…', value: state.query || '' });
  q.addEventListener('input', () => { state.query = q.value.trim(); });

  const chips = h('div', { class: 'sf-chips' });
  const drawChips = () => chips.replaceChildren(...state.people.map((id) => h('span', { class: 'sf-chip' },
    h('img', { src: personUrl(id), alt: '' }), byId.get(id)?.name || 'Person',
    h('button', { type: 'button', title: 'Remove', onclick: () => { state.people = state.people.filter((x) => x !== id); drawChips(); } }, '×'))));
  const personSel = h('select', { class: 'sel', onchange: (e) => {
    const id = e.target.value; e.target.value = '';
    if (id && !state.people.includes(id)) { state.people.push(id); drawChips(); }
  } }, h('option', { value: '' }, people.length ? 'Add a person…' : 'No named people'), people.map((p) => h('option', { value: p.id }, p.name)));
  drawChips();

  const opt = (list, cur, any) => [h('option', { value: '' }, any), ...list.map((v) => h('option', { value: v, selected: v === cur }, v))];
  const countrySel = h('select', { class: 'sel', onchange: (e) => { state.country = e.target.value; refreshCities(); } }, opt(countries, state.country, 'Any country'));
  const citySel = h('select', { class: 'sel', onchange: (e) => { state.city = e.target.value; } }, opt(cities, state.city, 'Any city'));
  async function refreshCities() {
    const list = state.country ? await suggest('city', `&country=${encodeURIComponent(state.country)}`) : cities;
    if (state.city && !list.includes(state.city)) state.city = '';
    citySel.replaceChildren(...opt(list, state.city, 'Any city'));
  }
  const makeSel = h('select', { class: 'sel', onchange: (e) => { state.make = e.target.value; state.model = ''; refreshModels(); } }, opt(makes, state.make, 'Any make'));
  const modelSel = h('select', { class: 'sel', onchange: (e) => { state.model = e.target.value; } }, opt([], '', 'Any model'));
  async function refreshModels() {
    const list = await suggest('camera-model', state.make ? `&make=${encodeURIComponent(state.make)}` : '');
    if (state.model && !list.includes(state.model)) list.unshift(state.model);
    modelSel.replaceChildren(...opt(list, state.model, 'Any model'));
  }
  refreshModels();
  if (state.country) refreshCities();

  const from = h('input', { type: 'date', class: 'sel', value: state.from || '', onchange: (e) => { state.from = e.target.value; } });
  const to = h('input', { type: 'date', class: 'sel', value: state.to || '', onchange: (e) => { state.to = e.target.value; } });
  const typeSeg = h('div', { class: 'seg' });
  const drawType = () => typeSeg.replaceChildren(...[['', 'All'], ['IMAGE', 'Photos'], ['VIDEO', 'Videos']].map(([v, l]) =>
    h('button', { type: 'button', class: (state.type || '') === v ? 'on' : '', onclick: () => { state.type = v; drawType(); } }, l)));
  drawType();
  const fav = h('input', { type: 'checkbox', checked: !!state.fav, onchange: (e) => { state.fav = e.target.checked; } });

  const sortSel = h('select', { class: 'sel' },
    [['desc', 'Newest first'], ['asc', 'Oldest first'], ['relevance', 'Best match (text search)']].map(([v, l]) =>
      h('option', { value: v, selected: (state.sort || (f.query ? 'relevance' : 'desc')) === v }, l)));
  const field = (label, ...kids) => h('div', { class: 'sf-field' }, h('label', {}, label), h('div', { class: 'sf-row' }, ...kids));
  const saveRow = h('div', { class: 'sf-saverow' });

  form.append(
    h('div', { class: 'sf-searchbar' }, h('span', { html: icon('search', 18) }), q,
      h('button', { type: 'submit', class: 'btn primary' }, 'Search')),
    h('div', { class: 'sf-grid' },
      field('People', personSel, chips),
      field('Place', countrySel, citySel),
      field('Camera', makeSel, modelSel),
      field('Taken between', from, h('span', { class: 'sf-to' }, 'and'), to),
      field('Show', typeSeg, h('label', { class: 'check inline' }, fav, h('span', {}, 'Favorites only')))),
    h('div', { class: 'sf-actions' },
      h('button', { type: 'button', class: 'btn', onclick: () => { location.hash = searchHref({}); window.dispatchEvent(new HashChangeEvent('hashchange')); } }, 'Reset'),
      h('button', { type: 'button', class: 'btn', html: `${icon('heart', 15)} Save this search`, onclick: () => openSave() }),
      h('label', { class: 'sf-sort' }, h('span', {}, 'Sort by'), sortSel)),
    saveRow);

  function read() {
    const o = { ...state };
    for (const k of Object.keys(o)) if (o[k] === '' || o[k] === false || (Array.isArray(o[k]) && !o[k].length)) delete o[k];
    return o;
  }
  function run() {
    state.query = q.value.trim();
    const next = searchHref(read());
    if (location.hash === next) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = next;
  }

  // ----- saving -----
  function autoName(f) {
    const bits = [];
    if (f.query) bits.push(`“${f.query}”`);
    if (f.people?.length) bits.push(f.people.map((id) => byId.get(id)?.name).filter(Boolean).join(' & '));
    if (f.city || f.country) bits.push([f.city, f.country].filter(Boolean).join(', '));
    if (f.make || f.model) bits.push([f.make, f.model].filter(Boolean).join(' '));
    if (f.type) bits.push(f.type === 'VIDEO' ? 'Videos' : 'Photos');
    if (f.from || f.to) bits.push(`${f.from || '…'} → ${f.to || '…'}`);
    if (f.fav) bits.push('Favorites');
    return bits.filter(Boolean).join(' · ') || 'My search';
  }
  function openSave() {
    state.query = q.value.trim();
    const f = read();
    if (isEmpty(f)) { toast('Set at least one filter before saving.'); return; }
    const name = h('input', { class: 'sel', value: autoName(f), maxlength: '60' });
    saveRow.replaceChildren(name,
      h('button', { type: 'button', class: 'btn primary', onclick: () => {
        const list = loadSaved();
        list.push({ id: Date.now().toString(36), name: name.value.trim() || autoName(f), filter: f });
        writeSaved(list);
        saveRow.replaceChildren();
        toast('Search saved');
        drawSaved();
      } }, 'Save'),
      h('button', { type: 'button', class: 'btn', onclick: () => saveRow.replaceChildren() }, 'Cancel'));
    name.focus(); name.select();
  }
  function drawSaved() {
    const list = loadSaved();
    savedBox.replaceChildren(...(list.length ? [h('span', { class: 'sf-saved-h' }, 'Saved searches'),
      ...list.map((s) => h('span', { class: 'sf-saved-chip' },
        h('a', { href: searchHref(s.filter) }, s.name),
        h('button', { type: 'button', title: 'Delete', onclick: () => { writeSaved(loadSaved().filter((x) => x.id !== s.id)); drawSaved(); } }, '×')))] : []));
  }
  drawSaved();

  // ----- results -----
  // The whole result set is loaded (up to CAP) so it can be sorted here and browsed with the timeline.
  const CAP = 5000;
  let view = null, found = null, gone = false;
  const summary = h('div', { class: 'sf-summary' });
  const body = h('div', { class: 'sf-body' });
  const effectiveSort = () => (state.sort === 'relevance' && !f.query ? 'desc' : state.sort || (f.query ? 'relevance' : 'desc'));
  function renderResults() {
    view?.destroy(); view = null;
    body.replaceChildren();
    if (!found) return;
    if (!found.length) { body.append(h('p', { class: 'empty' }, 'No photos match these filters.')); return; }
    const order = effectiveSort();
    view = order === 'relevance' ? staticTimeline(found, { grouped: false }) : staticTimeline(found, { order });
    body.append(view.el);
  }
  if (!isEmpty(f)) {
    results.append(summary, body);
    summary.textContent = 'Searching…';
    fetchMany(toApi(f), CAP).then((items) => {
      if (gone) return;
      found = items;
      summary.textContent = `${plural(items.length, 'result')}${items.length >= CAP ? ` (showing the first ${CAP.toLocaleString()})` : ''}`;
      renderResults();
    }).catch((e) => { if (!gone) summary.textContent = `Search failed: ${e.message}`; });
  } else {
    results.append(h('p', { class: 'empty' }, 'Choose one or more filters above, then press Search.'));
  }
  sortSel.onchange = () => {
    state.sort = sortSel.value;
    try { history.replaceState(null, '', searchHref(read())); } catch { /* ignore */ }
    renderResults();
  };
  return { title: 'Search', destroy: () => { gone = true; view?.destroy(); } };
}
