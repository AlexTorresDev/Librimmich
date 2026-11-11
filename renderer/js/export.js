import { h, icon, fmtDay, assetDate, placeOf } from './util.js';
import { thumbUrl, spreadPick, isVideo } from './api.js';
import { createCapturedAmbient, createCapturedTracks } from './music.js';

let W = 1920, H = 1080;
const FPS = 30;
const TITLE_S = 3.2, PHOTO_S = 3.6, FADE_S = 0.9, END_S = 2.2;

function pickMime() {
  const tries = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  return tries.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

async function loadBitmap(a) {
  const res = await fetch(thumbUrl(a.id, 'preview'));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return createImageBitmap(await res.blob());
}

// A tiny pre-blurred copy used as the soft backdrop behind each photo (cheap to draw every frame).
function blurred(bmp) {
  const c = document.createElement('canvas');
  const pw = W > H ? 48 : 27, ph = W > H ? 27 : 48;
  c.width = pw; c.height = ph;
  const x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, 0, 0, pw, ph);
  return c;
}

/**
 * Records a title card + up to 36 photos of a memory (Ken Burns, crossfades, captions) and an
 * ambient soundtrack into a video file. MediaRecorder works in real time, so a 30-photo memory takes ~2 minutes.
 */
export async function exportMemory({ title, subtitle, assets, maxSeconds = 120, keepOrder = false, portrait = false, music = null }) {
  if (!window.MediaRecorder) throw new Error('Video recording isn’t available in this app.');
  W = portrait ? 1080 : 1920; H = portrait ? 1920 : 1080;
  // Cap the video at maxSeconds (default 2 minutes): title card + N photos + end card.
  const maxPhotos = Math.max(1, Math.floor((maxSeconds - TITLE_S - END_S) / PHOTO_S));
  const photos = assets.filter((a) => !isVideo(a));
  const imgs = keepOrder
    ? photos.slice(0, maxPhotos) // the order the slideshow is playing in
    : spreadPick(photos, Math.min(maxPhotos, photos.length)).sort((a, b) => assetDate(a) - assetDate(b));
  if (!imgs.length) throw new Error('This memory has no photos to export.');

  const bar = h('div', { class: 'xp-bar' }, h('i'));
  const status = h('div', { class: 'xp-status' }, 'Preparing…');
  const cancelBtn = h('button', { class: 'btn', onclick: () => { cancelled = true; } }, 'Cancel');
  const modal = h('div', { class: 'modal' }, h('div', { class: 'modal-card' },
    h('h2', {}, 'Exporting video'),
    h('p', { class: 'lead' }, `“${title}” · ${imgs.length} photos. Keep this window open — the video is recorded in real time.`),
    bar, status, h('div', { class: 'modal-actions' }, cancelBtn)));
  document.getElementById('overlay-root').append(modal);
  let cancelled = false;
  const setProgress = (f, text) => { bar.firstChild.style.width = `${Math.round(f * 100)}%`; if (text) status.textContent = text; };

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  let ambient = null, recorder = null;

  try {
    // 1) load every photo up front so the recording never stalls
    const frames = [];
    for (let i = 0; i < imgs.length; i++) {
      if (cancelled) throw new Error('cancelled');
      setProgress(i / imgs.length * 0.15, `Loading photos… ${i + 1}/${imgs.length}`);
      try { const bmp = await loadBitmap(imgs[i]); frames.push({ a: imgs[i], bmp, bg: blurred(bmp), kb: [Math.random() < .5, (Math.random() - .5) * 40, (Math.random() - .5) * 24] }); } catch { /* skip unloadable */ }
    }
    if (!frames.length) throw new Error('Couldn’t load any photos from the server.');

    const total = TITLE_S + frames.length * PHOTO_S + END_S;
    const slideAt = (i) => TITLE_S + i * PHOTO_S;

    const drawPhoto = (f, local, alpha) => {
      const p = Math.min(1, Math.max(0, local / (PHOTO_S + FADE_S)));
      const z = f.kb[0] ? 1 + 0.08 * p : 1.08 - 0.08 * p;
      ctx.globalAlpha = alpha;
      ctx.drawImage(f.bg, 0, 0, W, H);
      ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(0, 0, W, H);
      const s = Math.min(W / f.bmp.width, H / f.bmp.height) * z;
      const w = f.bmp.width * s, hh = f.bmp.height * s;
      ctx.drawImage(f.bmp, (W - w) / 2 + f.kb[1] * p, (H - hh) / 2 + f.kb[2] * p, w, hh);
      ctx.globalAlpha = 1;
    };

    const caption = (f, local) => {
      const text = [placeOf(f.a), f.a.fileCreatedAt ? fmtDay(assetDate(f.a)) : ''].filter(Boolean).join('  ·  ');
      if (!text) return;
      const a = Math.min(1, local / 0.7, (PHOTO_S - local) / 0.6 + 0.2);
      if (a <= 0) return;
      ctx.globalAlpha = Math.min(1, a) * 0.95;
      ctx.font = '500 34px "Segoe UI Variable Display", "Segoe UI", sans-serif';
      ctx.shadowColor = 'rgba(0,0,0,.8)'; ctx.shadowBlur = 18;
      ctx.fillStyle = '#fff'; ctx.fillText(text, 70, H - 70);
      ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    };

    const drawTitle = (t) => {
      const f = frames[0];
      drawPhoto(f, t, 1);
      const a = Math.min(1, t / 0.8, (TITLE_S - t) / 0.7 + 0.15);
      ctx.fillStyle = `rgba(0,0,0,${0.55 * Math.max(0, Math.min(1, a + 0.3))})`; ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = Math.max(0, Math.min(1, a));
      ctx.textAlign = 'center'; ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 30;
      ctx.font = '700 120px "Segoe UI Variable Display", "Segoe UI", sans-serif'; ctx.fillText(title, W / 2, H / 2 + 10, W - 200);
      ctx.font = '500 42px "Segoe UI Variable Display", "Segoe UI", sans-serif'; ctx.globalAlpha *= 0.85; ctx.fillText(subtitle || '', W / 2, H / 2 + 90, W - 200);
      ctx.textAlign = 'left'; ctx.shadowBlur = 0; ctx.globalAlpha = 1;
    };

    const draw = (t) => {
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
      if (t < TITLE_S) { drawTitle(t); return; }
      const idx = Math.min(frames.length - 1, Math.floor((t - TITLE_S) / PHOTO_S));
      const local = t - slideAt(idx);
      if (idx > 0 && local < FADE_S) drawPhoto(frames[idx - 1], local + PHOTO_S, 1 - local / FADE_S);
      drawPhoto(frames[idx], local, idx > 0 ? Math.min(1, local / FADE_S) : Math.min(1, (t - TITLE_S) / 0.01 + 1));
      caption(frames[idx], local);
      if (t > total - 1.2) { ctx.fillStyle = `rgba(0,0,0,${Math.min(1, (t - (total - 1.2)) / 1.2)})`; ctx.fillRect(0, 0, W, H); }
    };

    // 2) record
    const cap = music?.length ? createCapturedTracks(music) : createCapturedAmbient();
    ambient = cap.ambient;
    const stream = canvas.captureStream(FPS);
    cap.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    const mimeType = pickMime();
    recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 9e6, audioBitsPerSecond: 160e3 });
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise((res) => { recorder.onstop = res; });

    draw(0);
    ambient.start();
    recorder.start(1000);
    const t0 = performance.now();
    await new Promise((resolve) => {
      const tick = () => {
        const t = (performance.now() - t0) / 1000;
        if (cancelled || t >= total) { resolve(); return; }
        draw(t);
        setProgress(0.15 + (t / total) * 0.83, `Recording… ${Math.floor(t)}s of ${Math.ceil(total)}s`);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    recorder.stop();
    await stopped;
    ambient.stop(); ambient = null;
    if (cancelled) throw new Error('cancelled');

    // 3) save
    setProgress(0.99, 'Saving…');
    const type = recorder.mimeType || mimeType || 'video/webm';
    const ext = type.includes('mp4') ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type });
    const safe = (title || 'Memory').replace(/[\\/:*?"<>|]+/g, ' ').trim();
    const path = await window.bridge.saveFile({ name: `${safe}.${ext}`, data: await blob.arrayBuffer(), filters: [{ name: ext === 'mp4' ? 'MP4 video' : 'WebM video', extensions: [ext] }] });
    modal.remove();
    return path ? { path, ext } : null;
  } catch (e) {
    try { recorder?.state === 'recording' && recorder.stop(); } catch { /* ignore */ }
    ambient?.stop();
    modal.remove();
    if (e.message === 'cancelled') return null;
    throw e;
  }
}
