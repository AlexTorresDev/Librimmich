// Photo quiz: ten of your own photos, guess the year or the place. Best scores are kept on this device.
import { h, icon, assetDate, fmtDay, placeOf, shuffle } from '../util.js';
import { searchAssets, timelineMonths, thumbUrl } from '../api.js';
import { pageHeader } from '../components.js';
import { openViewer } from '../viewer.js';
import { isCameraPhoto } from '../fx.js';

const ROUNDS = 10;
const MODES = [
  { id: 'year', title: 'Guess the year', blurb: 'When was it taken?', icon: 'clock' },
  { id: 'place', title: 'Guess the place', blurb: 'Where was it taken?', icon: 'places' },
  { id: 'mix', title: 'Mix it up', blurb: 'A bit of both', icon: 'shuffle' },
];
const bestKey = (m) => `librimmich.quiz.best.${m}`;
const getBest = (m) => { try { return Number(localStorage.getItem(bestKey(m))) || 0; } catch { return 0; } };
const setBest = (m, v) => { try { localStorage.setItem(bestKey(m), String(v)); } catch { /* storage unavailable */ } };
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
/** The photo alone, as big as the screen allows, with nothing that gives the answer away. Click or Esc closes it. */
function bigPhoto(a) {
  const el = h('div', { class: 'qz-big' }, h('img', { src: thumbUrl(a.id, 'preview'), alt: '' }));
  const close = () => { el.remove(); document.removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); close(); } };
  el.onclick = close; document.addEventListener('keydown', key, true);
  document.getElementById('overlay-root').append(el);
}
const range = (y, m) => { const a = new Date(Date.UTC(y, m, 1)), b = new Date(Date.UTC(y, m + 1, 1) - 1); return { takenAfter: a.toISOString(), takenBefore: b.toISOString() }; };

export async function quizView(el) {
  const stage = h('div', { class: 'qz' });
  el.append(pageHeader('Photo Quiz', 'How well do you know your own photos?'), stage);
  let months = [];
  try { months = await timelineMonths(); } catch (e) { stage.replaceChildren(h('p', { class: 'empty' }, `Couldn’t load your library: ${e.message}`)); return { title: 'Photo Quiz' }; }
  const years = [...new Set(months.map((m) => +m.key.slice(0, 4)))].sort();
  let dead = false, onKey = null;

  function home() {
    if (onKey) { document.removeEventListener('keydown', onKey); onKey = null; }
    stage.replaceChildren(...[h('div', { class: 'qz-modes' }, MODES.map((m) => h('button', { class: `qz-mode qz-${m.id}`, onclick: () => play(m.id) },
      h('i', { html: icon(m.icon, 30) }), h('b', {}, m.title), h('span', {}, m.blurb),
      h('em', {}, getBest(m.id) ? `Best: ${getBest(m.id)} / ${ROUNDS}` : 'Not played yet')))),
    years.length < 2 ? h('p', { class: 'fx-muted' }, 'Your photos all come from one year, so the year game will be easy!') : null].filter(Boolean));
  }

  // A question: a random photo from a random month (a random year first, so every year gets a turn).
  const seen = new Set(), cityPool = new Set(), countryPool = new Set();
  async function photoFor(needPlace) {
    const byYear = new Map(); for (const m of months) { const y = +m.key.slice(0, 4); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(m); }
    for (let tries = 0; tries < 14; tries++) {
      const m = pick(byYear.get(pick([...byYear.keys()])));
      const r = await searchAssets({ ...range(+m.key.slice(0, 4), +m.key.slice(5)), type: 'IMAGE' }, 1, 100).catch(() => ({ items: [] }));
      for (const a of r.items) { if (a.exifInfo?.city) cityPool.add(placeOf(a)); if (a.exifInfo?.country) countryPool.add(a.exifInfo.country); }
      const ok = shuffle(r.items.filter((a) => isCameraPhoto(a) && !seen.has(a.id) && (!needPlace || a.exifInfo?.city)));
      if (ok.length) { seen.add(ok[0].id); return ok[0]; }
    }
    return null;
  }
  function optionsFor(kind, a) {
    if (kind === 'year') {
      const y = assetDate(a).getUTCFullYear();
      const near = years.filter((v) => v !== y).sort((p, q) => Math.abs(p - y) - Math.abs(q - y)).slice(0, 5);
      for (let d = 1; near.length < 3; d++) { if (!near.includes(y - d)) near.push(y - d); if (near.length < 3 && !near.includes(y + d) && y + d <= new Date().getFullYear()) near.push(y + d); }
      return { answer: String(y), options: shuffle([String(y), ...shuffle(near).slice(0, 3).map(String)]) };
    }
    const here = placeOf(a), others = shuffle([...cityPool].filter((c) => c !== here));
    if (others.length >= 3) return { answer: here, options: shuffle([here, ...others.slice(0, 3)]) };
    const c = a.exifInfo.country, oc = shuffle([...countryPool].filter((x) => x !== c));
    if (c && oc.length >= 3) return { answer: c, options: shuffle([c, ...oc.slice(0, 3)]), countryOnly: true };
    return null;
  }

  async function play(mode) {
    stage.replaceChildren(h('div', { class: 'stream-status' }, 'Shuffling your photos…'));
    const qs = [];
    for (let i = 0; i < ROUNDS * 2 && qs.length < ROUNDS; i++) {
      const kind = mode === 'mix' ? (qs.length % 2 ? 'place' : 'year') : mode;
      const a = await photoFor(kind === 'place'); if (dead) return;
      if (!a) continue;
      const o = optionsFor(kind, a);
      if (o) qs.push({ a, kind, ...o });
      else if (mode === 'mix') { const y = optionsFor('year', a); if (y) qs.push({ a, kind: 'year', ...y }); }
      stage.firstChild.textContent = `Shuffling your photos… ${qs.length} of ${ROUNDS}`;
    }
    if (qs.length < 3) { stage.replaceChildren(h('p', { class: 'empty' }, mode === 'year' ? 'Not enough photos to make a quiz yet.' : 'Not enough photos with a place to make this quiz. Try “Guess the year”.'), h('div', { class: 'qz-again' }, h('button', { class: 'btn', onclick: home }, 'Back'))); return; }
    let i = 0, score = 0, streak = 0;
    const show = () => {
      const q = qs[i]; let answered = false;
      const reveal = h('div', { class: 'qz-reveal' });
      const next = h('button', { class: 'btn primary qz-next', style: { visibility: 'hidden' }, onclick: () => { i++; i < qs.length ? show() : finish(); } }, i + 1 < qs.length ? 'Next' : 'See my score');
      const btns = q.options.map((opt, n) => h('button', { class: 'qz-opt', onclick: () => answer(opt) }, h('kbd', {}, String(n + 1)), h('span', {}, opt)));
      function answer(opt) {
        if (answered) return; answered = true;
        const right = opt === q.answer;
        if (right) { score++; streak++; } else streak = 0;
        btns.forEach((b, n) => { const v = q.options[n]; b.disabled = true; if (v === q.answer) b.classList.add('right'); else if (v === opt) b.classList.add('wrong'); });
        const off = q.kind === 'year' && !right ? Math.abs(+opt - +q.answer) : 0;
        const where = placeOf(q.a);
        reveal.replaceChildren(h('b', {}, right ? (streak >= 3 ? `Right! ${streak} in a row` : 'Right!') : off === 1 ? 'So close: one year out' : 'Not quite'),
          h('span', {}, `${fmtDay(assetDate(q.a))}${where ? ` · ${where}` : ''}`));
        reveal.className = `qz-reveal ${right ? 'right' : 'wrong'}`;
        scoreEl.textContent = `Score ${score}`;
        next.style.visibility = 'visible'; next.focus();
      }
      const scoreEl = h('span', {}, `Score ${score}`);
      stage.replaceChildren(h('div', { class: 'qz-play' },
        h('div', { class: 'qz-head' }, h('span', {}, `Question ${i + 1} of ${qs.length}`), h('div', { class: 'qz-dots' }, qs.map((_, n) => h('i', { class: n < i ? 'done' : n === i ? 'cur' : '' }))), scoreEl),
        h('div', { class: 'qz-photo', title: 'See it full screen', onclick: () => (answered ? openViewer([q.a], 0) : bigPhoto(q.a)) }, // the whole photo, never cropped, on a soft blur of itself
          h('span', { class: 'qz-zoom', html: icon('expand', 16) }),
          h('img', { class: 'qz-bg', src: thumbUrl(q.a.id), alt: '' }), h('img', { class: 'qz-img', src: thumbUrl(q.a.id, 'preview'), alt: '' })),
        h('h2', { class: 'qz-q' }, q.kind === 'year' ? 'What year was this taken?' : q.countryOnly ? 'Which country was this taken in?' : 'Where was this taken?'),
        h('div', { class: 'qz-opts' }, btns),
        h('div', { class: 'qz-foot' }, reveal, next)));
      onKey && document.removeEventListener('keydown', onKey);
      onKey = (e) => { if (e.target.matches?.('input, textarea')) return; const n = Number(e.key); if (n >= 1 && n <= btns.length) btns[n - 1].click(); else if (e.key === 'Enter' && answered) next.click(); };
      document.addEventListener('keydown', onKey);
    };
    const finish = () => {
      const best = getBest(mode), isBest = score > best; if (isBest) setBest(mode, score);
      const pct = score / qs.length;
      const word = pct === 1 ? 'Perfect! You know your photos inside out.' : pct >= 0.7 ? 'Great memory!' : pct >= 0.4 ? 'Not bad at all.' : 'Time for a trip down memory lane.';
      stage.replaceChildren(h('div', { class: 'qz-done' },
        h('div', { class: 'qz-score' }, h('b', {}, String(score)), h('span', {}, `out of ${qs.length}`)),
        h('h2', {}, word), h('p', { class: 'fx-muted' }, isBest ? 'A new best score!' : best ? `Your best is ${best}.` : ''),
        h('div', { class: 'qz-strip' }, qs.map((q) => h('img', { src: thumbUrl(q.a.id), alt: '' }))),
        h('div', { class: 'qz-again' }, h('button', { class: 'btn primary', onclick: () => play(mode) }, 'Play again'), h('button', { class: 'btn', onclick: home }, 'Change game'))));
    };
    show();
  }

  home();
  return { title: 'Photo Quiz', destroy: () => { dead = true; if (onKey) document.removeEventListener('keydown', onKey); } };
}
