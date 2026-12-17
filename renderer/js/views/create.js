import { h, icon, toast, plural, assetDate, fmtRange, monthName } from '../util.js';
import { t } from '../i18n.js';
import { api, personUrl, fetchMany, assetDetail } from '../api.js';
import { toApi } from './search.js';
import { makeCustomMemory } from './memories.js';

// ---------- saved slideshows (stored on this PC) ----------
const KEY = 'librimmich.savedSlideshows';
const loadSaved = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
const writeSaved = (l) => { try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* storage unavailable */ } };

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const STOP = new Set(['a', 'an', 'the', 'and', 'with', 'of', 'in', 'at', 'on', 'my', 'me', 'our', 'we', 'us', 'to', 'from', 'for', 'trip', 'photos', 'photo', 'pictures', 'picture', 'pics', 'videos', 'video', 'slideshow', 'movie', 'memories', 'memory', 'all', 'some', 'best', 'during', 'around', 'last', 'this', 'year', 'is', 'was', 'i', 'it', 'when', 'day', 'days', 'time', 'times', 'make', 'create', 'show', 'show me']);
const EXAMPLES = ['Birthday party last year', 'Summer 2023 at the beach', 'Weekend trip with friends', 'Best of 2022'];
const LENGTHS = { short: 20, medium: 50, long: 100 };

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const lastDay = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const localizedMonth = (month) => monthName(new Date(Date.UTC(2020, month, 1)));

/**
 * Turns a sentence into filters. Names of people and places are matched against the library,
 * years / months / seasons become a date range, and whatever is left over becomes a smart-search
 * query ("beach", "birthday cake"). Everything it finds is shown to the user and can be edited.
 */
export function parsePrompt(text, ctx) {
  let rest = ` ${text.toLowerCase().replace(/[’']s\b/g, '')} `;
  const out = { people: [], city: '', country: '', from: '', to: '', query: '', chips: [] };
  const take = (phrase) => {
    const re = new RegExp(`(^|[^a-z0-9])${esc(phrase)}(?=$|[^a-z0-9])`, 'i');
    if (!re.test(rest)) return false;
    rest = rest.replace(re, '$1 ');
    return true;
  };

  const matched = new Set();
  for (const p of ctx.people) {
    const full = p.name.toLowerCase();
    const first = full.split(/\s+/)[0];
    if (take(full) || (first.length >= 3 && (take(first) || take(`${first}s`)))) { matched.add(p.id); out.people.push(p.id); out.chips.push(p.name); }
  }
  // Forgiving pass: a typed word that is the start of a name ("sureji" -> Surejini) or a near-miss typo of one.
  const lev = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  const nameToks = ctx.people.map((p) => ({ p, toks: p.name.toLowerCase().split(/\s+/).filter((t) => t.length >= 3) }));
  for (const w of rest.split(/[^a-z0-9]+/).filter((x) => x.length >= 3 && !STOP.has(x))) {
    let best = [], bs = 0;
    for (const { p, toks } of nameToks) {
      if (matched.has(p.id)) continue;
      for (const n of toks) {
        let sc = 0;
        if (w === n) sc = 3;
        else if (w.length >= 4 && n.startsWith(w)) sc = 2;
        else if (n.length >= 4 && w.startsWith(n)) sc = 2;
        else if (Math.min(w.length, n.length) >= 5 && lev(w, n) <= (Math.max(w.length, n.length) >= 8 ? 2 : 1)) sc = 1;
        if (sc > bs) { bs = sc; best = [p]; } else if (sc === bs && sc > 0 && !best.includes(p)) best.push(p);
      }
    }
    if (bs > 0) {
      for (const p of best) { matched.add(p.id); out.people.push(p.id); out.chips.push(p.name); }
      rest = rest.replace(new RegExp(`(^|[^a-z0-9])${esc(w)}(?=$|[^a-z0-9])`, 'i'), '$1 ');
    }
  }
  for (const c of [...ctx.cities].sort((a, b) => b.length - a.length)) {
    if (c.length >= 3 && take(c.toLowerCase())) { out.city = c; out.chips.push(c); break; }
  }
  for (const c of [...ctx.countries].sort((a, b) => b.length - a.length)) {
    if (c.length >= 3 && take(c.toLowerCase())) { out.country = c; out.chips.push(c); break; }
  }

  // ----- dates -----
  const now = new Date();
  let year = null, month = null, season = null;
  if (take('last year')) year = now.getUTCFullYear() - 1;
  else if (take('this year')) year = now.getUTCFullYear();
  const ym = rest.match(/(^|[^0-9])((?:19|20)\d{2})(?![0-9])/);
  if (ym) { year = +ym[2]; rest = rest.replace(ym[0], `${ym[1]} `); }
  for (let i = 0; i < 12; i++) {
    const long = MONTHS[i], short = long.slice(0, 3);
    if (take(long) || (long !== 'may' && take(short)) || (long === 'may' && year && take('may'))) { month = i; break; }
  }
  const lastSeason = /last\s+(summer|winter|spring|autumn|fall)/.exec(rest);
  for (const s of ['summer', 'winter', 'spring', 'autumn', 'fall']) { if (take(s)) { season = s === 'fall' ? 'autumn' : s; break; } }
  if (season && !year && lastSeason) {
    // most recent finished season of that name
    const y = now.getUTCFullYear(), m = now.getUTCMonth();
    const endMonth = { summer: 7, autumn: 10, winter: 1, spring: 4 }[season];
    year = m > endMonth || (season === 'winter' && m > 1) ? y : y - 1;
  }
  rest = rest.replace(/\blast\b/g, ' ');

  if (year != null) {
    if (month != null) { out.from = iso(year, month, 1); out.to = iso(year, month, lastDay(year, month)); out.chips.push(`${localizedMonth(month)} ${year}`); }
    else if (season) {
      const [sm, em, dy] = { summer: [5, 7, 0], autumn: [8, 10, 0], spring: [2, 4, 0], winter: [11, 1, -1] }[season];
      out.from = iso(year + dy, sm, 1); out.to = iso(year + dy + (season === 'winter' ? 1 : 0), em, lastDay(year + dy + (season === 'winter' ? 1 : 0), em));
      out.chips.push(`${t(cap(season))} ${year}`);
    } else { out.from = iso(year, 0, 1); out.to = iso(year, 11, 31); out.chips.push(String(year)); }
  } else if (month != null) { out.chips.push(`${localizedMonth(month)} (${t('add a year to use it')})`); }

  // ----- whatever is left describes the content -----
  const words = rest.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w));
  out.query = words.join(' ');
  if (out.query) out.chips.push(`“${out.query}”`);
  return out;
}

// Evenly spaced picks keep the whole date range represented.
function evenPick(assets, n) {
  const s = assets.slice().sort((a, b) => assetDate(a) - assetDate(b));
  if (s.length <= n) return s;
  const out = [];
  for (let i = 0; i < n; i++) out.push(s[Math.floor((i * s.length) / n)]);
  return out;
}

const suggest = (type) => api(`/search/suggestions?type=${type}`).then((r) => (Array.isArray(r) ? r.filter(Boolean) : [])).catch(() => []);

export async function createView(el) {
  el.append(h('div', { class: 'cr-hero' },
    h('div', { class: 'cr-spark', html: icon('memories', 28) }),
    h('h1', {}, 'New Slideshow'),
    h('p', {}, 'Describe what you’d like to see — people, places, a time, or what’s in the photos.')));
  const body = h('div', { class: 'cr' }, h('div', { class: 'stream-status' }, 'Loading your people and places…'));
  el.append(body);

  const [peopleRes, cities, countries] = await Promise.all([
    api('/people?size=500&withHidden=false').catch(() => ({ people: [] })),
    suggest('city'), suggest('country'),
  ]);
  const people = (peopleRes.people || []).filter((p) => p.name);
  const ctx = { people, cities, countries };
  const byId = new Map(people.map((p) => [p.id, p]));

  // ----- state -----
  const manual = { people: [], country: '', city: '', from: '', to: '' };
  let length = 'medium', includeVideos = true, remember = true, portrait = false, exclusive = false, musicTracks = [];

  const input = h('textarea', { class: 'cr-input', rows: '2', placeholder: 'e.g. “Anna and Tom in Lisbon, summer 2023”', maxlength: '200' });
  const found = h('div', { class: 'cr-found' });
  const examples = h('div', { class: 'cr-examples' }, EXAMPLES.map((t) => h('button', { type: 'button', class: 'cr-ex', onclick: () => { input.value = t; update(); input.focus(); } }, t)));

  const chips = h('div', { class: 'sf-chips' });
  const drawChips = () => chips.replaceChildren(...manual.people.map((id) => h('span', { class: 'sf-chip' },
    h('img', { src: personUrl(id), alt: '' }), byId.get(id)?.name || 'Person',
    h('button', { type: 'button', title: 'Remove', onclick: () => { manual.people = manual.people.filter((x) => x !== id); drawChips(); update(); } }, '×'))));
  const personSel = h('select', { class: 'sel', onchange: (e) => {
    const id = e.target.value; e.target.value = '';
    if (id && !manual.people.includes(id)) { manual.people.push(id); drawChips(); update(); }
  } }, h('option', { value: '' }, people.length ? 'Add a person…' : 'No named people'), people.map((p) => h('option', { value: p.id }, p.name)));
  const opt = (list, any) => [h('option', { value: '' }, any), ...list.map((v) => h('option', { value: v }, v))];
  const countrySel = h('select', { class: 'sel', onchange: (e) => { manual.country = e.target.value; update(); } }, opt(countries, 'Any country'));
  const citySel = h('select', { class: 'sel', onchange: (e) => { manual.city = e.target.value; update(); } }, opt(cities, 'Any city'));
  const from = h('input', { type: 'date', class: 'sel', onchange: (e) => { manual.from = e.target.value; update(); } });
  const to = h('input', { type: 'date', class: 'sel', onchange: (e) => { manual.to = e.target.value; update(); } });

  const lenSeg = h('div', { class: 'seg' });
  const drawLen = () => lenSeg.replaceChildren(...Object.entries({ short: 'Short', medium: 'Medium', long: 'Long' }).map(([k, l]) =>
    h('button', { type: 'button', class: k === length ? 'on' : '', onclick: () => { length = k; drawLen(); } }, l)));
  drawLen();

  const shapeSeg = h('div', { class: 'seg' });
  function drawShape() { shapeSeg.replaceChildren(...[['l', 'Landscape'], ['p', 'Portrait']].map(([k, l]) => h('button', { type: 'button', class: (k === 'p') === portrait ? 'on' : '', onclick: () => { portrait = k === 'p'; drawShape(); } }, l))); }
  drawShape();
  const musicName = h('span', { class: 'cr-music-name' });
  const musicInp = h('input', { type: 'file', accept: 'audio/*', multiple: true, style: { display: 'none' }, onchange: (e) => {
    musicTracks.forEach((t) => URL.revokeObjectURL(t.url));
    musicTracks = [...e.target.files].map((f) => ({ url: URL.createObjectURL(f), name: f.name.replace(/\.[^.]+$/, '') })); e.target.value = ''; drawMusic();
  } });
  const musicBtn = h('button', { type: 'button', class: 'btn', onclick: () => musicInp.click() });
  const musicClear = h('button', { type: 'button', class: 'btn', onclick: () => { musicTracks.forEach((t) => URL.revokeObjectURL(t.url)); musicTracks = []; drawMusic(); } }, 'Use default');
  function drawMusic() {
    musicBtn.textContent = musicTracks.length ? 'Change audio…' : 'Choose audio file…';
    musicName.textContent = musicTracks.length ? '♪ ' + (musicTracks.length === 1 ? musicTracks[0].name : musicTracks.length + ' tracks') : 'Default soundtrack';
    musicClear.style.display = musicTracks.length ? '' : 'none';
  }
  drawMusic();
  const status = h('div', { class: 'cr-status' });
  const createBtn = h('button', { type: 'button', class: 'btn primary cr-go', html: `${icon('play', 16)} Create Slideshow`, onclick: () => create() });
  const savedBox = h('div', { class: 'sf-saved' });

  // what the sentence + the pickers add up to
  function merged() {
    const p = parsePrompt(input.value, ctx);
    return {
      parsed: p,
      f: {
        query: p.query,
        people: [...new Set([...p.people, ...manual.people])],
        country: manual.country || p.country,
        city: manual.city || p.city,
        from: manual.from || p.from,
        to: manual.to || p.to,
      },
    };
  }
  function update() {
    const { parsed } = merged();
    const bits = [...parsed.chips, ...manual.people.map((id) => byId.get(id)?.name).filter(Boolean), manual.country, manual.city, manual.from && manual.to ? `${manual.from} → ${manual.to}` : ''].filter(Boolean);
    found.replaceChildren(...(bits.length ? [h('span', { class: 'cr-found-h' }, 'Looking for'), ...[...new Set(bits)].map((b) => h('span', { class: 'cr-tag' }, b))] : []));
  }
  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); create(); } });

  async function create(fromSaved) {
    const m = fromSaved || merged();
    const f = m.f;
    const text = (fromSaved?.text ?? input.value).trim();
    const has = f.query || f.people.length || f.city || f.country || f.from || f.to;
    if (!has && !text) { toast('Type what you’d like in the slideshow, or pick a person or place.'); return; }
    createBtn.disabled = true;
    status.textContent = 'Finding your photos…';
    try {
      const q = toApi(f);
      if (!includeVideos) q.type = 'IMAGE';
      let assets;
      let note = '';
      try { assets = await fetchMany(q, 2500, { people: true }); }
      catch (e) {
        if (!q.query) throw e;
        delete q.query; // text search unavailable on this server — fall back to the other filters
        assets = await fetchMany(q, 2500, { people: true });
        note = ' (text matching isn’t available on your server, so I used the other filters)';
      }
      if (!assets.length && f.people.length > 1 && !q.query) {
        // Photos where everyone appears together are the best match; if there are none, fall back to each person's photos.
        const seen = new Map();
        for (const id of f.people) for (const a of await fetchMany({ ...q, personIds: [id] }, 1200, { people: true })) seen.set(a.id, a);
        assets = [...seen.values()];
        if (assets.length) note = ' — there are no photos with all of them together, so I used each person’s photos';
      }
      if (exclusive && f.people.length) {
        // Keep only photos where nobody other than the chosen people appears.
        status.textContent = 'Keeping only photos with just those people…';
        const want = new Set(f.people);
        const keep = [];
        for (let i = 0; i < assets.length; i += 12) {
          const part = await Promise.all(assets.slice(i, i + 12).map(async (a) => {
            let ppl = a.people;
            if (!ppl) { try { ppl = (await assetDetail(a.id)).people || []; } catch { ppl = []; } }
            const ids = ppl.map((x) => x.id);
            return ids.length && ids.every((id) => want.has(id)) ? a : null;
          }));
          keep.push(...part.filter(Boolean));
        }
        assets = keep;
        note = '';
      }
      if (!assets.length) { status.textContent = 'No photos matched. Try fewer details, or a wider date range.'; return; }
      const picked = evenPick(assets, LENGTHS[length]);
      const dates = picked.map(assetDate);
      const place = [f.city, f.country].filter(Boolean).join(', ');
      const peopleNames = f.people.map((id) => byId.get(id)?.name).filter(Boolean);
      const title = text ? cap(text.replace(/\s+/g, ' ').slice(0, 60)) : (peopleNames.join(' & ') || place || 'My Slideshow');
      const id = `c-${Date.now().toString(36)}`;
      makeCustomMemory({
        id, title, back: '#/create', place,
        subtitle: `${fmtRange(dates[0], dates[dates.length - 1])}${place ? ' · ' + place : ''}`,
        assets: picked, portrait, music: musicTracks.length ? musicTracks : null,
      });
      if (remember && !fromSaved) {
        const list = loadSaved();
        list.unshift({ id, name: title, text, f, length, includeVideos, portrait, exclusive });
        writeSaved(list.slice(0, 20));
      }
      if (note) toast(`Created${note}`);
      location.hash = `#/memories/${encodeURIComponent(id)}`;
    } catch (e) {
      status.textContent = `Couldn’t create it: ${e.message}`;
    } finally { createBtn.disabled = false; }
  }

  function drawSaved() {
    const list = loadSaved();
    savedBox.replaceChildren(...(list.length ? [h('span', { class: 'sf-saved-h' }, 'Your slideshows'),
      ...list.map((s) => h('span', { class: 'sf-saved-chip' },
        h('a', { href: '#/create', onclick: (ev) => { ev.preventDefault(); length = s.length || 'medium'; includeVideos = s.includeVideos !== false; portrait = !!s.portrait; exclusive = !!s.exclusive; drawShape(); create({ f: s.f, text: s.text }); } }, s.name),
        h('button', { type: 'button', title: 'Delete', onclick: () => { writeSaved(loadSaved().filter((x) => x.id !== s.id)); drawSaved(); } }, '×')))] : []));
  }

  const field = (label, ...kids) => h('div', { class: 'sf-field' }, h('label', {}, label), h('div', { class: 'sf-row' }, ...kids));
  body.replaceChildren(
    h('div', { class: 'cr-box' }, input, found, examples),
    h('details', { class: 'cr-more' },
      h('summary', {}, 'Choose people, place or dates yourself'),
      h('div', { class: 'sf-grid' },
        field('People', personSel, chips),
        field('Place', countrySel, citySel),
        field('Taken between', from, h('span', { class: 'sf-to' }, 'and'), to))),
    h('div', { class: 'cr-opts' },
      h('div', { class: 'sf-field' }, h('label', {}, 'Video shape'), shapeSeg),
      h('div', { class: 'sf-field' }, h('label', {}, 'Length'), lenSeg),
      h('div', { class: 'sf-field' }, h('label', {}, 'Music'), h('div', { class: 'sf-row' }, musicBtn, musicClear, musicName, musicInp)),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { includeVideos = e.target.checked; } }), h('span', {}, 'Include videos')),
      h('label', { class: 'check', title: 'Only photos containing the selected people and nobody else' }, h('input', { type: 'checkbox', onchange: (e) => { exclusive = e.target.checked; } }), h('span', {}, 'Only the selected people (no one else in the photo)')),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { remember = e.target.checked; } }), h('span', {}, 'Save to Your slideshows'))),
    h('div', { class: 'cr-actions' }, createBtn, status),
    savedBox);
  drawSaved();
  setTimeout(() => input.focus(), 50);
  return { title: 'New Slideshow' };
}
