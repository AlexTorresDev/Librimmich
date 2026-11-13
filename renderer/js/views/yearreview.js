// Year in review: the numbers and the best shots of one year, worked out from the library itself.
import { h, icon, plural, assetDate, monthName, fmtDay, dayLabel } from '../util.js';
import { fetchMany, timelineMonths, thumbUrl, personUrl, isVideo, spreadPick } from '../api.js';
import { pageHeader } from '../components.js';
import { assetGrid } from '../grid.js';
import { openViewer } from '../viewer.js';
import { startSlideshow } from '../slideshow.js';
import { clipOf, isCameraPhoto, evenly, newId } from '../fx.js';
import { openInVideoCreator } from './videocreator.js';

const MAX = 6000; // photos looked at for the detailed numbers
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayKey = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

export async function yearView(el, { year } = {}) {
  const months = await timelineMonths();
  const years = [...new Set(months.map((m) => +m.key.slice(0, 4)))].sort((a, b) => b - a);
  if (!years.length) { el.append(pageHeader('Year in Review'), h('p', { class: 'empty' }, 'No photos yet.')); return { title: 'Year in Review' }; }
  const y = years.includes(+year) ? +year : years[0];
  const picker = h('div', { class: 'fx-chips fx-years' }, years.slice(0, 12).map((v) => h('a', { class: `fx-chip${v === y ? ' on' : ''}`, href: `#/year/${v}` }, String(v))));
  el.append(pageHeader('Year in Review', 'Your year in photos, worked out from your library', picker));

  const perMonth = Array(12).fill(0);
  for (const m of months) if (+m.key.slice(0, 4) === y) perMonth[+m.key.slice(5)] += m.count;
  const total = perMonth.reduce((a, b) => a + b, 0);
  const body = h('div', { class: 'yr' }, h('div', { class: 'stream-status' }, `Looking through ${plural(total, 'photo')} from ${y}…`));
  el.append(body);

  const list = (await fetchMany({ takenAfter: `${y}-01-01T00:00:00.000Z`, takenBefore: `${y}-12-31T23:59:59.999Z` }, MAX, { people: true }))
    .filter((a) => !a.isTrashed);
  if (!list.length) { body.replaceChildren(h('p', { class: 'empty' }, `Nothing found for ${y}.`)); return { title: `${y} in Review`, back: '#/year' }; }

  // ---- the numbers ----
  const vids = list.filter(isVideo).length, photos = list.length - vids;
  const days = new Map(), hours = Array(24).fill(0), people = new Map(), cities = new Map(), countries = new Set();
  for (const a of list) {
    const d = assetDate(a), k = dayKey(d);
    if (!days.has(k)) days.set(k, []); days.get(k).push(a);
    hours[d.getUTCHours()]++;
    for (const p of a.people || []) if (p.name) { const e = people.get(p.id) || { p, n: 0 }; e.n++; people.set(p.id, e); }
    const c = a.exifInfo?.city, co = a.exifInfo?.country;
    if (c) { const key = co ? `${c}, ${co}` : c; cities.set(key, (cities.get(key) || 0) + 1); }
    if (co) countries.add(co);
  }
  const busiest = [...days.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  // longest run of days in a row with at least one photo
  const sortedDays = [...days.keys()].sort(); let streak = 1, run = 1, streakEnd = sortedDays[0];
  for (let i = 1; i < sortedDays.length; i++) {
    const gap = (Date.parse(sortedDays[i]) - Date.parse(sortedDays[i - 1])) / 864e5;
    run = gap === 1 ? run + 1 : 1; if (run > streak) { streak = run; streakEnd = sortedDays[i]; }
  }
  const topHour = hours.indexOf(Math.max(...hours));
  const hourWord = topHour < 5 ? 'a night owl' : topHour < 12 ? 'a morning person' : topHour < 17 ? 'an afternoon person' : topHour < 21 ? 'an evening person' : 'a night owl';
  const hh = (n) => `${((n + 11) % 12) + 1}${n < 12 ? 'am' : 'pm'}`;
  const topPeople = [...people.values()].sort((a, b) => b.n - a.n).slice(0, 6);
  const topCities = [...cities.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const bestMonth = perMonth.indexOf(Math.max(...perMonth));
  const sorted = list.slice().sort((a, b) => assetDate(a) - assetDate(b));
  const first = sorted.find(isCameraPhoto) || sorted[0], last = [...sorted].reverse().find(isCameraPhoto) || sorted[sorted.length - 1];

  // best shots: favourites spread through the year, topped up from the rest
  const stills = list.filter(isCameraPhoto);
  const favs = stills.filter((a) => a.isFavorite).sort((a, b) => assetDate(a) - assetDate(b));
  let best = evenly(favs, Math.min(favs.length, 24));
  if (best.length < 12) { const have = new Set(best); best = [...best, ...spreadPick(stills.filter((a) => !have.has(a)), 12 - best.length)]; }
  best.sort((a, b) => assetDate(a) - assetDate(b));

  // ---- the page ----
  const tile = (cls, label, big, sub, extra) => h('div', { class: `yr-tile ${cls}` }, h('span', { class: 'yr-lbl' }, label), big != null ? h('b', {}, big) : null, sub ? h('small', {}, sub) : null, extra || null);
  const maxM = Math.max(1, ...perMonth);
  const monthChart = h('div', { class: 'yr-bars' }, perMonth.map((n, i) => h('div', { class: `yr-bar${i === bestMonth ? ' top' : ''}`, title: `${monthName(new Date(Date.UTC(y, i)))}: ${n.toLocaleString()}` },
    h('i', { style: { height: `${Math.max(2, (n / maxM) * 100)}%` } }), h('span', {}, MON[i][0]))));
  const maxH = Math.max(1, ...hours);
  const hourChart = h('div', { class: 'yr-hours' }, hours.map((n, i) => h('i', { class: i === topHour ? 'top' : '', style: { height: `${Math.max(3, (n / maxH) * 100)}%` }, title: `${hh(i)}: ${n}` })));
  const thumbs = (arr, n) => h('div', { class: 'yr-thumbs' }, arr.slice(0, n).map((a, i) => h('img', { src: thumbUrl(a.id), alt: '', loading: 'lazy', onclick: () => openViewer(arr, i) })));

  const hero = h('section', { class: 'yr-hero' },
    h('div', { class: 'yr-mosaic' }, evenly(best, Math.min(6, best.length)).map((a) => h('img', { src: thumbUrl(a.id, 'preview'), alt: '' }))),
    h('div', { class: 'yr-heroshade' }),
    h('div', { class: 'yr-herotext' },
      h('div', { class: 'kicker' }, 'Your year'), h('h1', {}, String(y)),
      h('p', {}, [`${photos.toLocaleString()} photos`, vids ? `${vids.toLocaleString()} videos` : null, `${days.size} days with photos`, countries.size ? `${plural(countries.size, 'country', 'countries')}` : null].filter(Boolean).join(' · ')),
      h('div', { class: 'hero-btns' },
        h('button', { class: 'btn primary', html: `${icon('play', 16)} Play highlights`, onclick: () => startSlideshow({ title: String(y), subtitle: 'Year in review', assets: best }) }),
        h('button', { class: 'btn glass', html: `${icon('film', 16)} Make a video`, onclick: () => makeVideo() }))));

  body.replaceChildren(...[
    hero,
    total > list.length ? h('p', { class: 'fx-muted' }, `The numbers below come from ${list.length.toLocaleString()} of your ${total.toLocaleString()} photos and videos from ${y}.`) : null,
    h('div', { class: 'yr-grid' },
      tile('wide', 'Month by month', MON[bestMonth] === undefined ? '' : `${monthName(new Date(Date.UTC(y, bestMonth)))}`, `was your busiest month, with ${perMonth[bestMonth].toLocaleString()} photos`, monthChart),
      tile('', 'Busiest day', busiest[1].length.toLocaleString(), dayLabel(assetDate(busiest[1][0])), thumbs(busiest[1], 4)),
      tile('', 'Longest streak', `${streak} ${streak === 1 ? 'day' : 'days'}`, streak > 1 ? `in a row with photos, up to ${fmtDay(new Date(`${streakEnd}T12:00:00Z`))}` : 'Take a photo two days running to start one'),
      tile('', 'You’re', hourWord, `Most photos are taken around ${hh(topHour)}`, hourChart),
      topPeople.length ? tile('wide', 'Most photographed', null, null, h('div', { class: 'yr-people' }, topPeople.map(({ p, n }) => h('a', { href: `#/people/${p.id}` }, h('img', { src: personUrl(p.id), alt: '', loading: 'lazy' }), h('b', {}, p.name), h('span', {}, plural(n, 'photo')))))) : null,
      topCities.length ? tile('', 'Top places', String(cities.size), cities.size === 1 ? 'place' : 'places', h('ol', { class: 'yr-places' }, topCities.map(([c, n]) => h('li', {}, h('span', {}, c), h('em', {}, n.toLocaleString()))))) : null,
      tile('', 'First and last', null, `${fmtDay(assetDate(first))} and ${fmtDay(assetDate(last))}`, h('div', { class: 'yr-firstlast' }, [first, last].map((a, i) => h('img', { src: thumbUrl(a.id), alt: i ? 'Last photo' : 'First photo', onclick: () => openViewer([first, last], i) })))),
      favs.length ? tile('', 'Favourites', favs.length.toLocaleString(), `${Math.round((favs.length / Math.max(1, stills.length)) * 100)}% of your photos made the cut`) : null),
    h('h2', { class: 'yr-h' }, 'Best of the year'),
    assetGrid(best)].filter(Boolean));

  function makeVideo() {
    const shots = best.slice(0, 24);
    const project = {
      name: `${y} in review`, aspect: '16:9', transition: 'fade', transLen: 0.6, filter: 'none', kenburns: true,
      titleOn: true, title: String(y), subtitle: 'My year in photos', bg: 'blur', bgColor: '#000000',
      clips: shots.map((a) => clipOf(a, { dur: 2.4, caption: `${monthName(assetDate(a))}` })),
      audios: [{ id: newId(), kind: 'ambient', name: 'Generated ambient', start: 0, end: null, off: 0, fi: 1, fo: 2, vol: 0.6 }], texts: [],
    };
    openInVideoCreator(project, `Your ${y} video is ready. Swap the music for your own song, or use Beat sync.`);
  }

  return { title: `${y} in Review` };
}
