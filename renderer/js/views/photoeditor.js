import { h, icon, toast } from '../util.js';
import { thumbUrl, originalUrl, assetDetail } from '../api.js';
import { pickAssets } from '../picker.js';

// ======================= the image pipeline (pure functions) =======================
// Order of operations: rotate/flip -> straighten -> crop -> colour adjustments + filter -> overlays (warmth, fade, vignette) -> text.

export const FILTERS = {
  none: { name: 'Original' },
  vivid: { name: 'Vivid', c: 1.12, s: 1.45, b: 1.03 },
  warm: { name: 'Warm', warm: 40, s: 1.1, c: 1.05 },
  cool: { name: 'Cool', warm: -40, s: 1.05 },
  bw: { name: 'B&W', gray: 1, c: 1.1 },
  noir: { name: 'Noir', gray: 1, c: 1.45, b: 0.9, vignette: 40 },
  sepia: { name: 'Sepia', sepia: 0.85, c: 1.05 },
  fade: { name: 'Fade', fade: 45, s: 0.85, c: 0.92 },
  dramatic: { name: 'Dramatic', c: 1.35, s: 1.2, b: 0.92, vignette: 30 },
  matte: { name: 'Matte', fade: 25, c: 1.08, s: 0.9 },
};

export const defaultEdit = () => ({
  rot: 0, flipH: false, flipV: false, angle: 0, crop: null,
  adj: { brightness: 0, contrast: 0, saturation: 0, warmth: 0, fade: 0, vignette: 0 },
  filter: 'none', texts: [],
});

const cssFilter = (e) => {
  const a = e.adj, f = FILTERS[e.filter] || {};
  const b = Math.max(0, (1 + a.brightness / 100) * (f.b || 1));
  const c = Math.max(0, (1 + a.contrast / 100) * (f.c || 1));
  const s = Math.max(0, (1 + a.saturation / 100) * (f.s || 1));
  return `brightness(${b}) contrast(${c}) saturate(${s})${f.sepia ? ` sepia(${f.sepia})` : ''}${f.gray ? ` grayscale(${f.gray})` : ''}`;
};

function overlays(ctx, ow, oh, e) {
  const f = FILTERS[e.filter] || {};
  const warm = e.adj.warmth + (f.warm || 0);
  if (warm) {
    ctx.save(); ctx.globalCompositeOperation = 'soft-light'; ctx.globalAlpha = Math.min(1, Math.abs(warm) / 100 * 0.9);
    ctx.fillStyle = warm > 0 ? '#ff9a3c' : '#3c8cff'; ctx.fillRect(0, 0, ow, oh); ctx.restore();
  }
  const fade = e.adj.fade + (f.fade || 0);
  if (fade > 0) {
    ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.globalAlpha = Math.min(1, fade / 100 * 0.35);
    ctx.fillStyle = '#c8c8d2'; ctx.fillRect(0, 0, ow, oh); ctx.restore();
  }
  const vig = e.adj.vignette + (f.vignette || 0);
  if (vig > 0) {
    const g = ctx.createRadialGradient(ow / 2, oh / 2, Math.min(ow, oh) * 0.3, ow / 2, oh / 2, Math.hypot(ow, oh) / 2);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${Math.min(0.9, vig / 100 * 0.85)})`);
    ctx.save(); ctx.fillStyle = g; ctx.fillRect(0, 0, ow, oh); ctx.restore();
  }
}

function textFont(t, oh) { return `${t.bold ? 700 : 400} ${Math.max(6, t.size * oh)}px "${t.font}", "Segoe UI", sans-serif`; }

function drawTexts(ctx, ow, oh, texts) {
  for (const t of texts) {
    if (!t.text) continue;
    const px = Math.max(6, t.size * oh), lines = t.text.split('\n');
    ctx.save();
    ctx.font = textFont(t, oh); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = t.color;
    if (t.shadow) { ctx.shadowColor = 'rgba(0,0,0,.65)'; ctx.shadowBlur = px * 0.15; ctx.shadowOffsetY = px * 0.04; }
    lines.forEach((ln, i) => ctx.fillText(ln, t.x * ow, t.y * oh + (i - (lines.length - 1) / 2) * px * 1.2));
    ctx.restore();
  }
}

/** Size of the image after rotating by 90° steps (the space the crop rectangle lives in). */
export const baseSize = (src, e) => (e.rot % 2 ? { W: src.height, H: src.width } : { W: src.width, H: src.height });

/**
 * Renders `edit` applied to `src` (ImageBitmap/canvas). `maxOut` caps the longest output side (Infinity = full size).
 * `noCrop` shows the whole straightened image (used while the crop tool is open).
 */
export function renderEdit(src, e, maxOut, { noCrop = false } = {}) {
  const { W, H } = baseSize(src, e);
  // 1) rotate in 90° steps and flip
  const c1 = document.createElement('canvas'); c1.width = W; c1.height = H;
  const x1 = c1.getContext('2d');
  x1.translate(W / 2, H / 2); x1.scale(e.flipH ? -1 : 1, e.flipV ? -1 : 1); x1.rotate(e.rot * Math.PI / 2);
  x1.drawImage(src, -src.width / 2, -src.height / 2);
  // 2) straighten: rotate a little and zoom just enough to hide the corners
  let c2 = c1;
  if (e.angle) {
    c2 = document.createElement('canvas'); c2.width = W; c2.height = H;
    const x2 = c2.getContext('2d'), th = Math.abs(e.angle) * Math.PI / 180;
    const zoom = Math.cos(th) + Math.sin(th) * Math.max(W / H, H / W);
    x2.translate(W / 2, H / 2); x2.rotate(e.angle * Math.PI / 180); x2.scale(zoom, zoom);
    x2.drawImage(c1, -W / 2, -H / 2);
  }
  // 3) crop
  const cr = !noCrop && e.crop ? e.crop : { x: 0, y: 0, w: 1, h: 1 };
  const sx = cr.x * W, sy = cr.y * H, sw = Math.max(1, cr.w * W), sh = Math.max(1, cr.h * H);
  const k = Math.min(1, maxOut / Math.max(sw, sh));
  const ow = Math.max(1, Math.round(sw * k)), oh = Math.max(1, Math.round(sh * k));
  const out = document.createElement('canvas'); out.width = ow; out.height = oh;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.filter = cssFilter(e);
  ctx.drawImage(c2, sx, sy, sw, sh, 0, 0, ow, oh);
  ctx.filter = 'none';
  overlays(ctx, ow, oh, e);
  drawTexts(ctx, ow, oh, e.texts);
  return out;
}

const ASPECTS = [['Free', null], ['Original', 'orig'], ['1:1', 1], ['4:3', 4 / 3], ['3:2', 3 / 2], ['16:9', 16 / 9], ['3:4', 3 / 4], ['2:3', 2 / 3], ['9:16', 9 / 16]];
const FONTS = ['Segoe UI', 'Georgia', 'Impact', 'Courier New', 'Comic Sans MS', 'Brush Script MT'];
const MAX_PIXELS = 40e6;

// ======================= loading =======================
async function loadImage(src) {
  let bmp, name, created, note = '';
  if (src.file) {
    bmp = await createImageBitmap(src.file); name = src.file.name; created = src.file.lastModified;
  } else {
    const d = await assetDetail(src.assetId).catch(() => ({}));
    name = d.originalFileName || `${src.assetId}.jpg`; created = d.fileCreatedAt || d.localDateTime || Date.now();
    try {
      const r = await fetch(originalUrl(src.assetId));
      if (!r.ok) throw new Error('no original');
      bmp = await createImageBitmap(await r.blob());
    } catch { // HEIC / RAW etc. can't be decoded here: edit the 1440px preview instead
      const r = await fetch(thumbUrl(src.assetId, 'preview'));
      bmp = await createImageBitmap(await r.blob());
      note = 'This file’s format can’t be opened at full resolution here, so you’re editing a 1440 px preview. The saved copy will be that size.';
    }
  }
  if (bmp.width * bmp.height > MAX_PIXELS) { // keep huge panoramas inside the browser's canvas limits
    const k = Math.sqrt(MAX_PIXELS / (bmp.width * bmp.height));
    bmp = await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * k), resizeHeight: Math.round(bmp.height * k), resizeQuality: 'high' });
    note = note || 'This photo is very large, so it was reduced to about 40 megapixels for editing.';
  }
  return { bmp, name, created, note };
}

// ======================= the view =======================
export async function photoEditorView(el, { id } = {}) {
  const root = h('div', { class: 'pe' });
  el.append(root);
  let cleanup = () => {};

  const startScreen = () => {
    root.replaceChildren(h('div', { class: 'st-start' },
      h('div', { class: 'st-badge', html: icon('edit', 30) }),
      h('h1', {}, 'Photo Editor'),
      h('p', {}, 'Crop, rotate, adjust the light and colour, add filters and text. Your original is never changed — you save a copy, or upload it to Immich as a new photo.'),
      h('div', { class: 'st-actions' },
        h('button', { class: 'btn primary', onclick: async () => { const r = await pickAssets({ title: 'Choose a photo to edit', type: 'IMAGE' }); if (r) location.hash = `#/studio/photo/${r[0].id}`; } }, 'Choose from your library'),
        h('label', { class: 'btn', html: 'Open a file from this PC' }, h('input', { type: 'file', accept: 'image/*', style: { display: 'none' }, onchange: (e) => { const f = e.target.files[0]; if (f) open({ file: f }); } })))));
  };

  async function open(src) {
    root.replaceChildren(h('div', { class: 'stream-status' }, 'Opening your photo…'));
    let img;
    try { img = await loadImage(src); } catch (e) { root.replaceChildren(h('p', { class: 'empty' }, `Couldn’t open that photo: ${e.message}`)); return; }
    cleanup();
    cleanup = editor(root, img);
  }

  if (id) await open({ assetId: id }); else startScreen();
  return { title: 'Photo Editor', back: '#/studio', destroy: () => cleanup() };
}

function editor(root, img) {
  const full = img.bmp;
  // an interactive-size copy keeps sliders smooth on big photos
  const k = Math.min(1, 1800 / Math.max(full.width, full.height));
  const work = document.createElement('canvas'); work.width = Math.round(full.width * k); work.height = Math.round(full.height * k);
  const wx = work.getContext('2d'); wx.imageSmoothingQuality = 'high'; wx.drawImage(full, 0, 0, work.width, work.height);

  let edit = defaultEdit();
  const hist = [JSON.stringify(edit)]; let hi = 0;
  let tab = 'adjust', comparing = false, selText = null, cropAspect = null;

  // ---------- history ----------
  const undoBtn = h('button', { class: 'icon-btn', title: 'Undo (Ctrl+Z)', html: icon('back', 18), onclick: () => step(-1) });
  const redoBtn = h('button', { class: 'icon-btn', title: 'Redo (Ctrl+Y)', html: icon('back', 18), style: { transform: 'scaleX(-1)' }, onclick: () => step(1) });
  function commit() {
    const s = JSON.stringify(edit);
    if (s === hist[hi]) return;
    hist.splice(hi + 1); hist.push(s); hi = hist.length - 1; if (hist.length > 80) { hist.shift(); hi--; }
    paintHistory();
  }
  function step(d) {
    const n = hi + d;
    if (n < 0 || n >= hist.length) return;
    hi = n; edit = JSON.parse(hist[hi]);
    selText = edit.texts.find((t) => t.id === selText?.id) || null;
    syncUi(); schedule(); paintHistory();
  }
  const paintHistory = () => { undoBtn.disabled = hi <= 0; redoBtn.disabled = hi >= hist.length - 1; };

  // ---------- stage ----------
  const canvas = document.createElement('canvas'); canvas.className = 'pe-canvas';
  const cropBox = h('div', { class: 'pe-crop' }, ...['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((d) => h('i', { class: `hd ${d}`, 'data-h': d })));
  const textLayer = h('div', { class: 'pe-textlayer' });
  const wrap = h('div', { class: 'pe-wrap' }, canvas, cropBox, textLayer);
  const info = h('div', { class: 'pe-info' });
  const stage = h('div', { class: 'pe-stage' }, wrap, info);

  let raf = 0;
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; redraw(); }); };
  function redraw() {
    const cropping = tab === 'crop';
    const e = comparing ? defaultEdit() : edit;
    const out = renderEdit(work, e, 1400, { noCrop: cropping || comparing });
    canvas.width = out.width; canvas.height = out.height;
    canvas.getContext('2d').drawImage(out, 0, 0);
    cropBox.style.display = cropping && !comparing ? 'block' : 'none';
    if (cropping) paintCrop();
    // final size info
    const { W, H } = baseSize(full, edit);
    const cr = edit.crop || { w: 1, h: 1 };
    info.textContent = `${Math.round(cr.w * W)} × ${Math.round(cr.h * H)} px${comparing ? ' · showing original' : ''}`;
    paintTexts();
  }

  // ---------- crop ----------
  let crop = { x: 0, y: 0, w: 1, h: 1 };
  const baseDims = () => baseSize(work, edit);
  const ratioPx = () => { const { W, H } = baseDims(); return cropAspect === 'orig' ? W / H : cropAspect; };
  function paintCrop() { Object.assign(cropBox.style, { left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }); }
  function fitAspect() { // re-fit the crop box to the chosen aspect ratio, keeping its centre and as much area as fits
    const r = ratioPx(); if (!r) return;
    const { W, H } = baseDims();
    let w = crop.w, hh = crop.h;
    const cur = (w * W) / (hh * H);
    if (cur > r) w = (hh * H * r) / W; else hh = (w * W) / r / H;
    const cx = crop.x + crop.w / 2, cy = crop.y + crop.h / 2;
    crop = { w, h: hh, x: Math.min(1 - w, Math.max(0, cx - w / 2)), y: Math.min(1 - hh, Math.max(0, cy - hh / 2)) };
  }
  let dragH = null;
  cropBox.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    cropBox.setPointerCapture(ev.pointerId);
    dragH = { h: ev.target.dataset.h || 'move', px: ev.clientX, py: ev.clientY, c: { ...crop } };
  });
  cropBox.addEventListener('pointermove', (ev) => {
    if (!dragH) return;
    const r = canvas.getBoundingClientRect();
    const dx = (ev.clientX - dragH.px) / r.width, dy = (ev.clientY - dragH.py) / r.height;
    const c = dragH.c, hd = dragH.h, MIN = 0.04;
    let x0 = c.x, y0 = c.y, x1 = c.x + c.w, y1 = c.y + c.h;
    if (hd === 'move') { const nx = Math.min(1 - c.w, Math.max(0, c.x + dx)), ny = Math.min(1 - c.h, Math.max(0, c.y + dy)); x0 = nx; y0 = ny; x1 = nx + c.w; y1 = ny + c.h; }
    else {
      if (hd.includes('w')) x0 = Math.min(x1 - MIN, Math.max(0, c.x + dx));
      if (hd.includes('e')) x1 = Math.max(x0 + MIN, Math.min(1, c.x + c.w + dx));
      if (hd.includes('n')) y0 = Math.min(y1 - MIN, Math.max(0, c.y + dy));
      if (hd.includes('s')) y1 = Math.max(y0 + MIN, Math.min(1, c.y + c.h + dy));
      const rt = ratioPx();
      if (rt) { // keep the aspect ratio: width leads for side/corner handles, height for top/bottom
        const { W, H } = baseDims();
        if (hd === 'n' || hd === 's') { let nw = ((y1 - y0) * H * rt) / W; const cx = (x0 + x1) / 2; x0 = cx - nw / 2; x1 = cx + nw / 2; }
        else { const nh = ((x1 - x0) * W) / rt / H; if (hd.includes('n')) y0 = y1 - nh; else if (hd.includes('s')) y1 = y0 + nh; else { const cy = (y0 + y1) / 2; y0 = cy - nh / 2; y1 = cy + nh / 2; } }
        if (x0 < 0 || y0 < 0 || x1 > 1 || y1 > 1) { x0 = c.x; y0 = c.y; x1 = c.x + c.w; y1 = c.y + c.h; } // would leave the photo: ignore this move
      }
    }
    crop = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    paintCrop();
  });
  const endCrop = () => { if (dragH) { dragH = null; storeCrop(); } };
  cropBox.addEventListener('pointerup', endCrop); cropBox.addEventListener('pointercancel', endCrop);
  function storeCrop() {
    const full1 = crop.w > 0.999 && crop.h > 0.999;
    edit.crop = full1 ? null : { ...crop };
    commit(); infoOnly();
  }
  const infoOnly = () => { const { W, H } = baseSize(full, edit); const cr = edit.crop || { w: 1, h: 1 }; info.textContent = `${Math.round(cr.w * W)} × ${Math.round(cr.h * H)} px`; };

  // ---------- text ----------
  const textBox = (t) => {
    const ctx = canvas.getContext('2d'), oh = canvas.height, ow = canvas.width;
    ctx.save(); ctx.font = textFont(t, oh);
    const lines = t.text.split('\n'), px = t.size * oh;
    const wpx = Math.max(...lines.map((l) => ctx.measureText(l).width), px);
    ctx.restore();
    return { x0: t.x - wpx / ow / 2, x1: t.x + wpx / ow / 2, y0: t.y - (lines.length * px * 1.2) / oh / 2, y1: t.y + (lines.length * px * 1.2) / oh / 2 };
  };
  function paintTexts() {
    textLayer.replaceChildren();
    if (tab !== 'text' || comparing) { textLayer.style.pointerEvents = 'none'; return; }
    textLayer.style.pointerEvents = 'auto';
    for (const t of edit.texts) {
      const b = textBox(t);
      textLayer.append(h('div', { class: `pe-tbox${selText?.id === t.id ? ' on' : ''}`, 'data-id': t.id, style: { left: `${b.x0 * 100}%`, top: `${b.y0 * 100}%`, width: `${(b.x1 - b.x0) * 100}%`, height: `${(b.y1 - b.y0) * 100}%` } }));
    }
  }
  let dragT = null;
  textLayer.addEventListener('pointerdown', (ev) => {
    const box = ev.target.closest('.pe-tbox'); if (!box) return;
    selText = edit.texts.find((t) => t.id === box.dataset.id); syncUi();
    textLayer.setPointerCapture(ev.pointerId);
    dragT = { px: ev.clientX, py: ev.clientY, x: selText.x, y: selText.y };
  });
  textLayer.addEventListener('pointermove', (ev) => {
    if (!dragT || !selText) return;
    const r = canvas.getBoundingClientRect();
    selText.x = Math.min(1, Math.max(0, dragT.x + (ev.clientX - dragT.px) / r.width));
    selText.y = Math.min(1, Math.max(0, dragT.y + (ev.clientY - dragT.py) / r.height));
    schedule();
  });
  const endText = () => { if (dragT) { dragT = null; commit(); } };
  textLayer.addEventListener('pointerup', endText); textLayer.addEventListener('pointercancel', endText);

  // ---------- panel ----------
  const panel = h('div', { class: 'pe-panel' });
  const tabs = h('div', { class: 'pe-tabs' }, ...[['adjust', 'Adjust'], ['filters', 'Filters'], ['crop', 'Crop'], ['text', 'Text']].map(([k, l]) =>
    h('button', { class: k === tab ? 'on' : '', 'data-tab': k, onclick: () => setTab(k) }, l)));
  const body = h('div', { class: 'pe-tabbody' });
  panel.append(tabs, body);

  function setTab(k) {
    tab = k;
    tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === k));
    if (k === 'crop') { crop = edit.crop ? { ...edit.crop } : { x: 0, y: 0, w: 1, h: 1 }; }
    drawBody(); schedule();
  }

  const slider = (label, get, set, min, max, unit = '') => {
    const val = h('b', {}, String(get())), inp = h('input', { type: 'range', min, max, step: 1, value: get() });
    inp.addEventListener('input', () => { set(Number(inp.value)); val.textContent = inp.value + unit; schedule(); });
    inp.addEventListener('change', () => commit());
    const row = h('label', { class: 'pe-row', title: 'Double-click to reset' }, h('span', {}, label, val), inp);
    row.addEventListener('dblclick', () => { set(0); inp.value = 0; val.textContent = '0' + unit; commit(); schedule(); });
    return row;
  };

  function drawBody() {
    body.replaceChildren();
    if (tab === 'adjust') {
      for (const [k, label, min] of [['brightness', 'Brightness', -100], ['contrast', 'Contrast', -100], ['saturation', 'Saturation', -100], ['warmth', 'Warmth', -100], ['fade', 'Fade', 0], ['vignette', 'Vignette', 0]]) {
        body.append(slider(label, () => edit.adj[k], (v) => { edit.adj[k] = v; }, min, 100));
      }
      body.append(h('button', { class: 'btn', onclick: () => { edit.adj = defaultEdit().adj; commit(); drawBody(); schedule(); } }, 'Reset adjustments'));
    } else if (tab === 'filters') {
      const grid = h('div', { class: 'pe-filters' });
      const small = document.createElement('canvas'); const kk = 140 / Math.max(work.width, work.height); small.width = Math.round(work.width * kk); small.height = Math.round(work.height * kk);
      small.getContext('2d').drawImage(work, 0, 0, small.width, small.height);
      for (const [key, f] of Object.entries(FILTERS)) {
        const th = renderEdit(small, { ...defaultEdit(), filter: key }, 140);
        const b = h('button', { class: `pe-fthumb${edit.filter === key ? ' on' : ''}`, onclick: () => { edit.filter = key; commit(); drawBody(); schedule(); } }, th, h('span', {}, f.name));
        grid.append(b);
      }
      body.append(grid);
    } else if (tab === 'crop') {
      const asp = h('div', { class: 'pe-chips' }, ASPECTS.map(([label, v]) => h('button', { class: `chip${cropAspect === v ? ' on' : ''}`, onclick: () => { cropAspect = v; fitAspect(); paintCrop(); storeCrop(); drawBody(); } }, label)));
      body.append(h('div', { class: 'pe-sub' }, 'Shape'), asp,
        h('div', { class: 'pe-sub' }, 'Rotate & flip'),
        h('div', { class: 'pe-btnrow' },
          h('button', { class: 'btn', title: 'Rotate left', html: `${icon('back', 15)} 90°`, onclick: () => { edit.rot = (edit.rot + 3) % 4; edit.crop = null; crop = { x: 0, y: 0, w: 1, h: 1 }; commit(); schedule(); } }),
          h('button', { class: 'btn', title: 'Rotate right', html: `90° ${icon('back', 15)}`.replace('<svg', '<svg style="transform:scaleX(-1)"'), onclick: () => { edit.rot = (edit.rot + 1) % 4; edit.crop = null; crop = { x: 0, y: 0, w: 1, h: 1 }; commit(); schedule(); } }),
          h('button', { class: `btn${edit.flipH ? ' on' : ''}`, onclick: () => { edit.flipH = !edit.flipH; edit.crop = null; crop = { x: 0, y: 0, w: 1, h: 1 }; commit(); drawBody(); schedule(); } }, 'Flip ↔'),
          h('button', { class: `btn${edit.flipV ? ' on' : ''}`, onclick: () => { edit.flipV = !edit.flipV; edit.crop = null; crop = { x: 0, y: 0, w: 1, h: 1 }; commit(); drawBody(); schedule(); } }, 'Flip ↕')),
        slider('Straighten', () => edit.angle, (v) => { edit.angle = v; }, -30, 30, '°'),
        h('button', { class: 'btn', onclick: () => { edit.crop = null; edit.angle = 0; cropAspect = null; crop = { x: 0, y: 0, w: 1, h: 1 }; commit(); drawBody(); schedule(); } }, 'Reset crop & straighten'));
    } else if (tab === 'text') {
      const list = h('div', { class: 'pe-chips' }, edit.texts.map((t, i) => h('button', { class: `chip${selText?.id === t.id ? ' on' : ''}`, onclick: () => { selText = t; drawBody(); paintTexts(); } }, (t.text || 'Text').slice(0, 14) || `Text ${i + 1}`)));
      body.append(h('button', { class: 'btn primary', onclick: () => { const t = { id: `t${Date.now()}`, text: 'Your text', x: 0.5, y: 0.5, size: 0.08, color: '#ffffff', font: 'Segoe UI', bold: true, shadow: true }; edit.texts.push(t); selText = t; commit(); drawBody(); schedule(); } }, '+ Add text'), list);
      if (selText && edit.texts.includes(selText)) {
        const t = selText;
        const ta = h('textarea', { class: 'pe-ta', rows: '2', value: t.text });
        ta.value = t.text;
        ta.addEventListener('input', () => { t.text = ta.value; schedule(); });
        ta.addEventListener('change', () => { commit(); drawBody(); });
        const color = h('input', { type: 'color', value: t.color, oninput: (e) => { t.color = e.target.value; schedule(); }, onchange: () => commit() });
        const font = h('select', { class: 'sel', onchange: (e) => { t.font = e.target.value; commit(); schedule(); } }, FONTS.map((f) => h('option', { value: f, selected: f === t.font }, f)));
        body.append(ta,
          slider('Size', () => Math.round(t.size * 100), (v) => { t.size = Math.max(0.02, v / 100); }, 2, 30),
          h('div', { class: 'pe-btnrow' }, color, font),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: t.bold, onchange: (e) => { t.bold = e.target.checked; commit(); schedule(); } }), h('span', {}, 'Bold')),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: t.shadow, onchange: (e) => { t.shadow = e.target.checked; commit(); schedule(); } }), h('span', {}, 'Shadow')),
          h('button', { class: 'btn', onclick: () => { edit.texts = edit.texts.filter((x) => x !== t); selText = null; commit(); drawBody(); schedule(); } }, 'Delete this text'),
          h('p', { class: 'pe-hint' }, 'Drag the text on the photo to move it.'));
      } else body.append(h('p', { class: 'pe-hint' }, 'Add some text, then drag it into place.'));
    }
  }
  const syncUi = () => { drawBody(); };

  // ---------- export ----------
  const fmtSel = h('select', { class: 'sel' }, h('option', { value: 'jpg' }, 'JPEG'), h('option', { value: 'png' }, 'PNG'));
  const quality = h('input', { type: 'range', min: 60, max: 100, value: 92 });
  const stem = img.name.replace(/\.[^.]+$/, '');
  const makeBlob = () => new Promise((resolve, reject) => {
    const out = renderEdit(full, edit, Infinity);
    const png = fmtSel.value === 'png';
    out.toBlob((b) => (b ? resolve({ blob: b, ext: png ? 'png' : 'jpg', w: out.width, h: out.height }) : reject(new Error('Couldn’t create the image'))), png ? 'image/png' : 'image/jpeg', Number(quality.value) / 100);
  });
  const saveBtn = h('button', { class: 'btn', onclick: () => doSave(false) }, 'Save copy to PC');
  const upBtn = h('button', { class: 'btn primary', onclick: () => doSave(true) }, 'Upload to Immich');
  async function doSave(upload) {
    const btn = upload ? upBtn : saveBtn, label = btn.textContent;
    btn.disabled = true; btn.textContent = upload ? 'Uploading…' : 'Saving…';
    try {
      const { blob, ext } = await makeBlob();
      const data = await blob.arrayBuffer();
      const name = `${stem}-edited.${ext}`;
      if (upload) {
        const r = await window.bridge.uploadAsset({ name, data, mime: blob.type, createdAt: img.created });
        toast(r?.status === 'duplicate' ? 'Immich already has an identical photo.' : 'Uploaded — it’s in your library as a new photo.');
      } else {
        const p = await window.bridge.saveFile({ name, data, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
        if (p) { toast(`Saved — ${p}`); window.bridge.reveal(p); }
      }
    } catch (e) {
      toast(/403|permission/i.test(e.message) ? `Immich refused the upload: your API key needs the “asset.upload” permission. (${e.message})` : `${upload ? 'Upload' : 'Save'} failed: ${e.message}`);
    } finally { btn.disabled = false; btn.textContent = label; }
  }
  const exportBox = h('div', { class: 'pe-export' }, h('div', { class: 'pe-sub' }, 'Save'),
    h('div', { class: 'pe-btnrow' }, fmtSel, h('label', { class: 'pe-q' }, 'Quality', quality)),
    h('div', { class: 'pe-btnrow' }, saveBtn, upBtn),
    h('p', { class: 'pe-hint' }, 'Edits are saved as a new copy; the original photo is never changed. Saved copies don’t carry camera metadata, but keep the original date.'));
  panel.append(exportBox);

  // ---------- top bar ----------
  const compareBtn = h('button', { class: 'btn', title: 'Hold to see the original' }, 'Hold to compare');
  const on = (e) => { comparing = true; schedule(); }, off = () => { if (comparing) { comparing = false; schedule(); } };
  compareBtn.addEventListener('pointerdown', on); compareBtn.addEventListener('pointerup', off); compareBtn.addEventListener('pointerleave', off);
  const top = h('div', { class: 'pe-top' },
    h('a', { class: 'btn', href: '#/studio/photo' }, 'Open another'),
    h('span', { class: 'pe-name' }, img.name),
    h('div', { class: 'pe-top-r' }, undoBtn, redoBtn, compareBtn,
      h('button', { class: 'btn', onclick: () => { edit = defaultEdit(); selText = null; cropAspect = null; commit(); syncUi(); schedule(); } }, 'Reset all')));
  root.replaceChildren(...[top, img.note ? h('div', { class: 'pe-note' }, img.note) : null, h('div', { class: 'pe-body' }, panel, stage)].filter(Boolean));

  const onKey = (e) => {
    if (e.target.matches?.('input, textarea, select')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); step(e.shiftKey ? 1 : -1); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); step(1); }
  };
  document.addEventListener('keydown', onKey);
  paintHistory(); drawBody(); schedule();
  return () => { document.removeEventListener('keydown', onKey); cancelAnimationFrame(raf); };
}
