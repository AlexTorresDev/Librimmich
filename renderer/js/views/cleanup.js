import { getSort, sortControl, sortGroups, sizesFor } from '../sizes.js';
import { h, icon, toast, plural, assetDate, monthKey, fmtDay, dayLabel, placeOf, releaseVideos, fmtBytes, fmtDuration, parseDuration } from '../util.js';
import { api, searchAssets, thumbUrl, originalUrl, videoUrl, timelineMonths, isVideo, assetDetail } from '../api.js';

// Clean Up: swipe through one month of photos (left = delete, right = keep), review what you marked,
// confirm, and only then does anything leave the server. Nothing is deleted before the final confirmation.

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PROGRESS = (key) => `librimmich.cleanup.${key}`;
const VIDEOS_KEY = 'librimmich.cleanup.videos';

const loadProgress = (key) => { try { return JSON.parse(localStorage.getItem(PROGRESS(key)) || '{}'); } catch { return {}; } };
const saveProgress = (key, decisions) => {
  try {
    if (!decisions.size) { localStorage.removeItem(PROGRESS(key)); return; }
    localStorage.setItem(PROGRESS(key), JSON.stringify(Object.fromEntries(decisions)));
  } catch { /* storage unavailable: progress just won't be remembered */ }
};
// Lifetime totals for this feature, kept on this PC so the savings are always visible.
const STATS_KEY = 'librimmich.cleanup.stats';
const loadStats = () => { try { return { bytes: 0, items: 0, runs: 0, ...JSON.parse(localStorage.getItem(STATS_KEY) || '{}') }; } catch { return { bytes: 0, items: 0, runs: 0 }; } };
function addStats(bytes, items) {
  const s = loadStats();
  s.bytes += bytes; s.items += items; s.runs += 1; s.last = Date.now();
  try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
  return s;
}
const sizeOf = (a) => Number(a.exifInfo?.fileSizeInByte) || 0;
const MUTE_KEY = 'librimmich.cleanup.mute';
const mutedPref = () => { try { return localStorage.getItem(MUTE_KEY) !== '0'; } catch { return true; } };

const includeVideos = () => { try { return localStorage.getItem(VIDEOS_KEY) !== '0'; } catch { return true; } };

// ======================= month picker =======================
export async function cleanupHomeView(el) {
  const vids = h('input', { type: 'checkbox', checked: includeVideos(), onchange: (e) => { try { localStorage.setItem(VIDEOS_KEY, e.target.checked ? '1' : '0'); } catch { /* ignore */ } } });
  el.append(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Clean Up'), h('p', {}, 'Pick a month, swipe through it, and tidy up — left to delete, right to keep'))),
    h('div', { class: 'cu-note' }, h('span', { html: icon('info', 16) }),
      h('span', {}, 'Nothing is deleted while you swipe. At the end you review everything you marked and confirm; deleted photos go to Immich’s trash unless you choose permanent deletion.')),
    h('a', { class: 'cu-junk', href: '#/cleanup/junk' }, h('i', { html: icon('screenshot', 22) }),
      h('span', {}, h('b', {}, 'Junk finder'), h('small', {}, 'Screenshots, receipts, blurry and accidental photos in one place')), h('em', { html: icon('back', 16) })),
    h('label', { class: 'check', style: { margin: '4px 2px 14px' } }, vids, h('span', {}, 'Include videos')));
  const st = loadStats();
  if (st.runs) {
    el.append(h('div', { class: 'cu-stats' },
      h('div', { class: 'cu-stat-big' }, h('b', {}, fmtBytes(st.bytes)), h('span', {}, 'cleared with Clean Up')),
      h('div', { class: 'cu-stat-small' }, h('b', {}, st.items.toLocaleString()), h('span', {}, st.items === 1 ? 'photo or video' : 'photos & videos')),
      h('div', { class: 'cu-stat-small' }, h('b', {}, String(st.runs)), h('span', {}, st.runs === 1 ? 'clean-up' : 'clean-ups')),
      h('button', { class: 'cu-mini', title: 'Reset this counter', onclick: (e) => { try { localStorage.removeItem(STATS_KEY); } catch { /* ignore */ } e.currentTarget.closest('.cu-stats').remove(); } }, 'Reset')));
  }
  const body = h('div', {}, h('div', { class: 'stream-status' }, 'Loading months…'));
  el.append(body);

  let months;
  try { months = await timelineMonths(); } catch (e) { body.replaceChildren(h('p', { class: 'empty' }, `Couldn’t load your months: ${e.message}`)); return { title: 'Clean Up' }; }
  if (!months.length) { body.replaceChildren(h('p', { class: 'empty' }, 'No photos found.')); return { title: 'Clean Up' }; }
  // months can be sorted by date, item count or space taken, the biggest first: a good place to start tidying
  let token = 0;
  const drawMonths = async () => {
    const my = ++token;
    body.replaceChildren(h('div', { class: 'stream-status' }, 'Loading months…'));
    const sizes = await sizesFor(months, body.firstChild, () => body.isConnected && my === token);
    if (my !== token || !body.isConnected) return;
    const sort = getSort();
    const grid = h('div', { class: 'month-grid cu-months' });
    let lastY = null;
    for (const m of sortGroups(months.map((x) => ({ ...x, bytes: sizes.get(x.key) })), sort)) {
      const y = m.key.slice(0, 4), mo = +m.key.slice(5);
      if (sort === 'date' && y !== lastY) { grid.append(h('h2', { class: 'month-year' }, y)); lastY = y; }
      const reviewed = Object.keys(loadProgress(m.key)).length;
      grid.append(h('a', { class: 'cu-month', href: `#/cleanup/${m.key}` },
        h('b', {}, sort === 'date' ? MONTH_NAMES[mo] : `${MONTH_NAMES[mo]} ${y}`),
        h('span', {}, plural(m.count, 'item') + (m.bytes ? ` · ${fmtBytes(m.bytes)}` : '')),
        reviewed ? h('em', {}, `${reviewed} reviewed`) : null));
    }
    body.replaceChildren(h('div', { class: 'sort-row' }, h('span', { class: 'sort-gap' }), h('span', { class: 'sort-lbl' }, 'Sort'), sortControl(drawMonths)), grid);
  };
  await drawMonths();
  return { title: 'Clean Up' };
}

// ======================= swipe session =======================
async function loadMonthAssets(key, withVideos) {
  const y = +key.slice(0, 4), mo = +key.slice(5);
  const after = new Date(Date.UTC(y, mo, 1) - 14 * 36e5).toISOString();
  const before = new Date(Date.UTC(y, mo + 1, 1) + 14 * 36e5).toISOString();
  const items = [];
  let page = 1;
  for (;;) {
    const r = await searchAssets({ takenAfter: after, takenBefore: before, ...(withVideos ? {} : { type: 'IMAGE' }) }, page, 1000);
    items.push(...r.items);
    if (!r.nextPage || items.length > 8000) break;
    page = Number(r.nextPage);
  }
  return items.filter((a) => monthKey(assetDate(a)) === key).sort((a, b) => assetDate(a) - assetDate(b));
}

export async function cleanupMonthView(el, { key }) {
  const mo = +key.slice(5), year = key.slice(0, 4);
  const title = `${MONTH_NAMES[mo]} ${year}`;
  const root = h('div', { class: 'cu' }, h('div', { class: 'stream-status' }, `Loading ${title}…`));
  el.append(root);
  let assets;
  try { assets = await loadMonthAssets(key, includeVideos()); } catch (e) { root.replaceChildren(h('p', { class: 'empty' }, `Couldn’t load ${title}: ${e.message}`)); return { title: 'Clean Up', back: '#/cleanup' }; }
  if (!assets.length) { root.replaceChildren(h('p', { class: 'empty' }, `Nothing to clean up in ${title}.`)); return { title: 'Clean Up', back: '#/cleanup' }; }

  // ---------- state ----------
  const ids = new Set(assets.map((a) => a.id));
  const decisions = new Map(Object.entries(loadProgress(key)).filter(([id]) => ids.has(id))); // id -> 'keep' | 'del'
  let idx = assets.findIndex((a) => !decisions.has(a.id));
  const resumed = decisions.size > 0 && idx > 0;
  if (idx < 0) idx = assets.length;                 // everything already reviewed: go straight to the review
  const history = [];                                // ids in the order they were decided, for undo
  let dead = false;

  const delCount = () => [...decisions.values()].filter((v) => v === 'del').length;

  // ---------- big (immersive) mode ----------
  // Covers the whole window (sidebar included) and turns on the window's full screen, so the photo can be as large as possible.
  let big = false, fsByUs = false;
  function setBig(on) {
    if (on === big) return;
    big = on;
    root.classList.toggle('big', on);
    bigBtn.innerHTML = on ? `${icon('close', 15)} Exit full screen` : `${icon('expand', 15)} Full screen`;
    const fsNow = document.body.classList.contains('is-fs');
    if (on && !fsNow) { window.bridge.setFullscreen(true); fsByUs = true; }
    else if (!on && fsByUs) { window.bridge.setFullscreen(false); fsByUs = false; }
  }

  // ---------- zoom (scroll wheel / double-click on the photo; drag pans while zoomed) ----------
  const z = { s: 1, x: 0, y: 0 };
  let zoomImg = null, zoomCard = null, origTried = false;
  const zoomBadge = h('div', { class: 'cu-zoom' });
  function applyZoom(animate) {
    if (!zoomImg) return;
    zoomImg.style.transition = animate ? 'transform .2s ease' : 'none';
    zoomImg.style.transform = `translate(${z.x}px, ${z.y}px) scale(${z.s})`;
    zoomBadge.textContent = z.s > 1.01 ? `${Math.round(z.s * 100)}% · double-click to reset` : '';
    zoomBadge.style.opacity = z.s > 1.01 ? '1' : '0';
    if (z.s > 1.6 && !origTried) { // swap in the full-resolution original when zoomed in (browsers can't show HEIC etc. - those keep the preview)
      origTried = true;
      const a = assets[idx];
      if (a && !isVideo(a) && zoomImg) { const o = new Image(); o.onload = () => { if (assets[idx] === a && zoomImg) zoomImg.src = o.src; }; o.src = originalUrl(a.id); }
    }
  }
  function clampPan() {
    if (!zoomCard) return;
    const r = zoomCard.getBoundingClientRect();
    const mx = (r.width * z.s - r.width) / 2 + 40, my = (r.height * z.s - r.height) / 2 + 40;
    z.x = Math.min(mx, Math.max(-mx, z.x)); z.y = Math.min(my, Math.max(-my, z.y));
    if (z.s <= 1.01) { z.s = 1; z.x = 0; z.y = 0; }
  }
  function zoomAt(clientX, clientY, next, animate) {
    if (!zoomCard || !zoomImg) return;
    const r = zoomCard.getBoundingClientRect();
    const px = clientX - (r.left + r.width / 2), py = clientY - (r.top + r.height / 2);
    next = Math.min(6, Math.max(1, next));
    const k = next / z.s;
    z.x = px - (px - z.x) * k; z.y = py - (py - z.y) * k; z.s = next;
    clampPan(); applyZoom(animate);
  }
  const resetZoom = () => { z.s = 1; z.x = 0; z.y = 0; origTried = false; applyZoom(false); };

  // ---------- swipe screen ----------
  const counter = h('span', { class: 'cu-counter' });
  // Day timeline (replaces the plain progress bar): one segment per day that has photos, as wide as its share of the month.
  // Green = kept, red = marked to delete, empty = not reviewed yet. Click a day to jump to it; [ and ] step between days.
  const days = [];
  assets.forEach((a, i) => {
    const d = assetDate(a);
    const k = `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`;
    const last = days[days.length - 1];
    if (last && last.k === k) last.end = i + 1;
    else days.push({ k, start: i, end: i + 1, d });
  });
  const dayEls = days.map((day) => {
    const seg = h('button', { class: 'cu-day', style: { flex: `${day.end - day.start} 1 0` }, onclick: () => jumpTo(day.start) },
      h('div', { class: 'cu-day-bar' }, h('i', { class: 'k' }), h('i', { class: 'd' }), h('i', { class: 'p' }), h('i', { class: 'm' })),
      h('span', { class: 'cu-day-n' }, String(day.d.getUTCDate())));
    return seg;
  });
  const bar = h('div', { class: 'cu-tl' }, ...dayEls);
  function updateTimeline() {
    days.forEach((day, n) => {
      const total = day.end - day.start;
      let keep = 0, del = 0;
      for (let i = day.start; i < day.end; i++) { const v = decisions.get(assets[i].id); if (v === 'keep') keep++; else if (v === 'del') del++; }
      const el = dayEls[n];
      const bars = el.firstChild.children;
      bars[0].style.flex = String(keep); bars[1].style.flex = String(del); bars[2].style.flex = String(total - keep - del);
      const here = idx >= day.start && idx < day.end;
      el.classList.toggle('cur', here);
      if (here) bars[3].style.left = `${((idx - day.start + 0.5) / total) * 100}%`;
      el.title = `${dayLabel(day.d)} · ${plural(total, 'item')}${keep ? ` · ${keep} kept` : ''}${del ? ` · ${del} marked to delete` : ''}`;
    });
  }
  function jumpTo(i) {
    if (busy || dead || i < 0 || i >= assets.length) return;
    idx = i;
    drawStack();
  }
  const dayIndexOf = (i) => days.findIndex((day) => i >= day.start && i < day.end);
  const stage = h('div', { class: 'cu-stage' });
  const delBtn = h('button', { class: 'cu-btn del', title: 'Delete (←)', html: icon('close', 28), onclick: () => decide('del') });
  const keepBtn = h('button', { class: 'cu-btn keep', title: 'Keep (→)', html: icon('heart', 26), onclick: () => decide('keep') });
  const undoBtn = h('button', { class: 'cu-mini', title: 'Undo (Z)', html: `${icon('back', 15)} Undo`, onclick: () => undo() });
  const doneBtn = h('button', { class: 'cu-mini', title: 'Review what you marked', onclick: () => review() }, 'Finish & review');
  const bigBtn = h('button', { class: 'cu-mini', title: 'Bigger photo (F)', html: `${icon('expand', 15)} Full screen`, onclick: () => setBig(!big) });

  function swipeScreen() {
    root.replaceChildren(
      h('div', { class: 'cu-top' },
        h('div', {}, h('h2', {}, title), counter),
        h('div', { class: 'cu-top-r' }, bigBtn, undoBtn, doneBtn)),
      bar, stage,
      h('div', { class: 'cu-controls' }, delBtn, keepBtn),
      h('div', { class: 'cu-hint' }, '← delete   ·   → keep   ·   Z undo   ·   [ ] previous / next day   ·   , . scrub video   ·   scroll or double-click to zoom   ·   F full screen'));
    if (resumed && !swipeScreen.shown) toast(`Picked up where you left off (${decisions.size} already reviewed)`);
    swipeScreen.shown = true;
    drawStack();
  }

  function updateHud() {
    counter.textContent = `${Math.min(idx + 1, assets.length)} of ${assets.length} · ${delCount()} marked to delete`;
    updateTimeline();
    undoBtn.disabled = !history.length;
  }

  // "12.4 MB" (and "· 0:12" for videos): small, but it's what you want to know when deciding what to delete.
  function fileInfo(a) {
    const bits = [];
    if (sizeOf(a)) bits.push(fmtBytes(sizeOf(a)));
    if (isVideo(a)) { const d = a.realDuration || parseDuration(a.duration); if (d > 0) bits.push(fmtDuration(d)); } // realDuration = measured from the file itself
    return bits.join(' · ');
  }

  // The photo on top of the pile plays automatically if it's a video (muted unless you turn sound on; the choice is remembered).
  function videoMedia(a, depth) {
    const poster = thumbUrl(a.id, 'preview');
    if (depth !== 0) return h('div', { class: 'cu-vwrap' }, h('img', { src: poster, draggable: 'false', alt: '' }), h('span', { class: 'cu-vtag', html: icon('video', 16) }));
    const v = h('video', { class: 'cu-video', src: videoUrl(a.id), poster, autoplay: true, loop: true, playsinline: true });
    v.muted = mutedPref();
    const wrap = h('div', { class: 'cu-vwrap' }, v);
    const muteBtn = h('button', { class: 'cu-vbtn', title: 'Sound on/off', onclick: () => { v.muted = !v.muted; try { localStorage.setItem(MUTE_KEY, v.muted ? '1' : '0'); } catch { /* ignore */ } paint(); } });
    const playBtn = h('button', { class: 'cu-vbtn', title: 'Pause / play (Space)', onclick: () => toggle() });
    const toggle = () => { if (v.paused) v.play().catch(() => {}); else v.pause(); };
    const paint = () => { muteBtn.innerHTML = icon(v.muted ? 'mute' : 'volume', 18); playBtn.innerHTML = icon(v.paused ? 'play' : 'pause', 18); };
    v.addEventListener('play', paint); v.addEventListener('pause', paint);
    v.togglePlay = toggle;

    // Scrub bar: drag (or click) anywhere on it to jump to that moment; the video pauses while you drag and carries on after.
    const cur = h('span', { class: 'cu-t' }, '0:00'), total = h('span', { class: 'cu-t' }, '0:00');
    const fill = h('i', { class: 'fill' }), knob = h('i', { class: 'knob' }), tip = h('div', { class: 'cu-tip' });
    const track = h('div', { class: 'cu-track' }, fill, knob, tip);
    const scrub = h('div', { class: 'cu-scrub' }, cur, track, total);
    const length = () => (Number.isFinite(v.duration) && v.duration > 0 ? v.duration : parseDuration(a.duration));
    const paintTime = () => {
      const d = length(), p = d ? Math.min(1, v.currentTime / d) : 0;
      fill.style.width = `${p * 100}%`; knob.style.left = `${p * 100}%`;
      cur.textContent = fmtDuration(v.currentTime); total.textContent = fmtDuration(d);
    };
    const ratioAt = (clientX) => { const r = track.getBoundingClientRect(); return Math.min(1, Math.max(0, (clientX - r.left) / r.width)); };
    let scrubbing = false, wasPlaying = false;
    const seekTo = (clientX) => { const d = length(); if (d) { v.currentTime = ratioAt(clientX) * d; paintTime(); } };
    track.addEventListener('pointerdown', (e) => {
      e.stopPropagation();                         // never start swiping the card from here
      scrubbing = true; wasPlaying = !v.paused; v.pause();
      try { track.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      seekTo(e.clientX);
    });
    track.addEventListener('pointermove', (e) => {
      const d = length();
      if (d) { tip.textContent = fmtDuration(ratioAt(e.clientX) * d); tip.style.left = `${ratioAt(e.clientX) * 100}%`; }
      if (scrubbing) seekTo(e.clientX);
    });
    const endScrub = () => { if (!scrubbing) return; scrubbing = false; if (wasPlaying) v.play().catch(() => {}); };
    track.addEventListener('pointerup', endScrub);
    track.addEventListener('pointercancel', endScrub);
    v.addEventListener('timeupdate', paintTime); v.addEventListener('loadedmetadata', paintTime); v.addEventListener('durationchange', paintTime);
    v.addEventListener('loadedmetadata', () => { // the file knows its real length better than the stored value
      if (Number.isFinite(v.duration) && v.duration > 0) { a.realDuration = v.duration; const em = v.closest('.cu-card')?.querySelector('.cu-fsz'); if (em) em.textContent = fileInfo(a); }
    });
    v.seekBy = (s) => { const d = length(); if (d) { v.currentTime = Math.max(0, Math.min(d - 0.05, v.currentTime + s)); paintTime(); } };
    let retried = false;
    v.addEventListener('error', () => {
      if (!retried) { retried = true; v.src = originalUrl(a.id); v.play().catch(() => {}); return; } // try the original file if the playback stream fails
      wrap.append(h('div', { class: 'cu-vfail' }, 'This video can’t play here — you can still decide from the preview.'));
    });
    v.play().catch(() => { v.muted = true; paint(); v.play().catch(() => {}); }); // autoplay with sound can be refused: fall back to muted
    wrap.append(h('div', { class: 'cu-vctl' }, playBtn, muteBtn), scrub);
    paint(); paintTime();
    return wrap;
  }

  function makeCard(a, depth) {
    const media = isVideo(a) ? videoMedia(a, depth) : h('img', { src: thumbUrl(a.id, 'preview'), draggable: 'false', alt: '' });
    const card = h('div', { class: `cu-card d${depth}` },
      h('img', { class: 'cu-bg', src: thumbUrl(a.id, 'thumbnail'), alt: '', draggable: 'false' }),
      h('div', { class: 'cu-media' }, media),
      h('div', { class: 'cu-stamp del' }, 'DELETE'), h('div', { class: 'cu-stamp keep' }, 'KEEP'),
      h('div', { class: 'cu-cap' }, h('b', {}, fmtDay(assetDate(a))),
        h('span', {}, [placeOf(a), a.originalFileName].filter(Boolean).join(' · '), h('em', { class: 'cu-fsz' }, fileInfo(a)))));
    // Some servers leave the size out of list results: look it up for the photo on top so the label isn't missing.
    if (depth === 0 && !sizeOf(a)) {
      assetDetail(a.id).then((d) => {
        a.exifInfo = { ...(a.exifInfo || {}), ...(d.exifInfo || {}) };
        const em = card.querySelector('.cu-fsz');
        if (em) em.textContent = fileInfo(a);
      }).catch(() => {});
    }
    return card;
  }

  function drawStack() {
    releaseVideos(stage);
    stage.replaceChildren();
    if (idx >= assets.length) { review(); return; }
    // back to front so the current photo sits on top
    for (const d of [2, 1, 0]) { const a = assets[idx + d]; if (a) stage.append(makeCard(a, d)); }
    for (const a of assets.slice(idx + 1, idx + 4)) if (!isVideo(a)) new Image().src = thumbUrl(a.id, 'preview');
    const top = stage.lastChild;
    zoomCard = top;
    zoomImg = isVideo(assets[idx]) ? null : top.querySelector('.cu-media img');
    z.s = 1; z.x = 0; z.y = 0; origTried = false;
    if (zoomImg) {
      top.append(zoomBadge);
      applyZoom(false);
      top.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, z.s * Math.exp(-e.deltaY * 0.0022), false); }, { passive: false });
      top.addEventListener('dblclick', (e) => { if (e.target.closest('button, video')) return; if (z.s > 1.01) { z.s = 1; clampPan(); applyZoom(true); } else zoomAt(e.clientX, e.clientY, 2.6, true); });
    }
    attachDrag(top);
    updateHud();
  }

  function attachDrag(card) {
    let sx = 0, sy = 0, dx = 0, dragging = false, panning = false, px0 = 0, py0 = 0;
    const del = card.querySelector('.cu-stamp.del'), keep = card.querySelector('.cu-stamp.keep');
    const apply = () => {
      card.style.transform = `translate(${dx}px, ${dx * 0.12}px) rotate(${dx / 18}deg)`;
      del.style.opacity = String(Math.min(1, Math.max(0, -dx / 110)));
      keep.style.opacity = String(Math.min(1, Math.max(0, dx / 110)));
    };
    card.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, video, .cu-scrub')) return;
      dragging = true; sx = e.clientX; sy = e.clientY; dx = 0;
      panning = z.s > 1.01;               // zoomed in: dragging moves the photo instead of swiping it away
      px0 = z.x; py0 = z.y;
      try { card.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      card.style.transition = 'none';
    });
    card.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      if (panning) { z.x = px0 + (e.clientX - sx); z.y = py0 + (e.clientY - sy); clampPan(); applyZoom(false); return; }
      dx = e.clientX - sx; apply();
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      if (panning) return;
      card.style.transition = 'transform .25s ease';
      if (dx < -110) decide('del');
      else if (dx > 110) decide('keep');
      else { dx = 0; card.style.transform = ''; del.style.opacity = keep.style.opacity = '0'; }
    };
    card.addEventListener('pointerup', end);
    card.addEventListener('pointercancel', end);
  }

  let busy = false;
  function decide(kind) {
    if (busy || dead || idx >= assets.length) return;
    busy = true;
    const a = assets[idx];
    const card = stage.lastChild;
    // fly the card off the screen, then move on
    card.style.transition = 'transform .28s ease, opacity .28s ease';
    card.style.transform = `translate(${kind === 'del' ? -900 : 900}px, 40px) rotate(${kind === 'del' ? -18 : 18}deg)`;
    card.style.opacity = '0';
    card.querySelector(kind === 'del' ? '.cu-stamp.del' : '.cu-stamp.keep').style.opacity = '1';
    decisions.set(a.id, kind);
    history.push(a.id);
    saveProgress(key, decisions);
    setTimeout(() => { idx++; busy = false; if (!dead) drawStack(); }, 240);
  }

  function undo() {
    if (busy || !history.length) return;
    const id = history.pop();
    decisions.delete(id);
    idx = assets.findIndex((a) => a.id === id);
    saveProgress(key, decisions);
    if (root.querySelector('.cu-review')) swipeScreen(); else drawStack();
  }

  // ---------- review + confirm ----------
  function review() {
    setBig(false);
    releaseVideos(stage);
    const marked = assets.filter((a) => decisions.get(a.id) === 'del');
    const keptN = [...decisions.values()].filter((v) => v === 'keep').length;
    const left = assets.length - decisions.size;
    const rescued = new Set();
    const permanent = h('input', { type: 'checkbox' });
    const delBtn2 = h('button', { class: 'btn danger', onclick: () => confirmDelete() });
    const grid = h('div', { class: 'cu-grid' });
    const sizeLabel = h('span', { class: 'cu-size' });
    const freed = () => { let b = 0, unknown = 0; for (const a of marked) { if (rescued.has(a.id)) continue; const s = sizeOf(a); if (s) b += s; else unknown++; } return { b, unknown }; };
    const refresh = () => {
      const n = marked.length - rescued.size;
      delBtn2.innerHTML = `${icon('close', 15)} Delete ${n} ${n === 1 ? 'item' : 'items'}`;
      delBtn2.disabled = n === 0;
      const { b, unknown } = freed();
      sizeLabel.textContent = n ? `Frees ${unknown ? 'at least ' : ''}${fmtBytes(b)}` : '';
    };
    // some servers leave the file size out of list results: fetch those few individually so the total is right
    (async () => {
      const need = marked.filter((a) => !sizeOf(a)).slice(0, 300);
      for (let i = 0; i < need.length; i += 4) {
        await Promise.all(need.slice(i, i + 4).map((a) => assetDetail(a.id).then((d) => { a.exifInfo = { ...(a.exifInfo || {}), ...(d.exifInfo || {}) }; }).catch(() => {})));
        if (dead || !root.isConnected) return;
        refresh();
      }
    })();
    for (const a of marked) {
      const t = h('div', { class: 'cu-thumb', title: `${sizeOf(a) ? fmtBytes(sizeOf(a)) + ' · ' : ''}Click to keep this one after all`, onclick: () => {
        if (rescued.has(a.id)) { rescued.delete(a.id); t.classList.remove('rescued'); } else { rescued.add(a.id); t.classList.add('rescued'); }
        decisions.set(a.id, rescued.has(a.id) ? 'keep' : 'del'); // a rescued photo counts as kept, and that's remembered
        saveProgress(key, decisions);
        refresh();
      } }, h('img', { src: thumbUrl(a.id), alt: '', loading: 'lazy', draggable: 'false' }),
      isVideo(a) ? h('span', { class: 'cu-vbadge', html: icon('video', 12) }) : null,
      a.isFavorite ? h('span', { class: 'cu-fav', title: 'This is a favorite', html: icon('heart', 13) }) : null,
      h('span', { class: 'cu-x', html: icon('close', 14) }));
      grid.append(t);
    }
    const favs = marked.filter((a) => a.isFavorite).length;
    root.replaceChildren(h('div', { class: 'cu-review' },
      h('div', { class: 'cu-top' },
        h('div', {}, h('h2', {}, `Review · ${title}`),
          h('div', { class: 'cu-counter' }, `${plural(marked.length, 'item')} marked to delete · ${keptN} kept${left ? ` · ${left} not reviewed yet` : ''}`)),
        h('div', { class: 'cu-top-r' }, h('button', { class: 'cu-mini', html: `${icon('back', 15)} Back to swiping`, onclick: () => { if (idx >= assets.length) idx = assets.length - 1; swipeScreen(); } }))),
      marked.length ? h('p', { class: 'cu-help' }, 'Click any photo to rescue it. Nothing has been deleted yet.') : h('p', { class: 'empty' }, left ? 'Nothing is marked for deletion so far.' : 'Nothing was marked for deletion — your month is already tidy.'),
      favs ? h('p', { class: 'cu-warn' }, `Heads up: ${favs} of these ${favs === 1 ? 'is a favorite' : 'are favorites'} (marked with a heart).`) : null,
      grid,
      marked.length ? h('div', { class: 'cu-actions' },
        h('label', { class: 'check' }, permanent, h('span', {}, 'Delete permanently (skip Immich’s trash — can’t be undone)')),
        h('div', { class: 'cu-delrow' }, sizeLabel, delBtn2)) : null,
      h('div', { class: 'cu-actions' }, h('a', { class: 'btn', href: '#/cleanup' }, 'Done for now'))));
    refresh();

    function confirmDelete() {
      const ids2 = marked.filter((a) => !rescued.has(a.id)).map((a) => a.id);
      if (!ids2.length) return;
      const force = permanent.checked;
      const sel = marked.filter((a) => !rescued.has(a.id));
      const bytes = sel.reduce((t, a) => t + sizeOf(a), 0);
      const ok = h('button', { class: 'btn danger' }, `${force ? 'Permanently delete' : 'Move to trash'} · ${ids2.length}`);
      const cancel = h('button', { class: 'btn', onclick: () => modal.remove() }, 'Cancel');
      const msg = h('p', { class: 'lead' }, force
        ? `${plural(ids2.length, 'item')}${bytes ? ` (${fmtBytes(bytes)})` : ''} will be permanently deleted from your Immich server. This can’t be undone.`
        : `${plural(ids2.length, 'item')}${bytes ? ` (${fmtBytes(bytes)})` : ''} will be moved to Immich’s trash. You can restore them from Trash in Immich until it’s emptied.`);
      const modal = h('div', { class: 'modal' }, h('div', { class: 'modal-card' },
        h('h2', {}, `Delete ${plural(ids2.length, 'item')}?`), msg, h('div', { class: 'modal-actions' }, cancel, ok)));
      let done = 0; // kept outside the click handler so "Try again" resumes after the chunks that already went through
      ok.onclick = async () => {
        ok.disabled = cancel.disabled = true;
        try {
          for (let i = done; i < ids2.length; i += 100) {
            const chunk = ids2.slice(i, i + 100);
            ok.textContent = `Deleting… ${done}/${ids2.length}`;
            await api('/assets', { method: 'DELETE', body: { ids: chunk, force } });
            done += chunk.length;
            chunk.forEach((id) => decisions.delete(id));
            saveProgress(key, decisions);
          }
          modal.remove();
          const stats = addStats(bytes, done);
          finished(done, force, bytes, stats);
        } catch (e) {
          ok.disabled = cancel.disabled = false;
          ok.textContent = 'Try again';
          msg.textContent = /403|permission/i.test(e.message)
            ? `Immich refused: your API key can’t delete assets. Create a key with the “asset.delete” permission (or all permissions) in Immich and paste it in Settings. (${e.message})`
            : `Couldn’t delete everything (${done} of ${ids2.length} done): ${e.message}`;
        }
      };
      document.getElementById('overlay-root').append(modal);
    }
  }

  function finished(n, force, bytes, stats) {
    dead = true;
    setBig(false);
    root.replaceChildren(h('div', { class: 'cu-done' },
      h('div', { class: 'cu-check', html: icon('heart', 34) }),
      bytes ? h('div', { class: 'cu-freed' }, h('b', {}, fmtBytes(bytes)), h('span', {}, force ? 'freed on your server' : 'cleared out of your library')) : null,
      h('h2', {}, `${plural(n, 'item')} ${force ? 'deleted' : 'moved to the trash'}`),
      h('p', {}, force ? 'They’re gone from your server.' : 'They’re in Immich’s trash now — the disk space comes back when the trash is emptied, and you can restore them until then.'),
      stats ? h('div', { class: 'cu-total' }, `All-time with Clean Up: ${fmtBytes(stats.bytes)} · ${stats.items.toLocaleString()} items · ${plural(stats.runs, 'clean-up')}`) : null,
      h('a', { class: 'btn primary', href: '#/cleanup', onclick: () => setTimeout(() => location.reload(), 0) }, 'Back to months')));
  }

  // ---------- keyboard ----------
  const onKey = (e) => {
    if (dead || !root.isConnected) return;
    if (e.target.matches?.('input, textarea, select')) return;
    if (!root.querySelector('.cu-stage')) return;
    if (e.key === 'ArrowLeft') decide('del');
    else if (e.key === 'ArrowRight') decide('keep');
    else if (e.key.toLowerCase() === 'z' || e.key === 'Backspace') undo();
    else if (e.key === ',' || e.key === '.') { const v = stage.querySelector('.cu-card.d0 video'); if (v?.seekBy) v.seekBy(e.key === ',' ? -5 : 5); }
    else if (e.key === ' ') { const v = stage.querySelector('.cu-card.d0 video'); if (v?.togglePlay) { e.preventDefault(); v.togglePlay(); } }
    else if (e.key === ']') { const n = dayIndexOf(Math.min(idx, assets.length - 1)); if (n >= 0 && n < days.length - 1) jumpTo(days[n + 1].start); }
    else if (e.key === '[') { const n = dayIndexOf(Math.min(idx, assets.length - 1)); if (n >= 0) jumpTo(idx > days[n].start ? days[n].start : (n > 0 ? days[n - 1].start : 0)); }
    else if (e.key.toLowerCase() === 'f') setBig(!big);
    else if (e.key === 'Escape' && (z.s > 1.01 || big)) { if (z.s > 1.01) { z.s = 1; clampPan(); applyZoom(true); } else setBig(false); }
    else if (e.key === '+' || e.key === '=') { const r = zoomCard?.getBoundingClientRect(); if (r) zoomAt(r.left + r.width / 2, r.top + r.height / 2, z.s * 1.4, true); }
    else if (e.key === '-') { const r = zoomCard?.getBoundingClientRect(); if (r) zoomAt(r.left + r.width / 2, r.top + r.height / 2, z.s / 1.4, true); }
    else if (e.key === '0') { z.s = 1; clampPan(); applyZoom(true); }
  };
  document.addEventListener('keydown', onKey);

  if (idx >= assets.length) review(); else swipeScreen();
  return { title: 'Clean Up', back: '#/cleanup', destroy: () => { dead = true; setBig(false); document.removeEventListener('keydown', onKey); releaseVideos(root); } };
}
