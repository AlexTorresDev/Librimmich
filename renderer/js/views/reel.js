// One-click reel: pick who or what it's about and a song. The app picks the photos, finds the liveliest part of
// the song, cuts the photos to its bass hits and opens the result in the Video Creator, ready to play or export.
import { h, icon, toast, fmtDuration } from '../util.js';
import { api, fetchMany } from '../api.js';
import { pageHeader } from '../components.js';
import { personPicker, albumPicker, chips, chooseShots, clipOf, titleText, usable, newId } from '../fx.js';
import { findBeats, syncPoints, openInVideoCreator } from './videocreator.js';

const PACE = { fast: 0.35, normal: 0.6, calm: 1.2 };   // shortest time a photo shows when cut to the music
const STILL = { fast: 1.2, normal: 2, calm: 3.2 };       // seconds per photo without a song

export async function reelView(el) {
  const o = { about: 'person', person: null, album: null, from: '', to: '', len: 30, aspect: '9:16', pace: 'normal', song: null };
  const today = new Date().toISOString().slice(0, 10);

  // ---- 1. what it's about ----
  const aboutBody = h('div', { class: 'fx-about' });
  const dateIn = (key) => { const i = h('input', { type: 'date', class: 'sel', max: today, value: o[key] }); i.addEventListener('change', () => { o[key] = i.value; }); return i; };
  const quickDates = () => {
    const y = new Date().getFullYear(), d = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
    return chips([['30', 'Last 30 days'], ['90', 'Last 3 months'], [String(y), `This year`], [String(y - 1), String(y - 1)]], () => o.quick, (v) => {
      o.quick = v;
      if (v.length === 4) { o.from = `${v}-01-01`; o.to = `${v}-12-31`; } else { o.from = d(Number(v)); o.to = today; }
      drawAbout();
    });
  };
  function drawAbout() {
    if (o.about === 'person') aboutBody.replaceChildren(personPicker({ selected: o.person?.id, onPick: (p) => { o.person = p; } }));
    else if (o.about === 'album') aboutBody.replaceChildren(albumPicker({ onPick: (a) => { o.album = a; } }));
    else if (o.about === 'dates') aboutBody.replaceChildren(quickDates(), h('div', { class: 'fx-dates' }, h('span', {}, 'From'), dateIn('from'), h('span', {}, 'to'), dateIn('to')));
    else aboutBody.replaceChildren(h('p', { class: 'fx-muted' }, 'The photos you’ve marked as favourites, from any time.'));
  }
  drawAbout();

  // ---- 2. the song ----
  const songName = h('span', { class: 'fx-songname' }, 'No song: soft generated music, no beat cutting');
  const songIn = h('input', { type: 'file', accept: 'audio/*', style: { display: 'none' }, onchange: (e) => { const f = e.target.files[0]; if (!f) return; o.song = f; songName.textContent = f.name.replace(/\.[^.]+$/, ''); songName.classList.add('on'); clearSong.style.display = ''; } });
  const clearSong = h('button', { class: 'fx-link', type: 'button', style: { display: 'none' }, onclick: () => { o.song = null; songIn.value = ''; songName.textContent = 'No song: soft generated music, no beat cutting'; songName.classList.remove('on'); clearSong.style.display = 'none'; } }, 'Remove');

  const status = h('div', { class: 'fx-status' });
  const go = h('button', { class: 'btn primary fx-go', html: `${icon('film', 18)} Make my reel`, onclick: () => make() });

  el.append(
    pageHeader('One-click reel', 'Pick who or what it’s about and a song. The photos are chosen and cut to the music for you.'),
    h('div', { class: 'fx-steps' },
      h('section', { class: 'fx-card fx-wide' }, h('h3', {}, h('i', {}, '1'), 'What’s it about?'),
        chips([['person', 'A person'], ['album', 'An album'], ['dates', 'A time'], ['favs', 'Favourites']], () => o.about, (v) => { o.about = v; drawAbout(); }),
        aboutBody),
      h('section', { class: 'fx-card' }, h('h3', {}, h('i', {}, '2'), 'Music'),
        h('div', { class: 'fx-song' }, h('label', { class: 'btn' }, songIn, h('span', { html: icon('music', 16) }), 'Choose a song…'), clearSong),
        songName,
        h('p', { class: 'fx-muted' }, 'With a song, photos change on its bass hits and the liveliest part of the song is used.')),
      h('section', { class: 'fx-card' }, h('h3', {}, h('i', {}, '3'), 'Style'),
        h('div', { class: 'fx-sub' }, 'Length'), chips([[15, '15 s'], [30, '30 s'], [60, '1 min']], () => o.len, (v) => { o.len = v; }),
        h('div', { class: 'fx-sub' }, 'Shape'), chips([['9:16', 'Reel'], ['1:1', 'Square'], ['16:9', 'Wide']], () => o.aspect, (v) => { o.aspect = v; }),
        h('div', { class: 'fx-sub' }, 'Pace'), chips([['fast', 'Fast'], ['normal', 'Normal'], ['calm', 'Calm']], () => o.pace, (v) => { o.pace = v; }))),
    h('div', { class: 'fx-gorow' }, go, status));

  const say = (t) => { status.textContent = t; };

  async function loadPool() {
    if (o.about === 'person') { if (!o.person) throw new Error('Pick a person first.'); return { list: await fetchMany({ personIds: [o.person.id] }, 2500), title: o.person.name }; }
    if (o.about === 'album') { if (!o.album) throw new Error('Pick an album first.'); return { list: (await api(`/albums/${o.album.id}`)).assets || [], title: o.album.albumName }; }
    if (o.about === 'dates') {
      if (!o.from || !o.to) throw new Error('Choose the dates first.');
      const [a, b] = o.from <= o.to ? [o.from, o.to] : [o.to, o.from];
      const fmt = (s) => new Date(`${s}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
      return { list: await fetchMany({ takenAfter: `${a}T00:00:00.000Z`, takenBefore: `${b}T23:59:59.999Z` }, 2500), title: o.quick?.length === 4 ? o.quick : `${fmt(a)} – ${fmt(b)}` };
    }
    return { list: await fetchMany({ isFavorite: true }, 2500), title: 'Favourites' };
  }

  // The part of the song with the most going on (often the chorus): the window of the chosen length whose hits are strongest.
  function bestWindow(hits, dur, len) {
    if (dur <= len + 0.5) return 0;
    let best = 0, bestScore = -1, j = 0, sum = 0;
    const starts = [0, ...hits.map(([t]) => Math.max(0, t - 0.05))].filter((s) => s <= dur - len);
    const sorted = hits.slice().sort((a, b) => a[0] - b[0]);
    let i = 0;
    for (const s of starts.sort((a, b) => a - b)) {
      while (j < sorted.length && sorted[j][0] < s + len) { sum += sorted[j][1]; j++; }
      while (i < j && sorted[i][0] < s) { sum -= sorted[i][1]; i++; }
      if (sum > bestScore + 1e-6) { bestScore = sum; best = s; }
    }
    return best;
  }

  async function make() {
    go.disabled = true;
    try {
      say('Finding the photos…');
      const { list, title } = await loadPool();
      const pool = list.filter(usable);
      if (pool.length < 3) throw new Error('There aren’t enough photos for that yet. Pick something with at least a few photos.');
      const id = newId();
      let clips, audio, beatSync = null;
      if (o.song) {
        say('Listening to the song…');
        const url = URL.createObjectURL(o.song);
        const buf = await (await fetch(url)).arrayBuffer();
        const decoded = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf);
        const w = findBeats(decoded), dur = decoded.duration;
        const len = Math.min(o.len, dur);
        // follow the bass if the song has a clear one, otherwise every strong hit, otherwise the steady beat
        const minGap = PACE[o.pace];
        let bs = { mode: 'bass', level: 'some', minGap, every: 2 };
        const count = (b) => { const off = bestWindow(b.mode === 'beat' ? (w.beats || []).map((t) => [t, 1]) : (b.mode === 'bass' ? w.bass : w.hits), dur, len); let n = 0, last = -1e9; for (const t of syncPoints(w, b)) if (t >= off && t < off + len && t - last >= (b.mode === 'beat' ? 0 : minGap)) { n++; last = t; } return { n: b.mode === 'beat' ? Math.floor(n / b.every) : n, off }; };
        let pick = count(bs);
        if (pick.n < len / (minGap * 6)) { const alt = { ...bs, mode: 'hits' }; const c = count(alt); if (c.n > pick.n) { bs = alt; pick = c; } }
        if (pick.n < len / (minGap * 6) && w.beats?.length) { bs = { ...bs, mode: 'beat', every: o.pace === 'fast' ? 1 : o.pace === 'normal' ? 2 : 4 }; pick = count(bs); }
        if (pick.n < 3) throw new Error('Couldn’t find a beat in that song. Try another song, or make it without one.');
        const shots = chooseShots(pool, Math.min(pick.n, pool.length));
        clips = shots.map((a) => clipOf(a, { dur: minGap * 2 }));
        audio = { id, kind: 'file', name: o.song.name.replace(/\.[^.]+$/, ''), url, srcDur: dur, start: 0, end: null, off: pick.off, fi: 0.3, fo: 1.5, vol: 0.9 };
        beatSync = { ...bs, cuts: 'cut', trimVideos: true, pulse: true, auto: true, id };
        say(`Cutting ${shots.length} shots to the music from ${fmtDuration(pick.off)}…`);
      } else {
        const per = STILL[o.pace], shots = chooseShots(pool, Math.max(3, Math.min(pool.length, Math.round(o.len / per))));
        clips = shots.map((a) => clipOf(a, { dur: per }));
        audio = { id, kind: 'ambient', name: 'Generated ambient', start: 0, end: null, off: 0, fi: 1, fo: 2, vol: 0.6 };
      }
      const project = {
        name: `${title} reel`, aspect: o.aspect, transition: beatSync ? 'cut' : 'fade', transLen: beatSync ? 0.2 : 0.5, filter: 'none', kenburns: true,
        titleOn: false, title: '', subtitle: '', bg: 'blur', bgColor: '#000000', clips, audios: [audio], texts: [titleText(title, o.aspect, Math.min(2.5, o.len / 5))], beatSync, beats: [],
      };
      openInVideoCreator(project, beatSync ? 'Your reel is ready. It lines up with the music in a moment; then press play.' : 'Your reel is ready. Press play, or add a song with Music.');
    } catch (e) {
      say(e.message || String(e)); toast(e.message || String(e));
    } finally { go.disabled = false; }
  }

  return { title: 'One-click reel', back: '#/studio' };
}
