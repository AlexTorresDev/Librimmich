// Growing up: one photo of a person per month (or season, or year), each lined up on their face, played as a
// video in the Video Creator. Faces come from Immich's face recognition, so nothing is uploaded or analysed here.
import { h, icon, toast, assetDate, monthName } from '../util.js';
import { fetchMany, assetDetail } from '../api.js';
import { pageHeader } from '../components.js';
import { personPicker, chips, clipOf, pool, isCameraPhoto } from '../fx.js';
import { openInVideoCreator } from './videocreator.js';

const SPEED = { fast: 0.35, normal: 0.6, slow: 1.1 };

/** How old someone was on a date, in words: "8 months", "Age 3". */
function ageOn(birth, d) {
  const b = new Date(birth); if (Number.isNaN(b.getTime())) return '';
  let m = (d.getUTCFullYear() - b.getUTCFullYear()) * 12 + (d.getUTCMonth() - b.getUTCMonth());
  if (d.getUTCDate() < b.getUTCDate()) m--;
  if (m < 0) return '';
  if (m < 24) return m === 0 ? 'Newborn' : `${m} month${m === 1 ? '' : 's'}`;
  return `Age ${Math.floor(m / 12)}`;
}

/** The person's face in a photo, as a box from 0 to 1, or null. Immich measures faces on the preview image. */
async function faceIn(a, personId) {
  const d = await assetDetail(a.id);
  const p = (d.people || []).find((x) => x.id === personId);
  const f = (p?.faces || []).map((x) => ({ x: x.boundingBoxX1 / x.imageWidth, y: x.boundingBoxY1 / x.imageHeight, w: (x.boundingBoxX2 - x.boundingBoxX1) / x.imageWidth, h: (x.boundingBoxY2 - x.boundingBoxY1) / x.imageHeight }))
    .filter((b) => b.w > 0 && b.h > 0 && Number.isFinite(b.x + b.y)).sort((u, v) => v.w * v.h - u.w * u.h)[0];
  return f || null;
}

export async function timelapseView(el) {
  const o = { person: null, every: 'month', speed: 'normal', aspect: '9:16', caption: 'age' };
  const status = h('div', { class: 'fx-status' });
  const bar = h('div', { class: 'xp-bar fx-bar' }, h('i'));
  const go = h('button', { class: 'btn primary fx-go', html: `${icon('people', 18)} Make the timelapse`, onclick: () => make() });
  const capRow = h('div');
  const drawCap = () => capRow.replaceChildren(h('div', { class: 'fx-sub' }, 'Caption'),
    chips([['age', o.person?.birthDate ? 'Age' : 'Age (needs a birthday in Immich)'], ['date', 'Date'], ['none', 'None']], () => o.caption, (v) => { o.caption = v; }));
  drawCap();

  el.append(
    pageHeader('Growing up', 'One photo for every month of someone’s life, lined up on their face so you watch them grow.'),
    h('div', { class: 'fx-steps' },
      h('section', { class: 'fx-card fx-wide' }, h('h3', {}, h('i', {}, '1'), 'Who?'),
        personPicker({ onPick: (p) => { o.person = p; if (!p.birthDate && o.caption === 'age') o.caption = 'date'; drawCap(); } })),
      h('section', { class: 'fx-card' }, h('h3', {}, h('i', {}, '2'), 'How often'),
        chips([['month', 'Every month'], ['season', 'Every 3 months'], ['year', 'Every year']], () => o.every, (v) => { o.every = v; }),
        h('div', { class: 'fx-sub' }, 'Speed'), chips([['fast', 'Fast'], ['normal', 'Normal'], ['slow', 'Slow']], () => o.speed, (v) => { o.speed = v; })),
      h('section', { class: 'fx-card' }, h('h3', {}, h('i', {}, '3'), 'Look'),
        h('div', { class: 'fx-sub' }, 'Shape'), chips([['9:16', 'Reel'], ['1:1', 'Square'], ['16:9', 'Wide']], () => o.aspect, (v) => { o.aspect = v; }),
        capRow)),
    h('div', { class: 'fx-gorow' }, go, h('div', { class: 'fx-prog' }, status, bar)));

  const say = (t, f = null) => { status.textContent = t; bar.style.visibility = f == null ? 'hidden' : 'visible'; if (f != null) bar.firstChild.style.width = `${Math.round(f * 100)}%`; };
  say('');

  async function make() {
    if (!o.person) { toast('Pick a person first.'); return; }
    go.disabled = true;
    const p = o.person;
    try {
      say(`Finding photos of ${p.name}…`, 0.02);
      const photos = (await fetchMany({ personIds: [p.id], type: 'IMAGE' }, 6000)).filter(isCameraPhoto);
      if (!photos.length) throw new Error(`No photos of ${p.name} found.`);
      // one group per month / season / year, oldest first
      const keyOf = (d) => (o.every === 'year' ? `${d.getUTCFullYear()}` : o.every === 'season' ? `${d.getUTCFullYear()}-${Math.floor(d.getUTCMonth() / 3)}` : `${d.getUTCFullYear()}-${String(d.getUTCMonth()).padStart(2, '0')}`);
      const groups = new Map();
      for (const a of photos) { const k = keyOf(assetDate(a)); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
      const keys = [...groups.keys()].sort().slice(-240);
      say(`Lining up ${p.name}’s face in ${keys.length} photos…`, 0.05);
      // in each group try a few photos (favourites first) and keep the one where the face is biggest
      const picks = await pool(keys, async (k) => {
        const cands = groups.get(k).sort((a, b) => (b.isFavorite - a.isFavorite) || (assetDate(a) - assetDate(b)));
        let best = null;
        for (const a of cands.slice(0, 3)) {
          const f = await faceIn(a, p.id).catch(() => null);
          if (f && f.h > 0.04 && (!best || f.w * f.h > best.f.w * best.f.h)) best = { a, f };
          if (best && best.f.h > 0.12) break; // big enough: no need to look further
        }
        return best;
      }, { onEach: (n, t) => say(`Lining up ${p.name}’s face… ${n} of ${t}`, 0.05 + 0.9 * (n / t)) });
      const shots = picks.filter(Boolean);
      if (shots.length < 2) throw new Error(`Couldn’t find ${p.name}’s face clearly in enough photos. Immich may still be recognising faces.`);
      const per = SPEED[o.speed];
      const capOf = (d) => (o.caption === 'none' ? '' : o.caption === 'age' && p.birthDate ? ageOn(p.birthDate, d) || `${monthName(d)} ${d.getUTCFullYear()}` : `${monthName(d)} ${d.getUTCFullYear()}`);
      const clips = shots.map(({ a, f }) => clipOf(a, { dur: per, caption: capOf(assetDate(a)), focus: f }));
      const y0 = assetDate(shots[0].a).getUTCFullYear(), y1 = assetDate(shots[shots.length - 1].a).getUTCFullYear();
      const project = {
        name: `${p.name} growing up`, aspect: o.aspect, transition: per < 0.5 ? 'cut' : 'fade', transLen: 0.25, filter: 'none', kenburns: false,
        titleOn: true, title: p.name, subtitle: y0 === y1 ? String(y0) : `${y0} – ${y1}`, bg: 'blur', bgColor: '#000000', clips, audios: [], texts: [],
      };
      say('');
      openInVideoCreator(project, `${shots.length} photos of ${p.name}, lined up. Add a song with Music, then export.`);
    } catch (e) {
      say(e.message || String(e)); toast(e.message || String(e));
    } finally { go.disabled = false; }
  }

  return { title: 'Growing up', back: '#/studio' };
}
