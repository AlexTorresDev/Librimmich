import { h, icon, fmtDateTime, fmtDay, assetDate, placeOf, toast, releaseVideos, t } from './util.js';
import { thumbUrl, originalUrl, videoUrl, personUrl, assetDetail, isVideo, isLivePhoto, videoKind, kindLabel } from './api.js';
import { startSlideshow } from './slideshow.js';
import { addBaseLayer, pinIcon } from './maputil.js';

let current = null;
let onProgress = null;
window.bridge.onDownloadProgress((p) => onProgress?.(p));
const INFO_KEY = 'librimmich.viewerInfo';
const LIVE_KEY = 'librimmich.live';
const livePref = () => { try { return localStorage.getItem(LIVE_KEY) !== '0'; } catch { return true; } };
// AirPlay (Safari on an iPhone, iPad or Mac; only the web app can hand out links that a TV can open).
// With a TV in reach a video plays as it was shot, so HDR and Dolby Vision get there. (Swapping the original in only once it is on
// the TV doesn't work while mirroring the screen: the phone hands over the address it has, without a word.) Elsewhere, on mobile
// data say, it plays Immich's lighter copy.
const canAirPlay = () => !!window.bridge.castLinks && 'webkitShowPlaybackTargetPicker' in HTMLVideoElement.prototype;
let tvNear = null; // whether the phone sees something to AirPlay to; null until it has said
const castMemo = new Map(); // asset id -> { t, links }
function castLinks(a) {
  const hit = castMemo.get(a.id);
  if (hit && Date.now() - hit.t < 6 * 3600e3) return hit.links;
  const links = window.bridge.castLinks(a.id, a.originalFileName);
  castMemo.set(a.id, { t: Date.now(), links });
  links.then((l) => { if (!l) castMemo.delete(a.id); });
  if (castMemo.size > 200) castMemo.delete(castMemo.keys().next().value);
  return links;
}
// on a narrow screen the details cover the photo, so there they never open by themselves
const infoPref = () => { if (window.innerWidth < 900) return false; try { return localStorage.getItem(INFO_KEY) !== '0'; } catch { return true; } };
/** A phone, held either way: the photo has the whole screen, like in Apple's Photos. */
const isPhone = () => { const c = document.documentElement.classList; return c.contains('web') && c.contains('touch') && Math.min(window.innerWidth, window.innerHeight) < 600; };

export function openViewer(list, index) {
  if (current) current.close();
  if (list.some((x) => x.deleted)) { const cur = list[index]; list = list.filter((x) => !x.deleted); index = Math.max(0, list.indexOf(cur)); } // deleted in bulk-select
  const root = document.getElementById('overlay-root');
  let i = index;
  const phone = isPhone();
  let showInfo = !phone && infoPref();
  let miniMap = null;

  // zoom state
  let z = { s: 1, x: 0, y: 0 };
  let zoomEl = null, hiImg = null, origTried = false, origImg = null, origTimer = 0;

  const stage = h('div', { class: 'v-stage' });
  const info = h('aside', { class: 'v-info' });
  const counter = h('div', { class: 'v-count' });
  const hdrMark = h('span', { class: 'v-hdr', style: { display: 'none' } });
  const zoomLabel = h('span', { class: 'v-zoomlabel' });
  let liveOn = livePref();
  let liveVid = null, liveStartedFor = null;
  const liveBtn = h('button', { class: 'v-live', style: { display: 'none' }, onclick: () => toggleLive() });
  const editBtn = h('button', { class: 'icon-btn', title: 'Edit this photo', html: icon('edit'), onclick: () => { const a = list[i]; close(); location.hash = `#/studio/photo/${a.id}`; } });
  const airBtn = h('button', { class: 'icon-btn v-air', title: 'Play on AirPlay', style: { display: 'none' }, html: icon('airplay'), onclick: () => { try { stage.querySelector('video.v-video')?.webkitShowPlaybackTargetPicker(); } catch { /* no picker here */ } } });
  const dlBtn = h('button', { class: 'icon-btn v-dl', title: 'Download original (D)', html: icon('download'), onclick: () => download() });
  const shuffleBtn = h('button', { class: 'icon-btn', title: 'Shuffle slideshow', html: icon('shuffle'), onclick: () => { close(); startSlideshow({ title: 'Slideshow', assets: list }); } });
  const infoBtn = h('button', { class: 'icon-btn v-infobtn', title: 'Info (I)', html: icon('info'), onclick: () => toggleInfo() });
  const title = h('div', { class: 'v-title' });
  const el = h('div', { class: 'viewer' + (showInfo ? ' with-info' : '') + (phone ? ' phone' : '') },
    ...(phone ? [
      h('div', { class: 'v-top' },
        h('div', { class: 'v-left' }, h('button', { class: 'icon-btn v-close', title: 'Close', html: icon('back', 24), onclick: () => close() })),
        title,
        h('div', { class: 'v-right' }, hdrMark, liveBtn)),
      h('div', { class: 'v-bar' }, dlBtn, editBtn, airBtn, shuffleBtn, infoBtn),
    ] : [
      h('div', { class: 'v-top' },
        // Close lives on the left so it can't be mistaken for (or sit next to) the Windows close button.
        h('div', { class: 'v-left' },
          h('button', { class: 'icon-btn v-close', title: 'Close (Esc)', html: icon('close'), onclick: () => close() }),
          counter, hdrMark),
        h('div', { class: 'v-actions' },
          zoomLabel,
          liveBtn,
          editBtn,
          airBtn,
          dlBtn,
          shuffleBtn,
          h('button', { class: 'icon-btn', title: 'Full screen (F)', html: icon('expand'), onclick: () => window.bridge.setFullscreen() }),
          infoBtn)),
      h('button', { class: 'v-nav v-prev', html: icon('back', 28), onclick: () => go(-1) }),
      h('button', { class: 'v-nav v-next', html: icon('back', 28), onclick: () => go(1) }),
    ]),
    stage, info);

  function toggleInfo() {
    showInfo = !showInfo;
    if (!phone) try { localStorage.setItem(INFO_KEY, showInfo ? '1' : '0'); } catch { /* ignore */ }
    if (phone) { resetZoom(true); if (showInfo) { info.scrollTop = 0; el.classList.remove('bare'); } }
    el.classList.toggle('with-info', showInfo);
    setTimeout(() => miniMap?.invalidateSize(), 300);
  }

  // ---------- Live Photos ----------
  // A Live Photo is a still plus a short motion clip. With Live on, the clip plays once over the still; off, you just see the still.
  function stopLive() {
    if (liveVid) { releaseVideos(liveVid.parentNode); liveVid.remove(); liveVid = null; }
    liveStartedFor = null;
  }
  function playLive(a) {
    if (!zoomEl || !a.livePhotoVideoId) return;
    stopLive();
    const vid = h('video', { class: 'v-img v-livevid', src: videoUrl(a.livePhotoVideoId), playsinline: true });
    vid.addEventListener('playing', () => vid.classList.add('ready'));
    vid.addEventListener('ended', () => { vid.classList.remove('ready'); setTimeout(() => { if (liveVid === vid) { vid.remove(); liveVid = null; } }, 350); });
    vid.addEventListener('error', () => { if (liveVid === vid) { vid.remove(); liveVid = null; } });
    zoomEl.append(vid);
    liveVid = vid;
    liveStartedFor = a.id;
    vid.play().catch(() => { vid.muted = true; vid.play().catch(() => {}); }); // autoplay with sound can be refused; fall back to muted
  }
  // Keep the Live button and playback in step with the photo on screen.
  function syncLive(a) {
    const live = isLivePhoto(a);
    liveBtn.style.display = live ? '' : 'none';
    if (phone) { // the still is what you came for; the motion plays while you hold the photo, or once for a tap on LIVE
      liveBtn.classList.remove('on');
      liveBtn.innerHTML = `${icon('live', 15)}<span>${t('Live Photo')}</span>`;
      if (!live) stopLive();
      return;
    }
    liveBtn.classList.toggle('on', liveOn);
    liveBtn.innerHTML = `${icon('live', 15)}<span>${t(liveOn ? 'Live Photo' : 'Live Photo off')}</span>`;
    liveBtn.title = t(liveOn ? 'Live Photo is on – click to show the still only (L)' : 'Live Photo is off – click to play the motion (L)');
    if (!live || !liveOn) { stopLive(); return; }
    if (liveStartedFor !== a.id && hiImg?.classList.contains('ready')) playLive(a);
  }
  function toggleLive() {
    if (phone) { playLive(list[i]); return; }
    liveOn = !liveOn;
    try { localStorage.setItem(LIVE_KEY, liveOn ? '1' : '0'); } catch { /* ignore */ }
    liveStartedFor = null;
    syncLive(list[i]);
  }

  // ---------- download original ----------
  let downloading = false;
  async function download() {
    if (downloading) return;
    const a = list[i];
    if (!a) return;
    downloading = true;
    dlBtn.disabled = true;
    const name = a.originalFileName || `${a.id}${isVideo(a) ? '.mp4' : '.jpg'}`;
    onProgress = (p) => { if (p.id === a.id && p.total) dlBtn.innerHTML = `<span class="dl-pct">${Math.round(p.got / p.total * 100)}%</span>`; };
    try {
      const path = await window.bridge.downloadOriginal(a.id, name);
      if (path) { toast(t(`Saved original — ${path}`)); window.bridge.reveal(path); }
    } catch (e) { toast(t(`Download failed: ${e.message}`)); }
    finally { downloading = false; dlBtn.disabled = false; dlBtn.innerHTML = icon('download'); onProgress = null; }
  }

  // ---------- zoom & pan ----------
  function applyZoom(animate) {
    if (!zoomEl) return;
    zoomEl.style.transition = animate ? `transform .22s cubic-bezier(.2,.7,.2,1)${phone ? ', height .34s cubic-bezier(.2,.8,.2,1)' : ''}` : 'none';
    zoomEl.style.transform = `translate(${z.x}px, ${z.y}px) scale(${z.s})`;
    zoomEl.classList.toggle('zoomed', z.s > 1.001);
    zoomLabel.textContent = z.s > 1.001 ? `${Math.round(z.s * 100)}%` : '';
    if (z.s > 1.6) loadOriginal();
  }

  function clampPan() {
    const r = stage.getBoundingClientRect();
    const mx = Math.max(0, (r.width * z.s - r.width) / 2 + 60), my = Math.max(0, (r.height * z.s - r.height) / 2 + 60);
    z.x = Math.min(mx, Math.max(-mx, z.x));
    z.y = Math.min(my, Math.max(-my, z.y));
    if (z.s <= 1.001) { z.x = 0; z.y = 0; }
  }

  function zoomAt(clientX, clientY, next, animate = false) {
    const r = stage.getBoundingClientRect();
    const px = clientX - (r.left + r.width / 2), py = clientY - (r.top + r.height / 2);
    next = Math.min(8, Math.max(1, next));
    const k = next / z.s;
    z = { s: next, x: px - (px - z.x) * k, y: py - (py - z.y) * k };
    clampPan();
    applyZoom(animate);
  }

  const resetZoom = (animate) => { z = { s: 1, x: 0, y: 0 }; applyZoom(animate); };

  // The original itself on top of the 1440px preview: once you zoom in, and on a phone straight away. A browser that can't show the
  // format (HEIC outside Safari, RAW) gets Immich's full-size copy if it has one, and otherwise keeps the preview.
  async function loadOriginal() {
    const a = list[i], box = zoomEl;
    if (origTried || !box || isVideo(a)) return;
    origTried = true;
    for (const url of [originalUrl(a.id), thumbUrl(a.id, 'fullsize')]) {
      const o = new Image();
      origImg = o;
      o.src = url;
      try { await o.decode(); } catch { if (origImg !== o) return; continue; }
      if (origImg !== o || zoomEl !== box || list[i] !== a) return;
      if (o.naturalWidth * o.naturalHeight < (hiImg?.naturalWidth || 0) * (hiImg?.naturalHeight || 0)) continue;
      o.className = 'v-img v-orig'; o.draggable = false;
      box.insertBefore(o, liveVid && liveVid.parentNode === box ? liveVid : null);
      return;
    }
  }
  function dropOriginal() {
    clearTimeout(origTimer);
    if (origImg && !origImg.isConnected) origImg.removeAttribute('src'); // still on its way: stop fetching it
    origImg = null; origTried = false;
  }

  stage.addEventListener('wheel', (ev) => {
    if (isVideo(list[i] || {})) return;
    ev.preventDefault();
    zoomAt(ev.clientX, ev.clientY, z.s * Math.exp(-ev.deltaY * 0.0018));
  }, { passive: false });

  let drag = null;
  stage.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || z.s <= 1.001 || ev.target.closest('video')) return;
    drag = { x: ev.clientX - z.x, y: ev.clientY - z.y };
    stage.setPointerCapture(ev.pointerId);
    stage.classList.add('panning');
  });
  stage.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    z.x = ev.clientX - drag.x; z.y = ev.clientY - drag.y;
    clampPan(); applyZoom(false);
  });
  const endDrag = () => { drag = null; stage.classList.remove('panning'); };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.addEventListener('dblclick', (ev) => {
    if (phone) return; // taps are told apart below
    if (isVideo(list[i] || {}) || ev.target.closest('video')) return;
    if (z.s > 1.001) resetZoom(true); else zoomAt(ev.clientX, ev.clientY, 2.6, true);
  });

  // ---------- rendering ----------
  async function render() {
    const a = list[i];
    counter.textContent = t(`${i + 1} of ${list.length}`);
    stage.replaceChildren();
    stopLive();
    releaseVideos(stage); // the previous item's video must stop downloading, not just disappear
    dropOriginal();
    zoomEl = null; hiImg = null;
    resetZoom(false);
    setTitle(a);
    if (!a.type) {
      try { Object.assign(a, await assetDetail(a.id)); } catch { /* keep going with what we have */ }
      if (list[i] !== a) return;
    }
    if (isVideo(a)) {
      el.classList.remove('bare'); // a tap there belongs to the video's own buttons
      const vid = h('video', { ...(canAirPlay() ? {} : { src: videoUrl(a.id) }), controls: true, autoplay: true, class: 'v-video', 'x-webkit-airplay': 'allow' });
      let retried = false, links = null;
      if (canAirPlay()) airPlayable(a, vid).then((l) => { links = l; });
      vid.addEventListener('error', () => {
        if (!vid.getAttribute('src')) return; // let go of on purpose
        if (!retried) { retried = true; vid.dataset.failed = '1'; vid.src = (links && vid.src !== new URL(links.video, location.href).href) ? links.video : originalUrl(a.id); vid.play().catch(() => {}); return; } // that one can't play here – try the other (the original file, or Immich's converted copy)
        if (list[i] === a) videoFailed(a, vid);
      });
      stage.append(vid);
    } else {
      const lo = h('img', { src: thumbUrl(a.id, 'thumbnail'), class: 'v-img v-lo', draggable: 'false' });
      const hi = h('img', { src: thumbUrl(a.id, 'preview'), class: 'v-img v-hi', draggable: 'false', onload: () => { hi.classList.add('ready'); setTimeout(() => lo.remove(), 300); syncLive(a); } });
      hiImg = hi;
      zoomEl = h('div', { class: 'v-zoom' }, lo, hi);
      stage.append(zoomEl);
      if (phone) origTimer = setTimeout(loadOriginal, 250); // not for the ones swiped past
    }
    for (const n of [list[i + 1], list[i - 1]]) if (n && !isVideo(n)) new Image().src = thumbUrl(n.id, 'preview');
    renderInfo(a);
    syncLive(a);
    editBtn.style.display = isVideo(a) ? 'none' : '';
    hdrMark.style.display = 'none';
    if (isVideo(a)) videoKind(a.id).then((k) => {
      a._kind = k;
      if (list[i] !== a) return;
      hdrMark.textContent = kindLabel(k);
      hdrMark.style.display = kindLabel(k) ? '' : 'none';
      renderInfo(a);
    });
    if (!isVideo(a)) airBtn.style.display = 'none';
    // always pull full detail (people, exact coordinates) for the info panel
    assetDetail(a.id).then((d) => { Object.assign(a, d); if (list[i] === a) { renderInfo(a); syncLive(a); setTitle(a); } }).catch(() => {});
  }

  /** On a phone: where it was taken, or else the day, over the rest of it. */
  function setTitle(a) {
    if (!phone) return;
    const at = a.fileCreatedAt || a.localDateTime ? fmtDateTime(a) : '', place = placeOf(a);
    const day = at ? fmtDay(assetDate(a)) : '';
    title.replaceChildren(h('b', {}, place || day || a.originalFileName || ''), h('span', {}, place ? at : at.replace(day, '').replace(/^\s*·\s*/, '')));
  }

  // A video that can go to a TV: links that work without this phone's sign-in, the original's when there is a TV.
  async function airPlayable(a, vid) {
    const links = await castLinks(a);
    if (list[i] !== a || !vid.isConnected) return links;
    if (!links) { vid.src = videoUrl(a.id); return null; }
    let now = null;
    const use = (kind) => {
      if (now === kind || !vid.isConnected || vid.dataset.failed) return;
      const at = vid.currentTime, go = now === null || !vid.paused;
      now = kind;
      vid.src = links[kind];
      if (at > 0.4) vid.addEventListener('loadedmetadata', () => { try { vid.currentTime = at; } catch { /* from the start, then */ } }, { once: true });
      if (go) vid.play().catch(() => { /* needs a tap, like any video here */ });
    };
    vid.addEventListener('webkitplaybacktargetavailabilitychanged', (ev) => {
      tvNear = ev.availability === 'available';
      if (list[i] === a) airBtn.style.display = tvNear ? '' : 'none';
      if (tvNear) use('original'); else if (now === null) use('video');
    });
    if (tvNear !== null) use(tvNear ? 'original' : 'video');
    else setTimeout(() => { if (now === null) use('video'); }, 800);
    for (const n of [list[i + 1], list[i - 1]]) if (n && isVideo(n)) castLinks(n); // so the next swipe doesn't wait
    return links;
  }

  // Tell the user why a video won't play and give them a way to watch it anyway.
  async function videoFailed(a, vid) {
    const code = vid.error ? (vid.error.message || t(`Error code ${vid.error.code}`)) : '';
    let reason = 'This video’s format can’t be played by the built-in player. That’s common for iPhone (HEVC / H.265) videos.';
    try {
      const r = await fetch(originalUrl(a.id), { headers: { Range: 'bytes=0-0' } });
      if (!r.ok) reason = `Your server answered ${r.status} ${r.statusText || ''} when asked for the video.`;
    } catch (e) { reason = `The video couldn’t be reached: ${e.message}`; }
    const name = a.originalFileName || `${a.id}.mp4`;
    const open = h('button', { class: 'btn primary', onclick: async () => {
      open.disabled = true; open.textContent = t('Opening…');
      try { await window.bridge.openOriginal(a.id, name); } catch (e) { toast(t(`Couldn’t open it: ${e.message}`)); }
      open.disabled = false; open.textContent = t('Open in your video player');
    } }, 'Open in your video player');
    const card = h('div', { class: 'v-videoerr' },
      h('h3', {}, 'This video can’t play here'),
      h('p', {}, t(reason)),
      code ? h('small', {}, code) : null,
      h('div', { class: 'row-btns' }, open, h('button', { class: 'btn', onclick: () => download() }, 'Download original')));
    if (list[i] === a) vid.replaceWith(card);
  }

  function renderInfo(a) {
    miniMap?.remove(); miniMap = null;
    const e = a.exifInfo || {};
    const row = (k, v) => v ? h('div', { class: 'v-row' }, h('span', {}, k), h('b', {}, v)) : null;
    const people = (a.people || []);
    const hasGeo = e.latitude != null && e.longitude != null;
    const mapEl = hasGeo ? h('div', { class: 'v-map' }) : null;

    info.replaceChildren(...[
      h('h3', {}, a.originalFileName || 'Photo'),
      people.length ? h('div', { class: 'v-sec' }, h('span', { class: 'v-sec-h' }, 'People'),
        h('div', { class: 'v-faces' }, people.map((p) => h('a', { class: 'v-face', href: `#/people/${p.id}`, title: p.name || 'Unnamed', onclick: () => close() },
          h('img', { src: personUrl(p.id), alt: '', draggable: 'false' }),
          h('span', {}, p.name || 'Unnamed'))))) : null,
      row('Taken', a.fileCreatedAt ? fmtDateTime(a) : ''),
      hasGeo || placeOf(a) ? h('div', { class: 'v-sec' }, h('span', { class: 'v-sec-h' }, 'Location'),
        placeOf(a) ? h('div', { class: 'v-place' }, [e.city, e.state, e.country].filter(Boolean).join(', ')) : null,
        mapEl,
        hasGeo ? h('a', { class: 'v-link', href: `https://www.openstreetmap.org/?mlat=${e.latitude}&mlon=${e.longitude}#map=16/${e.latitude}/${e.longitude}`, target: '_blank' }, `${Number(e.latitude).toFixed(5)}, ${Number(e.longitude).toFixed(5)} ↗`) : null) : null,
      row('Camera', [e.make, e.model].filter(Boolean).join(' ')),
      row('Lens', e.lensModel),
      row('Exposure', [e.fNumber && `ƒ/${e.fNumber}`, e.exposureTime && `${e.exposureTime}s`, e.iso && `ISO ${e.iso}`, e.focalLength && `${e.focalLength}mm`].filter(Boolean).join('  ')),
      row('Picture', isVideo(a) && a._kind ? { dv: 'Dolby Vision', hlg: 'HDR (HLG)', hdr10: 'HDR10', sdr: 'SDR' }[a._kind] : ''),
      row('Size', e.exifImageWidth ? `${e.exifImageWidth} × ${e.exifImageHeight}` : ''),
      e.description ? h('p', { class: 'v-desc' }, e.description) : null].filter(Boolean));

    if (mapEl && typeof L !== 'undefined') {
      try {
        miniMap = L.map(mapEl, { zoomControl: true, attributionControl: false, scrollWheelZoom: false, minZoom: 2, maxZoom: 18 }).setView([e.latitude, e.longitude], 14);
        addBaseLayer(miniMap);
        L.marker([e.latitude, e.longitude], { icon: pinIcon(), interactive: false }).addTo(miniMap);
        setTimeout(() => miniMap?.invalidateSize(), 320);
      } catch { /* map is a nicety */ }
    }
  }

  function go(d) {
    const n = i + d;
    if (n < 0 || n >= list.length) return;
    i = n;
    render();
  }

  function onKey(ev) {
    if (ev.key === 'Escape') { if (z.s > 1.001) resetZoom(true); else close(); }
    else if (ev.key === 'ArrowRight') go(1);
    else if (ev.key === 'ArrowLeft') go(-1);
    else if (ev.key.toLowerCase() === 'i') toggleInfo();
    else if (ev.key.toLowerCase() === 'd') download();
    else if (ev.key.toLowerCase() === 'l' && isLivePhoto(list[i])) toggleLive();
    else if (ev.key.toLowerCase() === 'f') window.bridge.setFullscreen();
    else if (ev.key === '+' || ev.key === '=') { const r = stage.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, z.s * 1.4, true); }
    else if (ev.key === '-') { const r = stage.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, z.s / 1.4, true); }
    else if (ev.key === '0') resetZoom(true);
  }

  function close() {
    document.removeEventListener('keydown', onKey);
    clearTimeout(tapTimer); clearTimeout(holdTimer);
    dropOriginal();
    releaseVideos(el);
    miniMap?.remove(); miniMap = null;
    el.classList.add('closing');
    setTimeout(() => el.remove(), 180);
    if (current && current.el === el) current = null;
  }

  // ---------- swipe: left / right for the next or previous photo, down to close ----------
  // Works with a finger, a pen, or a mouse dragged far enough; the photo follows along and springs back if let go early.
  let sw = null, swiped = false;
  const moving = () => stage.firstElementChild;
  stage.addEventListener('pointerdown', (ev) => {
    if (z.s > 1.001 || (ev.pointerType === 'mouse' && ev.button !== 0) || ev.target.closest('button, a')) return;
    const vid = ev.target.closest('video');
    if (vid && ev.clientY > vid.getBoundingClientRect().bottom - 72) return; // the play bar and seek slider: leave those to the video
    if (sw) { sw = null; return; } // a second finger: not a swipe
    sw = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, t: performance.now(), dx: 0, dy: 0, axis: null };
  });
  stage.addEventListener('pointermove', (ev) => {
    if (!sw || ev.pointerId !== sw.id || z.s > 1.001) return;
    sw.dx = ev.clientX - sw.x; sw.dy = ev.clientY - sw.y;
    if (!sw.axis) {
      if (Math.hypot(sw.dx, sw.dy) < 12) return;
      sw.axis = Math.abs(sw.dx) > Math.abs(sw.dy) ? 'x' : sw.dy > 0 ? 'y' : phone ? 'up' : null;
      if (!sw.axis) { sw = null; return; } // an upward drag is a gesture on a phone only
      try { stage.setPointerCapture(sw.id); } catch { /* pointer already gone */ }
    }
    const m = moving(); if (!m || sw.axis === 'up' || (sw.axis === 'y' && phone && showInfo)) return; // those two move the details, not the photo
    m.style.transition = 'none';
    if (sw.axis === 'x') {
      const edge = (sw.dx > 0 && i === 0) || (sw.dx < 0 && i === list.length - 1);
      m.style.translate = `${edge ? sw.dx * 0.3 : sw.dx}px 0`; // resist at the first and last photo
    } else {
      const k = Math.max(0, sw.dy);
      m.style.translate = `${sw.dx * 0.5}px ${k}px`; m.style.scale = String(Math.max(0.7, 1 - k / 900));
      el.style.setProperty('--v-fade', String(Math.max(0.25, 1 - k / 400)));
    }
  });
  const endSwipe = (ev) => {
    if (!sw || ev.pointerId !== sw.id) return;
    const { dx, dy, axis, t } = sw; sw = null;
    if (!axis) return;
    swiped = true; setTimeout(() => { swiped = false; }, 50); // so the release doesn't count as a click
    const m = moving(), w = stage.clientWidth || 1, speed = (axis === 'x' ? Math.abs(dx) : dy) / Math.max(1, performance.now() - t);
    const spring = () => { if (!m) return; m.style.transition = 'translate .25s cubic-bezier(.2,.8,.2,1), scale .25s'; m.style.translate = '0 0'; m.style.scale = '1'; el.style.setProperty('--v-fade', '1'); };
    if (axis === 'up') { if (dy < -40 && !showInfo) toggleInfo(); return; }
    if (axis === 'y' && phone && showInfo) { if (dy > 40) toggleInfo(); return; }
    if (axis === 'y') { if (dy > 110 || (dy > 40 && speed > 0.6)) close(); else spring(); return; }
    const d = dx < 0 ? 1 : -1, n = i + d;
    if (n < 0 || n >= list.length || !(Math.abs(dx) > w * 0.2 || (Math.abs(dx) > 40 && speed > 0.5))) { spring(); return; }
    if (m) { m.style.transition = 'translate .18s ease-in, opacity .18s'; m.style.translate = `${-d * w}px 0`; m.style.opacity = '0'; }
    setTimeout(() => { go(d); requestAnimationFrame(() => slideIn(d)); }, 170);
  };
  /** The new photo glides in from the side the swipe came from. */
  function slideIn(d) {
    const m = moving(); if (!m) return;
    m.style.transition = 'none'; m.style.translate = `${d * 70}px 0`; m.style.opacity = '0';
    requestAnimationFrame(() => { m.style.transition = 'translate .28s cubic-bezier(.2,.8,.2,1), opacity .2s'; m.style.translate = '0 0'; m.style.opacity = '1'; });
  }
  stage.addEventListener('pointerup', endSwipe);
  stage.addEventListener('pointercancel', (ev) => { if (sw && ev.pointerId === sw.id) { sw = null; const m = moving(); if (m) { m.style.translate = '0 0'; m.style.scale = '1'; } el.style.setProperty('--v-fade', '1'); } });

  // ---------- fingers: pinch to zoom; on a phone a tap hides the buttons, two taps zoom, holding plays a Live Photo ----------
  const fingers = new Map();
  let pinch = null, tap = null, lastTap = null, tapTimer = 0, holdTimer = 0;
  const span = () => { const [p, q] = [...fingers.values()]; return { d: Math.hypot(p.x - q.x, p.y - q.y) || 1, x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }; };
  stage.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType !== 'touch' || isVideo(list[i] || {}) || ev.target.closest('button, a')) return;
    fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    clearTimeout(holdTimer);
    if (fingers.size === 2) {
      tap = null; sw = null; drag = null;
      const m = moving(); if (m) { m.style.translate = '0 0'; m.style.scale = '1'; }
      el.style.setProperty('--v-fade', '1');
      pinch = span();
      loadOriginal();
    } else if (fingers.size === 1 && phone) {
      tap = { x: ev.clientX, y: ev.clientY, t: performance.now() };
      const a = list[i];
      if (a.livePhotoVideoId && z.s <= 1.001) holdTimer = setTimeout(() => { tap = null; sw = null; playLive(a); }, 320);
    }
  });
  stage.addEventListener('pointermove', (ev) => {
    if (!fingers.has(ev.pointerId)) return;
    fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (tap && Math.hypot(ev.clientX - tap.x, ev.clientY - tap.y) > 10) { tap = null; clearTimeout(holdTimer); }
    if (!pinch || fingers.size !== 2) return;
    const n = span();
    z.x += n.x - pinch.x; z.y += n.y - pinch.y; // the photo follows the two fingers as well as their distance
    zoomAt(n.x, n.y, z.s * n.d / pinch.d);
    pinch = n;
  });
  const liftFinger = (ev) => {
    if (!fingers.delete(ev.pointerId)) return;
    clearTimeout(holdTimer);
    if (phone && liveVid) { const v = liveVid; v.classList.remove('ready'); setTimeout(() => { if (liveVid === v) stopLive(); }, 300); }
    if (pinch) {
      pinch = null;
      const [f] = fingers.values();
      if (z.s <= 1.02) resetZoom(true); else if (f) drag = { x: f.x - z.x, y: f.y - z.y }; // the finger that stays goes on moving it
      return;
    }
    const was = tap; tap = null;
    if (!was || ev.type !== 'pointerup' || performance.now() - was.t > 300) return;
    const now = performance.now();
    if (lastTap && now - lastTap.t < 300 && Math.hypot(was.x - lastTap.x, was.y - lastTap.y) < 40) {
      lastTap = null; clearTimeout(tapTimer);
      if (z.s > 1.001) resetZoom(true); else if (!showInfo) zoomAt(was.x, was.y, 2.6, true);
      return;
    }
    lastTap = { x: was.x, y: was.y, t: now };
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { if (showInfo) toggleInfo(); else el.classList.toggle('bare'); }, 280);
  };
  stage.addEventListener('pointerup', liftFinger);
  stage.addEventListener('pointercancel', liftFinger);
  if (phone) { // the details go away the way they came: pulled down
    let from = null;
    info.addEventListener('touchstart', (ev) => { from = ev.touches.length === 1 && info.scrollTop <= 0 && !ev.target.closest('.v-map') ? ev.touches[0].clientY : null; }, { passive: true });
    info.addEventListener('touchend', (ev) => { if (from != null && ev.changedTouches[0].clientY - from > 60 && showInfo) toggleInfo(); from = null; }, { passive: true });
  }

  document.addEventListener('keydown', onKey);
  stage.addEventListener('click', (ev) => { if (phone) return; if (!swiped && ev.target === stage && z.s <= 1.001) close(); });
  root.append(el);
  requestAnimationFrame(() => el.classList.add('open'));
  current = { el, close };
  render();
}
