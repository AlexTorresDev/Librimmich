import { h, icon, shuffle, fmtDay, assetDate, placeOf, parseDuration, toast, releaseVideos } from './util.js';
import { thumbUrl, videoUrl, isVideo, fetchMany, assetDetail } from './api.js';
import { createMusic } from './music.js';
import { exportMemory } from './export.js';

let active = null;

export const TRANSITIONS = [['fade', 'Crossfade'], ['slide', 'Slide'], ['zoom', 'Zoom in'], ['none', 'Cut']];

/**
 * Full-screen shuffled slideshow with Ken Burns motion, transitions and a soundtrack.
 * Pass `assets` directly, or `filter` to pull a collection from the server.
 */
export async function startSlideshow({ title, subtitle = '', assets, filter, interval, loadAssets, music: customMusic = null, portrait = false }) {
  if (active) active.stop();
  const settings = await window.bridge.getSettings();
  const prefs = settings.prefs || {};
  const opts = {
    secs: interval || prefs.slideSeconds || 6,
    transition: prefs.slideTransition || 'fade',
    captions: prefs.slideCaptions !== false,
    videos: prefs.slideVideos !== false,
    beat: prefs.slideBeat === true,
  };
  const musicOn = prefs.music !== false || !!customMusic?.length; // audio chosen for this slideshow plays even if the default music is off
  const persist = () => window.bridge.saveSettings({ prefs: { slideSeconds: opts.secs, slideTransition: opts.transition, slideCaptions: opts.captions, slideVideos: opts.videos, slideBeat: opts.beat } });

  const root = document.getElementById('overlay-root');
  const titleEl = h('div', { class: 'ss-title' }, h('b', {}, title || ''), subtitle ? h('span', {}, subtitle) : null);
  const caption = h('div', { class: 'ss-caption' });
  const now = h('div', { class: 'ss-now' });
  const trackEl = h('span', { class: 'ss-track' });
  const layers = [h('div', { class: 'ss-layer' }), h('div', { class: 'ss-layer' })];
  const playBtn = h('button', { class: 'icon-btn big', html: icon('pause', 22), title: 'Pause (Space)' });
  const muteBtn = h('button', { class: 'icon-btn', html: icon('volume'), title: 'Mute music (M)' });
  const dlBtn = h('button', { class: 'icon-btn', html: icon('download', 18), title: 'Download the first 2 minutes as a video' });
  const fsBtn = h('button', { class: 'icon-btn', html: icon('expand', 18), title: 'Full screen (F)' });
  const optBtn = h('button', { class: 'icon-btn', html: icon('gear', 18), title: 'Slideshow options' });
  const loading = h('div', { class: 'ss-loading' }, 'Shuffling…');
  const pop = h('div', { class: 'ss-pop' });
  const el = h('div', { class: `slideshow tr-${opts.transition}${opts.captions ? '' : ' no-captions'}${portrait ? ' ss-portrait' : ''}` },
    ...layers, loading, titleEl, caption, now,
    h('div', { class: 'ss-controls' },
      h('button', { class: 'icon-btn', html: icon('prev', 20), title: 'Previous (←)', onclick: () => step(-1) }),
      playBtn,
      h('button', { class: 'icon-btn', html: icon('next', 20), title: 'Next (→)', onclick: () => step(1) }),
      h('span', { class: 'ss-sep' }),
      muteBtn, optBtn, fsBtn, dlBtn, trackEl),
    pop,
    h('button', { class: 'icon-btn ss-close', html: icon('close', 20), title: 'Close (Esc)', onclick: () => stop() }));
  root.append(el);
  requestAnimationFrame(() => el.classList.add('open'));

  let fsByUs = false; // declared before any early return: stop() can run before the setup finishes
  let music = null;
  let all = [];
  let queue = [], pos = -1, front = 0, timer = null, paused = false, muted = false, stopped = false, hideT = null, nowT = null;

  const pool = () => (opts.videos ? all : all.filter((a) => !isVideo(a))) ;

  try {
    if (!assets) assets = loadAssets ? await loadAssets() : await fetchMany(filter, 1200);
  } catch (e) {
    loading.textContent = `Couldn’t load: ${e.message}`;
    setTimeout(stop, 2500);
  }
  if (stopped) return;
  all = assets || [];
  if (!pool().length) { loading.textContent = 'Nothing to show.'; setTimeout(stop, 1800); return; }
  queue = shuffle(pool());

  function nowPlaying(text) {
    clearTimeout(nowT);
    now.replaceChildren(h('span', { html: icon('music', 14) }), h('span', {}, text));
    now.classList.add('in');
    nowT = setTimeout(() => now.classList.remove('in'), 6000);
  }

  if (musicOn) {
    try {
      music = await createMusic(customMusic);
      if (music.kind === 'folder') music.onTrack = (n) => { trackEl.textContent = `♪ ${n}`; nowPlaying(n); };
      music.start();
      if (music.kind === 'folder') music.onBeat(() => { if (opts.beat && !paused && beatOk && Date.now() >= beatAt) advance(1); });
      if (music.kind !== 'folder') { trackEl.textContent = `♪ ${music.label}`; nowPlaying(music.label); }
    } catch { /* audio unavailable */ }
  } else { muteBtn.disabled = true; trackEl.textContent = 'Music off'; }

  buildPop(); // now that we know whether the soundtrack is an audio file, show the beat option

  function load(a) {
    return new Promise((res) => {
      if (isVideo(a)) { res(null); return; }
      let tries = 0, done = false;
      const finish = (v) => { if (!done) { done = true; clearTimeout(guard); res(v); } };
      const guard = setTimeout(() => finish(undefined), 25000); // a stalled request must not freeze the show
      const attempt = () => {
        const img = new Image();
        img.onload = () => finish(img);
        img.onerror = () => { if (++tries < 3 && !done) setTimeout(attempt, 600 * tries); else finish(undefined); };
        img.src = thumbUrl(a.id, 'preview') + (tries ? `&r=${tries}` : '');
      };
      attempt();
    });
  }

  let skips = 0, beatOk = false, beatAt = 0; // beat mode: change photo on the first beat after the minimum time
  let showSeq = 0;
  let watchdog = null;
  async function show(a, dir = 1) {
    clearTimeout(timer);
    clearInterval(watchdog);
    const mine = ++showSeq;
    // Items from the map only carry an id, so find out whether this one is a photo or a video first.
    if (!a.type) {
      try { Object.assign(a, await assetDetail(a.id)); } catch { /* treat as a photo */ }
      if (stopped || mine !== showSeq) return;
    }
    if (isVideo(a) && !opts.videos) {
      if (++skips > 40) { loading.remove(); caption.textContent = 'Only videos here — turn on “Include videos”.'; caption.classList.add('in'); return; }
      return advance(dir);
    }
    skips = 0;
    const img = await load(a);
    if (stopped || mine !== showSeq) return;
    if (img === undefined) return advance(dir);
    loading.remove();
    const back = layers[front];
    front = 1 - front;
    const next = layers[front];
    releaseVideos(next);
    next.replaceChildren();
    next.classList.remove('out');
    music?.setDuck?.(false);
    let dur = opts.secs * 1000;
    beatOk = false;
    if (isVideo(a)) {
      const v = h('video', { src: videoUrl(a.id), autoplay: true, class: 'ss-fg', playsinline: true, poster: thumbUrl(a.id, 'preview') });
      v.muted = muted;
      next.append(v);
      v.addEventListener('ended', () => { if (!paused) advance(1); });
      v.addEventListener('error', () => { if (!paused) { clearTimeout(timer); timer = setTimeout(() => advance(1), 600); } }); // unplayable clip: move on
      v.addEventListener('loadedmetadata', () => {
        if (!(v.duration > 0)) return;
        music?.setDuck?.(true);
        clearTimeout(timer); // use the file's real length, not the (sometimes wrong) stored one
        if (!paused) timer = setTimeout(() => advance(1), Math.min(v.duration * 1000 + 1500, 30 * 60 * 1000));
      });
      // The 'ended' event normally moves on; this is only the safety net (stored length + margin, or 10 minutes if unknown).
      const stored = parseDuration(a.duration);
      dur = stored > 0 ? stored * 1000 + 2000 : 10 * 60 * 1000;
      let last = -1, stuck = 0;
      watchdog = setInterval(() => { // a clip that stops making progress (slow server / bad file) shouldn't hold the show
        if (paused || stopped) return;
        if (v.currentTime === last && !v.ended) { if (++stuck >= 5) { clearInterval(watchdog); advance(1); } } else { stuck = 0; last = v.currentTime; }
      }, 3000);
    } else {
      next.append(h('img', { src: img.src, class: 'ss-bg' }), h('img', { src: img.src, class: 'ss-fg kb', style: kenBurns(opts.secs) }));
    }
    requestAnimationFrame(() => {
      next.classList.add('on');
      if (back.classList.contains('on')) { back.classList.remove('on'); back.classList.add('out'); }
    });
    setTimeout(() => {
      if (back.classList.contains('on')) return;
      back.classList.add('instant'); back.classList.remove('out'); releaseVideos(back); back.replaceChildren();
      requestAnimationFrame(() => back.classList.remove('instant'));
    }, opts.transition === 'none' ? 50 : 1900);
    const parts = [placeOf(a), a.fileCreatedAt ? fmtDay(assetDate(a)) : ''].filter(Boolean);
    caption.classList.remove('in');
    setTimeout(() => { caption.textContent = parts.join('  ·  '); caption.classList.add('in'); }, 400);
    const nx = queue[(pos + 1) % queue.length];
    if (nx && !nx.type) assetDetail(nx.id).then((d) => Object.assign(nx, d)).catch(() => {});
    else if (nx && !isVideo(nx)) new Image().src = thumbUrl(nx.id, 'preview');
    if (opts.beat && music?.kind === 'folder') { beatOk = true; beatAt = Date.now() + dur * 0.5; dur *= 1.6; } // beat changes it; the timer is only a fallback
    if (!paused) timer = setTimeout(() => advance(1), dur);
  }

  function advance(dir) {
    pos += dir;
    if (pos >= queue.length) { queue = shuffle(pool()); pos = 0; }
    if (pos < 0) pos = queue.length - 1;
    show(queue[pos], dir);
  }
  const step = (d) => advance(d);

  function togglePause() {
    paused = !paused;
    el.classList.toggle('paused', paused); // CSS freezes the Ken Burns zoom
    playBtn.innerHTML = icon(paused ? 'play' : 'pause', 22);
    el.querySelectorAll('video').forEach((v) => (paused ? v.pause() : v.play()));
    if (paused) clearTimeout(timer); else timer = setTimeout(() => advance(1), 1500);
  }
  function toggleMute() {
    muted = !muted;
    muteBtn.innerHTML = icon(muted ? 'mute' : 'volume');
    music?.setMuted?.(muted);
    el.querySelectorAll('video').forEach((v) => (v.muted = muted));
  }

  // ----- options popover -----
  function buildPop() {
    const sel = (label, value, options, onchange) => h('label', { class: 'pop-row' }, h('span', {}, label),
      h('select', { onchange: (e) => onchange(e.target.value) }, options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l))));
    const chk = (label, value, onchange) => h('label', { class: 'pop-row' }, h('span', {}, label),
      h('input', { type: 'checkbox', checked: value, onchange: (e) => onchange(e.target.checked) }));
    pop.replaceChildren(...[
      sel('Transition', opts.transition, TRANSITIONS, (v) => { opts.transition = v; el.className = el.className.replace(/tr-\w+/, `tr-${v}`); persist(); }),
      sel('Time per photo', opts.secs, [4, 6, 8, 12].map((n) => [n, `${n} seconds`]), (v) => { opts.secs = Number(v); persist(); }),
      chk('Show captions', opts.captions, (v) => { opts.captions = v; el.classList.toggle('no-captions', !v); persist(); }),
      music?.kind === 'folder' ? chk('Change photos on the beat', opts.beat, (v) => { opts.beat = v; persist(); }) : null,
      chk('Include videos', opts.videos, (v) => { opts.videos = v; queue = shuffle(pool()); pos = -1; persist(); })].filter(Boolean));
  }
  buildPop();
  optBtn.onclick = (ev) => { ev.stopPropagation(); pop.classList.toggle('open'); };
  el.addEventListener('click', (ev) => { if (!pop.contains(ev.target)) pop.classList.remove('open'); });

  function poke() {
    el.classList.add('awake');
    clearTimeout(hideT);
    hideT = setTimeout(() => { if (!pop.classList.contains('open')) el.classList.remove('awake'); }, 2800);
  }

  function onKey(ev) {
    poke();
    if (ev.key === 'Escape') { if (pop.classList.contains('open')) pop.classList.remove('open'); else stop(); }
    else if (ev.key === ' ') { ev.preventDefault(); togglePause(); }
    else if (ev.key === 'ArrowRight') step(1);
    else if (ev.key === 'ArrowLeft') step(-1);
    else if (ev.key.toLowerCase() === 'm') toggleMute();
    else if (ev.key.toLowerCase() === 'f') toggleFs();
    else if (ev.key.toLowerCase() === 'c') { opts.captions = !opts.captions; el.classList.toggle('no-captions', !opts.captions); persist(); buildPop(); }
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer); clearTimeout(hideT); clearTimeout(nowT); clearInterval(watchdog);
    releaseVideos(el);
    document.removeEventListener('keydown', onKey);
    music?.stop();
    el.classList.remove('open');
    setTimeout(() => el.remove(), 500);
    if (active && active.el === el) active = null;
    if (fsByUs) window.bridge.setFullscreen(false);
  }

  // Full screen is the whole window; if the slideshow turned it on, closing the slideshow turns it off again.
  const toggleFs = async () => {
    const wasOn = document.body.classList.contains('is-fs');
    await window.bridge.setFullscreen();
    if (!wasOn) fsByUs = true; else fsByUs = false;
  };
  fsBtn.onclick = toggleFs;
  // Record the first ~2 minutes of what's playing (in this order) into an MP4 the user can keep.
  dlBtn.onclick = async () => {
    const wasPaused = paused;
    if (!wasPaused) togglePause();
    dlBtn.disabled = true;
    try {
      const r = await exportMemory({ title: title || 'Slideshow', subtitle, assets: queue, keepOrder: true, maxSeconds: 120, portrait, music: customMusic });
      if (r) { toast(`Saved ${r.ext.toUpperCase()} — ${r.path}`); window.bridge.reveal(r.path); }
    } catch (err) { toast(`Download failed: ${err.message}`); }
    finally { dlBtn.disabled = false; if (!wasPaused && paused) togglePause(); }
  };
  playBtn.onclick = togglePause;
  muteBtn.onclick = toggleMute;
  el.addEventListener('mousemove', poke);
  el.addEventListener('dblclick', () => toggleFs());
  document.addEventListener('keydown', onKey);
  active = { el, stop };
  poke();
  advance(1);
}

// Slow pan & zoom, direction randomised per slide.
function kenBurns(secs) {
  const z0 = 1, z1 = 1.08 + Math.random() * 0.06;
  const dx = (Math.random() - 0.5) * 3, dy = (Math.random() - 0.5) * 3;
  const [a, b] = Math.random() < 0.5 ? [z1, z0] : [z0, z1];
  return { '--z0': a, '--z1': b, '--dx': `${dx}%`, '--dy': `${dy}%`, animationDuration: `${secs + 3}s` };
}
