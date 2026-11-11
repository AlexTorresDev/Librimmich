import { h, icon, toast, plural, fmtDuration, parseDuration } from '../util.js';
import { thumbUrl, videoUrl, isVideo } from '../api.js';
import { pickAssets } from '../picker.js';
import { createAmbient } from '../music.js';

// ======================= constants =======================
const ASPECTS = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350] };
const TRANSITIONS = [['cut', 'Cut'], ['fade', 'Crossfade'], ['black', 'Dip to black'], ['slide', 'Slide']];
const FILTER_CSS = { none: 'none', vivid: 'saturate(1.4) contrast(1.1)', warm: 'sepia(.25) saturate(1.15)', bw: 'grayscale(1) contrast(1.1)', fade: 'contrast(.9) saturate(.85) brightness(1.05)', cinematic: 'contrast(1.2) saturate(.9) brightness(.92)' };
const FILTER_NAMES = { none: 'None', vivid: 'Vivid', warm: 'Warm', bw: 'Black & white', fade: 'Faded', cinematic: 'Cinematic' };
const INTRO = 2.6;
const DRAFT_KEY = 'librimmich.studio.videoDraft';

export const newProject = () => ({ name: 'My video', aspect: '16:9', transition: 'fade', transLen: 0.7, filter: 'none', kenburns: true, titleOn: false, title: '', subtitle: '', bg: 'blur', bgColor: '#000000', audios: [], texts: [], clips: [] });
const clipLen = (c) => (c.kind === 'photo' ? c.dur : Math.max(0.2, c.tOut - c.tIn));
let uid = 0;
const newId = () => `c${Date.now().toString(36)}${(uid++).toString(36)}`;

// ======================= media helpers =======================
async function toBitmap(clip) {
  if (clip.file) return createImageBitmap(clip.file);
  const r = await fetch(thumbUrl(clip.assetId, 'preview'));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return createImageBitmap(await r.blob());
}
const clipVideoSrc = (clip) => (clip.file ? clip.objectUrl : videoUrl(clip.assetId));

/** Reads a video's real length (and a first-frame thumbnail for local files) without keeping a connection open. */
function probeVideo(clip) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata'; v.muted = true; v.crossOrigin = 'anonymous';
    const done = (r) => { clearTimeout(timer); v.onloadedmetadata = v.onerror = v.onseeked = null; v.removeAttribute('src'); try { v.load(); } catch { /* ignore */ } resolve(r); };
    const timer = setTimeout(() => done({ dur: 0 }), 10000);
    v.onloadedmetadata = () => {
      const dur = Number.isFinite(v.duration) ? v.duration : 0;
      if (!clip.file) { done({ dur }); return; }
      v.onseeked = () => { // local file: grab a poster frame for the timeline
        const c = document.createElement('canvas'); c.width = 160; c.height = Math.max(1, Math.round(160 * v.videoHeight / v.videoWidth));
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        done({ dur, poster: c.toDataURL('image/jpeg', 0.7) });
      };
      v.currentTime = Math.min(0.1, dur / 2);
    };
    v.onerror = () => done({ dur: 0 });
    v.src = clipVideoSrc(clip);
  });
}

// ======================= the timeline engine =======================
// One engine renders the whole project to a canvas for any time t. The preview engine plays to the speakers;
// the export engine is identical but routes its audio into a recording mix.
class Engine {
  constructor(canvas, project, audio = null) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.W = canvas.width; this.H = canvas.height;
    this.p = project; this.audio = audio; // audio: null (speakers) or { ctx, dest }
    this.items = new Map();               // clip.id -> { clip, bmp, video, tiny, failed, gain }
    this.segs = []; this.total = 0; this.intro = 0;
    this.tiny = document.createElement('canvas'); this.tiny.width = 64; this.tiny.height = Math.max(8, Math.round(64 * this.H / this.W));
    this.playing = false; this.seekToken = 0;
  }

  // ---- items / layout ----
  async ensureItems(onProgress) {
    const clips = this.p.clips;
    for (const id of [...this.items.keys()]) if (!clips.find((c) => c.id === id)) this.drop(id);
    let n = 0;
    for (const clip of clips) {
      if (!this.items.has(clip.id)) {
        const it = { clip, bmp: null, video: null, tiny: null, failed: false, loaded: false };
        this.items.set(clip.id, it);
        try {
          if (clip.kind === 'photo') { it.bmp = await toBitmap(clip); }
          else {
            const v = document.createElement('video');
            v.crossOrigin = 'anonymous'; v.preload = 'auto'; v.playsInline = true; v.loop = false;
            it.video = v;
            if (this.audio) { // route this clip's sound into the recording mix instead of the speakers
              const src = this.audio.ctx.createMediaElementSource(v);
              it.gain = this.audio.ctx.createGain(); src.connect(it.gain); it.gain.connect(this.audio.dest);
            }
          }
        } catch { it.failed = true; }
      }
      onProgress?.(++n / clips.length);
    }
    this.layout();
  }
  drop(id) {
    const it = this.items.get(id); if (!it) return;
    this.release(it); this.items.delete(id);
  }
  layout() {
    const p = this.p;
    this.intro = p.titleOn && (p.title || p.subtitle) && p.clips.length ? INTRO : 0;
    const tl = p.transition === 'cut' ? 0 : p.transLen;
    this.segs = []; let prev = null;
    for (const clip of p.clips) {
      const it = this.items.get(clip.id); if (!it) continue;
      const len = clipLen(clip);
      const ov = prev ? Math.min(tl, prev.len * 0.8, len * 0.8) : 0;
      const start = prev ? prev.end - ov : this.intro;
      const seg = { it, clip, start, end: start + len, len, ov };
      this.segs.push(seg); prev = seg;
    }
    this.total = this.segs.length ? this.segs[this.segs.length - 1].end : 0;
  }

  // ---- video connections: a clip only holds its source open shortly before / while / just after it plays ----
  acquire(it) {
    const v = it.video; if (!v || v.getAttribute('src')) return;
    v.src = clipVideoSrc(it.clip); v.muted = false; v.load();
  }
  release(it) {
    const v = it.video; if (!v) return;
    try { v.pause(); } catch { /* ignore */ }
    if (v.getAttribute('src')) { v.removeAttribute('src'); try { v.load(); } catch { /* ignore */ } }
    it.loaded = false;
  }

  // ---- drawing ----
  frameOf(it) {
    if (it.bmp) return { src: it.bmp, w: it.bmp.width, h: it.bmp.height };
    const v = it.video;
    if (v && v.readyState >= 2 && v.videoWidth) return { src: v, w: v.videoWidth, h: v.videoHeight };
    return null;
  }
  drawBackground(f) {
    const { ctx, W, H, tiny, p } = this, mode = p.bg || 'blur';
    if (mode === 'black') { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); return; }
    if (mode === 'color') { ctx.fillStyle = p.bgColor || '#000'; ctx.fillRect(0, 0, W, H); return; }
    const tc = tiny.getContext('2d'), k = Math.max(tiny.width / f.w, tiny.height / f.h);
    tc.drawImage(f.src, (tiny.width - f.w * k) / 2, (tiny.height - f.h * k) / 2, f.w * k, f.h * k);
    // two smoothing steps (tiny -> medium -> full) so the backdrop is a soft blur rather than visible blocks
    if (!this.mid) { this.mid = document.createElement('canvas'); this.mid.width = 256; this.mid.height = Math.max(8, Math.round(256 * H / W)); }
    const mx = this.mid.getContext('2d'); mx.imageSmoothingEnabled = true; mx.imageSmoothingQuality = 'high'; mx.drawImage(tiny, 0, 0, this.mid.width, this.mid.height);
    ctx.save(); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    if (mode === 'glow') { ctx.filter = 'saturate(1.6) brightness(1.15)'; ctx.drawImage(this.mid, 0, 0, W, H); ctx.filter = 'none'; ctx.fillStyle = 'rgba(0,0,0,.12)'; ctx.fillRect(0, 0, W, H); }
    else { ctx.drawImage(this.mid, 0, 0, W, H); ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fillRect(0, 0, W, H); }
    ctx.restore();
  }
  drawItem(seg, local, alpha, dx = 0) {
    const { ctx, W, H, p } = this, it = seg.it;
    ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, alpha)); ctx.translate(dx, 0);
    const f = this.frameOf(it);
    if (f) {
      const fill = !!seg.clip.fill;
      if (!fill) this.drawBackground(f);
      let k = fill ? Math.max(W / f.w, H / f.h) : Math.min(W / f.w, H / f.h);
      if (it.bmp && p.kenburns) k *= 1 + 0.06 * Math.min(1, local / Math.max(0.1, seg.len));
      ctx.filter = FILTER_CSS[p.filter] || 'none';
      ctx.drawImage(f.src, (W - f.w * k) / 2, (H - f.h * k) / 2, f.w * k, f.h * k);
      ctx.filter = 'none';
    } else {
      ctx.fillStyle = '#111'; ctx.fillRect(0, 0, W, H);
      if (it.failed) { ctx.fillStyle = '#888'; ctx.font = `${H * 0.04}px sans-serif`; ctx.textAlign = 'center'; ctx.fillText('Couldn’t load this clip', W / 2, H / 2); }
    }
    if (seg.clip.caption) {
      const a = Math.min(1, local / 0.4, (seg.len - local) / 0.4 + 0.0001);
      if (a > 0) {
        ctx.globalAlpha *= Math.max(0, a);
        ctx.font = `600 ${Math.round(H * 0.045)}px "Segoe UI", sans-serif`; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.8)'; ctx.shadowBlur = H * 0.012;
        ctx.fillText(seg.clip.caption, W * 0.05, H * 0.92, W * 0.9);
      }
    }
    ctx.restore();
  }
  /** Text overlays, drawn on top of everything. The preview also outlines the selected one. */
  drawTexts(t) {
    const { ctx, W, H } = this; this.textBoxes = [];
    for (const x of this.p.texts || []) {
      const end = x.start + x.dur; if (t < x.start || t >= end) continue;
      const a = x.anim === 'none' ? 1 : Math.max(0, Math.min(1, (t - x.start) / 0.35, (end - t) / 0.35));
      const px = Math.max(8, Math.round(x.size * H)), lines = String(x.text || '').split('\n');
      const family = x.font === 'serif' ? 'Georgia, "Times New Roman", serif' : x.font === 'mono' ? 'Consolas, "Courier New", monospace' : '"Segoe UI", sans-serif';
      ctx.save(); ctx.globalAlpha = a; ctx.font = `${x.bold ? 800 : 500} ${px}px ${family}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const lh = px * 1.2, wMax = W * 0.92; let tw = 0; for (const l of lines) tw = Math.max(tw, Math.min(wMax, ctx.measureText(l).width));
      const bw = tw + px * 0.8, bh = lines.length * lh + px * 0.4, cx = x.x * W, cy = x.y * H;
      const sc = x.anim === 'pop' ? 0.75 + 0.25 * Math.min(1, (t - x.start) / 0.35) : 1;
      ctx.translate(cx, cy); ctx.scale(sc, sc);
      if (x.bg) { ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.beginPath(); ctx.roundRect(-bw / 2, -bh / 2, bw, bh, px * 0.3); ctx.fill(); }
      else { ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = px * 0.25; ctx.shadowOffsetY = px * 0.04; }
      ctx.fillStyle = x.color || '#fff';
      lines.forEach((l, i) => ctx.fillText(l, 0, (i - (lines.length - 1) / 2) * lh, wMax));
      ctx.restore();
      this.textBoxes.push({ id: x.id, x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh });
      if (this.guides?.text === x.id) { ctx.save(); ctx.strokeStyle = '#0a84ff'; ctx.lineWidth = Math.max(2, W / 400); ctx.setLineDash([8, 6]); ctx.strokeRect(cx - bw / 2, cy - bh / 2, bw, bh); ctx.restore(); }
    }
  }
  draw(t) { this.drawScene(t); this.drawTexts(t); }
  drawScene(t) {
    const { ctx, W, H, p } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    if (!this.segs.length) {
      ctx.fillStyle = '#777'; ctx.font = `${H * 0.045}px "Segoe UI", sans-serif`; ctx.textAlign = 'center';
      ctx.fillText('Add photos or videos to start', W / 2, H / 2); return;
    }
    const segs = this.segs;
    if (t < this.intro) { // title card over the first clip
      this.drawItem(segs[0], 0, 1);
      const a = Math.min(1, t / 0.6, (this.intro - t) / 0.5);
      ctx.save(); ctx.globalAlpha = 0.6 * Math.min(1, (this.intro - t) / 0.5 + 0.0001); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); ctx.restore();
      ctx.save(); ctx.globalAlpha = Math.max(0, a); ctx.textAlign = 'center'; ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = H * 0.03;
      ctx.font = `700 ${Math.round(H * 0.095)}px "Segoe UI", sans-serif`; ctx.fillText(p.title, W / 2, H / 2 + (p.subtitle ? 0 : H * 0.03), W * 0.9);
      if (p.subtitle) { ctx.font = `500 ${Math.round(H * 0.045)}px "Segoe UI", sans-serif`; ctx.globalAlpha *= 0.85; ctx.fillText(p.subtitle, W / 2, H / 2 + H * 0.09, W * 0.9); }
      ctx.restore();
      return;
    }
    const tr = p.transition;
    segs.forEach((s, i) => {
      if (t < s.start || t >= s.end) return;
      const local = t - s.start;
      const next = segs[i + 1];
      const inOverlapIn = s.ov > 0 && t < s.start + s.ov;            // this clip is fading/sliding in
      const inOverlapOut = next && next.ov > 0 && t >= next.start;   // this clip is being replaced
      if (inOverlapIn) {
        const q = (t - s.start) / s.ov;
        if (tr === 'fade') this.drawItem(s, local, q);
        else if (tr === 'black') this.drawItem(s, local, Math.max(0, (q - 0.5) * 2));
        else if (tr === 'slide') this.drawItem(s, local, 1, (1 - q) * W);
        else this.drawItem(s, local, 1);
      } else if (inOverlapOut) {
        const q = (t - next.start) / next.ov;
        if (tr === 'fade') this.drawItem(s, local, 1);
        else if (tr === 'black') this.drawItem(s, local, 1 - Math.min(1, q * 2));
        else if (tr === 'slide') this.drawItem(s, local, 1, -q * W * 0.3);
        else this.drawItem(s, local, 1);
      } else this.drawItem(s, local, 1);
    });
    const left = this.total - t;
    if (left < 0.5) { ctx.save(); ctx.globalAlpha = Math.min(1, (0.5 - left) / 0.5); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); ctx.restore(); } // gentle fade-out
  }

  // ---- media sync (playback) ----
  syncMedia(t) {
    for (const s of this.segs) {
      const it = s.it, v = it.video; if (!v) continue;
      const need = t >= s.start - 2 && t < s.end + 0.3;
      if (!need) { if (v.getAttribute('src')) this.release(it); continue; }
      this.acquire(it);
      const active = t >= s.start - 0.02 && t < s.end;
      const target = s.clip.tIn + Math.max(0, t - s.start);
      if (active) {
        if (v.paused) { if (v.readyState >= 1) { if (Math.abs(v.currentTime - target) > 0.1) v.currentTime = target; v.play().catch(() => {}); } }
        else if (Math.abs(v.currentTime - target) > 0.5) v.currentTime = target;
        const fade = Math.min(1, (t - s.start) / 0.15 + 0.01, (s.end - t) / 0.2 + 0.01) * s.clip.volume;
        if (it.gain) it.gain.gain.value = fade; else v.volume = Math.max(0, Math.min(1, fade));
      } else {
        // pre-roll: park the clip on its first frame so it appears instantly
        if (v.readyState >= 1 && !it.parked) { it.parked = true; v.currentTime = s.clip.tIn; }
        if (!v.paused) v.pause();
      }
    }
  }

  // ---- audio: any number of blocks (files or generated ambience), each with its own slice, volume and fades ----
  audioStart() {
    this.audioStop(); this.aud = new Map();
    for (const b of this.p.audios || []) {
      const st = { b, el: null, gain: null, amb: null, cur: false };
      if (b.kind === 'file' && b.url) {
        const a = new Audio(b.url); a.loop = true; a.crossOrigin = 'anonymous'; st.el = a;
        if (this.audio) { const src = this.audio.ctx.createMediaElementSource(a); st.gain = this.audio.ctx.createGain(); st.gain.gain.value = 0; src.connect(st.gain).connect(this.audio.dest); } else a.volume = 0;
      }
      this.aud.set(b.id, st);
    }
  }
  audioSync(t) {
    if (!this.aud) return;
    for (const st of this.aud.values()) {
      const b = st.b, end = Math.min(this.total, b.end ?? this.total), inside = t >= b.start && t < end;
      const env = inside ? Math.max(0, Math.min(1, b.fi > 0 ? (t - b.start) / b.fi : 1, b.fo > 0 ? (end - t) / b.fo : 1)) * (b.vol ?? 1) : 0;
      if (b.kind === 'ambient') {
        if (inside && !st.amb) { st.amb = this.audio ? createAmbient(this.audio.ctx, this.audio.dest) : createAmbient(); st.amb.duck.gain.value = 0; st.amb.start(); }
        if (st.amb) { st.amb.duck.gain.value = env; if (!inside) { st.amb.stop(); st.amb = null; } }
      } else if (st.el) {
        if (st.gain) st.gain.gain.value = env; else st.el.volume = Math.max(0, Math.min(1, env));
        if (!inside) { if (!st.el.paused) st.el.pause(); st.cur = false; }
        else {
          if (!st.cur) { st.cur = true; const want = (b.off || 0) + (t - b.start); try { st.el.currentTime = st.el.duration ? want % st.el.duration : want; } catch { /* not seekable yet */ } }
          if (st.el.paused) st.el.play().catch(() => {});
        }
      }
    }
  }
  audioStop() {
    if (!this.aud) return;
    for (const st of this.aud.values()) { st.amb?.stop(); if (st.el) { st.el.pause(); st.el.removeAttribute('src'); st.el.load(); } }
    this.aud = null;
  }

  // ---- transport ----
  play(from, { onTick, onEnd } = {}) {
    this.stopLoop(); this.playing = true; this.wall = performance.now() - from * 1000;
    this.items.forEach((it) => { it.parked = false; });
    this.audioStart();
    const loop = () => {
      if (!this.playing) return;
      const t = (performance.now() - this.wall) / 1000;
      if (t >= this.total) { this.draw(Math.max(0, this.total - 0.001)); this.pause(); onEnd?.(); return; }
      this.syncMedia(t); this.audioSync(t); this.draw(t); onTick?.(t);
      this.raf = requestAnimationFrame(loop);
    };
    loop();
  }
  stopLoop() { cancelAnimationFrame(this.raf); this.playing = false; }
  pause() {
    this.stopLoop(); this.audioStop();
    this.items.forEach((it) => { if (it.video) { it.video.pause(); this.release(it); } });
  }
  /** Show the frame at time t while paused (waits for videos to seek so the frame is right). */
  async seek(t) {
    const token = ++this.seekToken;
    t = Math.max(0, Math.min(this.total, t));
    const waits = [];
    for (const s of this.segs) {
      const it = s.it, v = it.video; if (!v) continue;
      const active = t >= s.start - 0.02 && t < s.end + 0.02;
      if (!active) { if (v.getAttribute('src')) this.release(it); continue; }
      this.acquire(it);
      const target = s.clip.tIn + Math.max(0, Math.min(t - s.start, clipLen(s.clip) - 0.05));
      waits.push(new Promise((res) => {
        const go = () => {
          const done = () => { v.removeEventListener('seeked', done); clearTimeout(to); res(); };
          const to = setTimeout(done, 1500);
          v.addEventListener('seeked', done); v.currentTime = target;
        };
        if (v.readyState >= 1) go(); else { const ready = () => { v.removeEventListener('loadedmetadata', ready); go(); }; v.addEventListener('loadedmetadata', ready); setTimeout(res, 3000); }
      }));
    }
    await Promise.all(waits);
    if (token !== this.seekToken) return;
    this.draw(t);
  }
  dispose() { this.stopLoop(); this.audioStop(); this.items.forEach((it) => { this.release(it); it.bmp?.close?.(); }); this.items.clear(); }
}

// ======================= export =======================
function pickMime() {
  const tries = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
  return tries.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

async function exportProject(project, { scale = 1, onProgress, shouldCancel }) {
  const [bw, bh] = ASPECTS[project.aspect];
  const canvas = document.createElement('canvas'); canvas.width = Math.round(bw * scale / 2) * 2; canvas.height = Math.round(bh * scale / 2) * 2;
  const ac = new AudioContext(); await ac.resume();
  const dest = ac.createMediaStreamDestination();
  const eng = new Engine(canvas, project, { ctx: ac, dest });
  try {
    await eng.ensureItems((f) => onProgress?.(f * 0.15, 'Loading clips…'));
    if (!eng.segs.length) throw new Error('Add at least one clip first.');
    // wait for each video to be able to start quickly
    for (const s of eng.segs) {
      if (!s.it.video) continue;
      eng.acquire(s.it);
      await new Promise((res) => { const v = s.it.video; const t = setTimeout(res, 15000); const ok = () => { if (v.readyState >= 1) { clearTimeout(t); res(); } else v.addEventListener('loadedmetadata', () => { clearTimeout(t); res(); }, { once: true }); }; ok(); });
      eng.release(s.it);
    }
    const stream = canvas.captureStream(30);
    dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    const mimeType = pickMime();
    const rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: scale >= 1 ? 9e6 : 5e6, audioBitsPerSecond: 160e3 });
    const chunks = []; rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise((res) => { rec.onstop = res; });
    eng.draw(0); rec.start(1000);
    let cancelled = false;
    await new Promise((resolve) => {
      eng.play(0, {
        onTick: (t) => { onProgress?.(0.15 + 0.83 * (t / eng.total), `Recording… ${Math.floor(t)}s of ${Math.ceil(eng.total)}s`); if (shouldCancel?.()) { cancelled = true; eng.pause(); resolve(); } },
        onEnd: resolve,
      });
    });
    await new Promise((r) => setTimeout(r, 400)); // let the last frames and audio tail reach the recorder
    rec.stop(); await stopped;
    if (cancelled) throw new Error('cancelled');
    const type = rec.mimeType || mimeType || 'video/webm';
    return { blob: new Blob(chunks, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm', seconds: eng.total };
  } finally { eng.dispose(); ac.close().catch(() => {}); }
}

// ======================= the view =======================
export async function videoCreatorView(el) {
  let project = newProject();
  let restored = false;
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (d && Array.isArray(d.clips)) { project = { ...newProject(), ...d, clips: d.clips }; restored = project.clips.length > 0; }
  } catch { /* ignore a corrupt draft */ }
  project.clips.forEach((c) => { if (!c.id) c.id = newId(); });
  if (!Array.isArray(project.audios)) project.audios = project.music === 'ambient' ? [{ id: newId(), kind: 'ambient', name: 'Generated ambient', start: 0, end: null, off: 0, fi: 1, fo: 2, vol: 0.6 }] : [];
  if (!Array.isArray(project.texts)) project.texts = [];

  // what is selected: a video 'clip', a 'text' overlay or an 'audio' block
  let sk = project.clips.length ? 'clip' : null, sid = project.clips[0]?.id || null;
  let curT = 0, playing = false, dead = false, lanePh = null;
  const thumbs = new Map(); // clip id -> poster data URL (local video files)
  const waves = new Map();  // audio url -> { peaks, dur }
  const selClip = () => (sk === 'clip' ? project.clips.find((c) => c.id === sid) : null);
  const selTxt = () => (sk === 'text' ? project.texts.find((c) => c.id === sid) : null);
  const selAud = () => (sk === 'audio' ? project.audios.find((c) => c.id === sid) : null);

  // ---------- DOM ----------
  const root = h('div', { class: 'vc' });
  el.append(root);
  const canvas = document.createElement('canvas'); canvas.className = 'vc-canvas';
  const stageBox = h('div', { class: 'vc-stagebox' }, canvas);
  const playBtn = h('button', { class: 'icon-btn big', title: 'Play / pause (Space)', onclick: () => togglePlay() });
  const timeLbl = h('span', { class: 'vc-time' }, '0:00 / 0:00');
  const scrub = h('input', { type: 'range', class: 'vc-scrub', min: 0, max: 1000, value: 0 });
  const timeline = h('div', { class: 'vc-tl2' });
  const inspector = h('div', { class: 'vc-insp' });
  const nameInp = h('input', { class: 'vc-name', value: project.name, placeholder: 'Project name', oninput: (e) => { project.name = e.target.value; saveDraft(); } });
  const aspectSel = h('select', { class: 'sel', title: 'Video shape: 9:16 for Reels and Stories', onchange: (e) => { project.aspect = e.target.value; drawShape(); rebuildEngine(); saveDraft(); } }, Object.keys(ASPECTS).map((a) => h('option', { value: a, selected: a === project.aspect }, a === '9:16' ? '9:16 · Reels' : a === '1:1' ? '1:1 · Square' : a === '4:5' ? '4:5 · Portrait' : '16:9 · Wide')));
  const shapeBtns = h('div', { class: 'seg vc-shape' });
  const drawShape = () => shapeBtns.replaceChildren(...[['16:9', '▭ Landscape'], ['9:16', '▯ Portrait']].map(([a, l]) => h('button', { type: 'button', class: project.aspect === a ? 'on' : '', title: a === '9:16' ? 'Tall video for Reels and Stories' : 'Wide video', onclick: () => { project.aspect = a; aspectSel.value = a; drawShape(); rebuildEngine(); saveDraft(); } }, l)));
  const lenLbl = h('span', { class: 'vc-len' });
  const exportBtn = h('button', { class: 'btn primary', onclick: () => openExport() }, 'Export video');

  drawShape();
  root.append(
    h('div', { class: 'vc-top' }, nameInp, shapeBtns, aspectSel, lenLbl,
      h('button', { class: 'btn', onclick: () => { if (!project.clips.length || confirm('Clear the whole project?')) { stop(); project = newProject(); project.name = nameInp.value; sk = sid = null; curT = 0; rebuildEngine(); saveDraft(); } } }, 'New'),
      exportBtn),
    h('div', { class: 'vc-main' },
      h('div', { class: 'vc-previewcol' }, stageBox,
        h('div', { class: 'vc-transport' }, playBtn, timeLbl, scrub)),
      inspector),
    timeline);

  // ---------- engine ----------
  let eng = null;
  const previewSize = () => { const [w, h2] = ASPECTS[project.aspect]; const k = 960 / Math.max(w, h2); return [Math.round(w * k), Math.round(h2 * k)]; };
  async function rebuildEngine() {
    eng?.dispose(); aspectSel.value = project.aspect; drawShape();
    const [w, h2] = previewSize(); canvas.width = w; canvas.height = h2;
    stageBox.style.aspectRatio = `${w} / ${h2}`;
    eng = new Engine(canvas, project); eng.guides = { text: sk === 'text' ? sid : null };
    await refresh(true);
  }
  async function refresh(full = false) {
    if (dead) return;
    const wasPlaying = playing; if (wasPlaying) stop();
    await eng.ensureItems();
    eng.layout();
    curT = Math.min(curT, eng.total);
    updateTime(); drawTimeline(); drawInspector();
    await eng.seek(curT);
    if (full) lenLbl.textContent = '';
  }
  function updateTime() {
    const total = eng?.total || 0;
    timeLbl.textContent = `${fmtDuration(curT)} / ${fmtDuration(total)}`;
    scrub.value = total ? Math.round((curT / total) * 1000) : 0;
    lenLbl.textContent = project.clips.length ? `${plural(project.clips.length, 'clip')} · ${fmtDuration(total)}` : '';
    // only swap the icon when it changes: rebuilding the button every frame ate the click while playing
    const want = playing ? 'pause' : 'play';
    if (playBtn.dataset.ic !== want) { playBtn.dataset.ic = want; playBtn.innerHTML = icon(want, 22); }
    if (lanePh) {
      lanePh.style.left = `${Math.round(curT * pps)}px`;
      if (playing) { const sc = tlScroll, x = curT * pps; if (x > sc.scrollLeft + sc.clientWidth - 30 || x < sc.scrollLeft) sc.scrollLeft = Math.max(0, x - 60); }
    }
  }
  function togglePlay() { playing ? stop() : play(); }
  function play() {
    if (!eng?.segs.length) return;
    if (curT >= eng.total - 0.05) curT = 0;
    playing = true; updateTime();
    eng.play(curT, { onTick: (t) => { curT = t; updateTime(); }, onEnd: () => { playing = false; curT = eng.total; updateTime(); } });
  }
  function stop() { if (!playing) return; playing = false; eng.pause(); updateTime(); }
  scrub.addEventListener('input', async () => { if (playing) stop(); curT = (Number(scrub.value) / 1000) * (eng?.total || 0); updateTime(); await eng.seek(curT); });

  // ---------- selection ----------
  function select(kind, id) {
    sk = kind; sid = id;
    if (eng) { eng.guides = { text: kind === 'text' ? id : null }; if (!playing) eng.draw(curT); }
    drawTracks(); drawInspector();
  }

  // ---------- project edits ----------
  let saveT = 0;
  function saveDraft() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      try { // clips and audio files from this PC can't be restored later, so only library clips and generated ambience are kept
        const slim = { ...project, clips: project.clips.filter((c) => !c.file).map(({ objectUrl, file, ...c }) => c), audios: project.audios.filter((a) => a.kind === 'ambient').map(({ url, ...a }) => a) };
        localStorage.setItem(DRAFT_KEY, JSON.stringify(slim));
      } catch { /* storage unavailable */ }
    }, 400);
  }
  const change = async (full) => { saveDraft(); if (full) await refresh(); else { eng.layout(); updateTime(); drawTimeline(); drawInspector(); await eng.seek(curT); } };

  async function addAssets(assets) {
    for (const a of assets) {
      const video = isVideo(a);
      const clip = { id: newId(), kind: video ? 'video' : 'photo', assetId: a.id, name: a.originalFileName || a.id, dur: 4, tIn: 0, tOut: 0, srcDur: 0, caption: '', volume: 1 };
      if (video) { const d = parseDuration(a.duration); clip.srcDur = d; clip.tOut = d || 5; }
      project.clips.push(clip);
      // the server's stored length is sometimes wrong or missing: trust the file itself
      if (video) probeVideo(clip).then((r) => {
        if (!r.dur) return;
        const wasFull = !clip.srcDur || clip.tOut >= clip.srcDur - 0.01;
        clip.srcDur = r.dur; clip.tOut = wasFull ? r.dur : Math.min(clip.tOut, r.dur);
        change(true);
      });
    }
    sk = 'clip'; sid = project.clips[project.clips.length - 1]?.id || sid;
    await change(true);
  }
  async function addFiles(files) {
    for (const f of files) {
      const video = f.type.startsWith('video/');
      if (!video && !f.type.startsWith('image/')) continue;
      const clip = { id: newId(), kind: video ? 'video' : 'photo', file: f, objectUrl: URL.createObjectURL(f), name: f.name, dur: 4, tIn: 0, tOut: 0, srcDur: 0, caption: '', volume: 1 };
      if (video) { const r = await probeVideo(clip); clip.srcDur = r.dur || 5; clip.tOut = clip.srcDur; if (r.poster) thumbs.set(clip.id, r.poster); }
      else thumbs.set(clip.id, clip.objectUrl);
      project.clips.push(clip); sk = 'clip'; sid = clip.id;
    }
    await change(true);
  }
  const move = (id, d) => { const i = project.clips.findIndex((c) => c.id === id), j = i + d; if (i < 0 || j < 0 || j >= project.clips.length) return; [project.clips[i], project.clips[j]] = [project.clips[j], project.clips[i]]; change(true); };

  // audio: any number of tracks, each a block on the timeline
  const startHere = () => ((eng?.total || 0) - curT < 1 ? 0 : curT);
  const audioLen = (url) => new Promise((res) => {
    const a = new Audio(); const done = (d) => { clearTimeout(t); a.removeAttribute('src'); res(d); };
    const t = setTimeout(() => done(0), 5000);
    a.preload = 'metadata'; a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : 0); a.onerror = () => done(0); a.src = url;
  });
  async function addAudioFiles(files) {
    if (!project.clips.length) { toast('Add some photos or videos first, then drop music onto the timeline.'); return; }
    for (const f of files) {
      const url = URL.createObjectURL(f), dur = await audioLen(url), s0 = startHere(), total = eng.total;
      const end = !dur || s0 + dur >= total - 0.05 ? null : s0 + dur;
      const b = { id: newId(), kind: 'file', name: f.name.replace(/\.[^.]+$/, ''), url, srcDur: dur, start: s0, end, off: 0, fi: 1, fo: 2, vol: 0.8 };
      project.audios.push(b); sk = 'audio'; sid = b.id;
    }
    await change(false);
  }
  async function addAmbient() {
    if (!project.clips.length) { toast('Add some photos or videos first.'); return; }
    const b = { id: newId(), kind: 'ambient', name: 'Generated ambient', start: startHere(), end: null, off: 0, fi: 1, fo: 2, vol: 0.6 };
    project.audios.push(b); sk = 'audio'; sid = b.id; await change(false);
  }
  async function addText() {
    if (!project.clips.length) { toast('Add some photos or videos first.'); return; }
    const total = eng.total, start = total - curT < 0.8 ? Math.max(0, total - 3) : curT;
    const x = { id: newId(), text: 'Your text', start, dur: Math.max(0.8, Math.min(3, total - start)), x: 0.5, y: project.aspect === '9:16' ? 0.7 : 0.8, size: project.aspect === '9:16' ? 0.055 : 0.08, color: '#ffffff', bg: false, bold: true, anim: 'fade', font: 'sans' };
    project.texts.push(x); sk = 'text'; sid = x.id; await change(false);
    setTimeout(() => inspector.querySelector('.vc-textarea')?.select(), 50);
  }

  function removeSelected() {
    if (sk === 'clip') { const c = selClip(); if (!c) return; const i = project.clips.indexOf(c); project.clips.splice(i, 1); const n = project.clips[i] || project.clips[i - 1]; sid = n?.id || null; sk = n ? 'clip' : null; change(true); }
    else if (sk === 'text') { project.texts = project.texts.filter((x) => x.id !== sid); sk = sid = null; change(false); }
    else if (sk === 'audio') { const a = selAud(); if (a?.url) URL.revokeObjectURL(a.url); project.audios = project.audios.filter((x) => x.id !== sid); sk = sid = null; change(false); }
  }
  function splitAtPlayhead() {
    const total = eng.total;
    if (sk === 'clip') {
      const s = eng.segs.find((x) => x.clip.id === sid);
      if (!s || curT <= s.start + 0.3 || curT >= s.end - 0.3) { toast('Move the playhead inside the selected clip to split it.'); return; }
      const c = s.clip, local = curT - s.start, copy = { ...c, id: newId(), caption: '' };
      if (c.kind === 'photo') { c.dur = Math.round(local * 10) / 10; copy.dur = Math.max(0.5, Math.round((s.len - local) * 10) / 10); }
      else { copy.tIn = c.tIn + local; c.tOut = c.tIn + local; }
      if (thumbs.has(c.id)) thumbs.set(copy.id, thumbs.get(c.id));
      project.clips.splice(project.clips.indexOf(c) + 1, 0, copy); sid = copy.id; change(true);
    } else if (sk === 'text') {
      const x = selTxt(), end = x.start + x.dur;
      if (curT <= x.start + 0.3 || curT >= end - 0.3) { toast('Move the playhead inside the selected text to split it.'); return; }
      const copy = { ...x, id: newId(), start: curT, dur: end - curT }; x.dur = curT - x.start; project.texts.push(copy); sid = copy.id; change(false);
    } else if (sk === 'audio') {
      const b = selAud(), end = Math.min(total, b.end ?? total);
      if (curT <= b.start + 0.3 || curT >= end - 0.3) { toast('Move the playhead inside the selected audio to split it.'); return; }
      const copy = { ...b, id: newId(), start: curT, off: b.off + (curT - b.start), fi: 0 }; b.end = curT; b.fo = 0; project.audios.push(copy); sid = copy.id; change(false);
    } else toast('Click a clip, text or audio block first, then split it at the playhead.');
  }

  // ---------- timeline (ruler, video track, text track, audio tracks with waveforms, one playhead) ----------
  let dragId = null, zoom = 1, pps = 40;
  const tbar = h('div', { class: 'vc-tbar' });
  const tlScroll = h('div', { class: 'vc-tls' });
  timeline.append(tbar, tlScroll);
  const WPS = 20; // waveform samples per second
  const fitPps = () => Math.max(10, ((timeline.clientWidth || 900) - 28) / Math.max(eng?.total || 1, 1));
  async function ensureWave(url) {
    if (waves.has(url)) return; waves.set(url, { peaks: null, dur: 0 });
    try {
      const buf = await (await fetch(url)).arrayBuffer();
      const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf);
      const ch = audio.getChannelData(0), n = Math.max(1, Math.ceil(audio.duration * WPS)), block = Math.max(1, Math.floor(ch.length / n));
      const peaks = new Float32Array(n); let max = 0.0001;
      for (let i = 0; i < n; i++) { let m = 0; const end = Math.min(ch.length, (i + 1) * block); for (let j = i * block; j < end; j += 3) { const v = Math.abs(ch[j]); if (v > m) m = v; } peaks[i] = m; if (m > max) max = m; }
      for (let i = 0; i < n; i++) peaks[i] /= max;
      waves.set(url, { peaks, dur: audio.duration }); if (!dead) drawTracks();
    } catch { /* undecodable audio: the block just shows without a waveform */ }
  }
  function paintWave(cv, b, len) {
    const w = Math.max(1, Math.round(len * pps)), hh = 40; cv.width = w; cv.height = hh;
    const x = cv.getContext('2d'), wv = b.url ? waves.get(b.url) : null; x.fillStyle = 'rgba(255,255,255,.8)';
    for (let i = 0; i < w; i += 2) {
      const t = (b.off || 0) + i / pps; let a;
      if (wv?.peaks) a = wv.peaks[Math.floor((t % wv.dur) * WPS)] || 0;
      else a = 0.3 + 0.2 * Math.sin(t * 3.1) * Math.sin(t * 1.3 + 1); // generated ambience: a soft stand-in shape
      const bh = Math.max(1.5, a * (hh - 6)); x.fillRect(i, (hh - bh) / 2, 1.5, bh);
    }
  }
  const seekTo = (t) => { if (playing) stop(); curT = Math.max(0, Math.min(eng.total, t)); updateTime(); eng.seek(curT); };
  const blockEnd = (b, total) => (b.dur != null ? b.start + b.dur : Math.min(total, b.end ?? total));
  function packRows(arr, total) { // overlapping blocks stack on extra rows, like layers
    const rows = [], m = new Map();
    for (const b of [...arr].sort((a, c) => a.start - c.start)) {
      let r = rows.findIndex((last) => last <= b.start + 0.001); if (r < 0) { r = rows.length; rows.push(0); }
      rows[r] = blockEnd(b, total); m.set(b.id, r);
    }
    return { m, n: Math.max(1, rows.length) };
  }

  function drawTimeline() { drawToolbar(); drawTracks(); }

  function drawToolbar() {
    const fileInp = h('input', { type: 'file', multiple: true, accept: 'image/*,video/*', style: { display: 'none' }, onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
    const audInp = h('input', { type: 'file', multiple: true, accept: 'audio/*', style: { display: 'none' }, onchange: (e) => { addAudioFiles([...e.target.files]); e.target.value = ''; } });
    const zoomInp = h('input', { type: 'range', min: 1, max: 6, step: 0.25, value: zoom, title: 'Zoom the timeline' });
    zoomInp.addEventListener('input', () => { zoom = Number(zoomInp.value); drawTracks(); });
    const tb = (cls, label, title, fn) => h('button', { class: `vc-tb ${cls}`, title, onclick: fn }, label);
    tbar.replaceChildren(
      tb('media', '＋ Photos & videos', 'Add from your Immich library', async () => { const r = await pickAssets({ title: 'Add photos and videos', multiple: true }); if (r) addAssets(r); }),
      h('label', { class: 'vc-tb media', title: 'Add files from this PC' }, fileInp, '＋ From this PC'),
      tb('txt', 'T  Text', 'Add a text overlay at the playhead', addText),
      h('label', { class: 'vc-tb aud', title: 'Add one or more audio files at the playhead' }, audInp, '♪  Audio'),
      tb('aud', '✦ Ambient', 'Add generated ambient music', addAmbient),
      h('span', { class: 'vc-sep' }),
      tb('', '✂ Split', 'Cut the selected clip, text or audio at the playhead (S)', splitAtPlayhead),
      tb('', 'Delete', 'Delete the selected item (Delete)', removeSelected),
      h('span', { class: 'vc-zoom' }, h('span', {}, 'Zoom'), zoomInp));
  }

  function clipEdge(ev, clip, side) {
    ev.preventDefault(); ev.stopPropagation();
    if (playing) stop();
    sk = 'clip'; sid = clip.id;
    const x0 = ev.clientX, o = { dur: clip.dur, tIn: clip.tIn, tOut: clip.tOut };
    const move = (e) => {
      const d = (e.clientX - x0) / pps;
      if (clip.kind === 'photo') clip.dur = Math.max(0.5, Math.min(30, Math.round((o.dur + (side === 'r' ? d : -d)) * 10) / 10));
      else if (side === 'r') clip.tOut = Math.max(clip.tIn + 0.3, Math.min(clip.srcDur || 1e4, o.tOut + d));
      else clip.tIn = Math.max(0, Math.min(clip.tOut - 0.3, o.tIn + d));
      eng.layout(); updateTime(); drawTracks();
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); change(true); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }

  // drag a text or audio block: body moves it, edges trim it
  function blockDrag(ev, b, mode, kind) {
    ev.preventDefault(); if (playing) stop();
    sk = kind; sid = b.id; if (eng) eng.guides = { text: kind === 'text' ? b.id : null };
    const total = eng.total, isT = kind === 'text';
    const getEnd = () => blockEnd(b, total), setEnd = (v) => { if (isT) b.dur = v - b.start; else b.end = v; };
    const o = { start: b.start, end: getEnd(), off: b.off || 0 }, x0 = ev.clientX, min = 0.3;
    const move = (e) => {
      const d = (e.clientX - x0) / pps;
      if (mode === 'l') { const lo = isT ? 0 : Math.max(0, o.start - o.off), ns = Math.min(o.end - min, Math.max(lo, o.start + d)); b.start = ns; if (!isT) b.off = o.off + (ns - o.start); setEnd(o.end); }
      else if (mode === 'r') setEnd(Math.max(o.start + min, Math.min(total, o.end + d)));
      else { const len = o.end - o.start, ns = Math.max(0, Math.min(total - len, o.start + d)); b.start = ns; setEnd(ns + len); }
      drawTracks();
    };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      if (!isT && getEnd() >= total - 0.05) b.end = null;
      saveDraft(); drawTracks(); drawInspector(); if (!playing) eng.draw(curT);
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    drawTracks(); drawInspector();
  }

  function drawTracks() {
    lanePh = null;
    const total = eng?.total || 0;
    if (!project.clips.length || !total) {
      tlScroll.replaceChildren(h('p', { class: 'pe-hint vc-empty' }, 'Start by adding photos and videos with the buttons above. Then drag their edges here to set how long each one plays, and add text and music.'));
      return;
    }
    project.audios.forEach((a) => { if (a.url) ensureWave(a.url); });
    pps = fitPps() * zoom;
    const W = Math.round(total * pps + 40), px = (v) => `${Math.round(v * pps)}px`;
    const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => s * pps >= 64) || 600;
    const ruler = h('div', { class: 'vc-ruler' });
    for (let t = 0; t <= total + 0.01; t += step) ruler.append(h('span', { class: 'tick', style: { left: px(t) } }, fmtDuration(t)));
    let scrubbing = false;
    const rulerSeek = (e) => seekTo((e.clientX - ruler.getBoundingClientRect().left) / pps);
    ruler.addEventListener('pointerdown', (e) => { scrubbing = true; rulerSeek(e); });
    window.addEventListener('pointermove', (e) => { if (scrubbing && ruler.isConnected) rulerSeek(e); });
    window.addEventListener('pointerup', () => { scrubbing = false; });
    const rows = [ruler];

    // video track
    const vtrack = h('div', { class: 'vc-vtrack' });
    if (eng.intro > 0) vtrack.append(h('div', { class: 'vc-ttl', style: { left: 0, width: px(eng.intro) } }, 'Title'));
    for (const s of eng.segs) {
      const clip = s.clip, bg = thumbs.get(clip.id) || (clip.assetId ? thumbUrl(clip.assetId) : '');
      const tile = h('div', { class: `vc-clip${sk === 'clip' && clip.id === sid ? ' on' : ''}`, draggable: 'true', style: { left: px(s.start), width: px(s.len), backgroundImage: bg ? `url("${bg}")` : '' } },
        h('span', { class: 'vc-cd' }, fmtDuration(s.len)),
        clip.kind === 'video' ? h('span', { class: 'vc-ck', html: icon('video', 12) }) : null,
        clip.caption ? h('span', { class: 'vc-cc' }, 'Aa') : null,
        h('i', { class: 'ce l' }), h('i', { class: 'ce r' }));
      tile.addEventListener('pointerdown', (e) => { if (e.target.classList.contains('ce')) clipEdge(e, clip, e.target.classList.contains('l') ? 'l' : 'r'); });
      tile.addEventListener('click', () => { select('clip', clip.id); seekTo(s.start); });
      tile.addEventListener('dragstart', () => { dragId = clip.id; tile.classList.add('drag'); });
      tile.addEventListener('dragend', () => { tile.classList.remove('drag'); dragId = null; });
      tile.addEventListener('dragover', (e) => { e.preventDefault(); tile.classList.add('over'); });
      tile.addEventListener('dragleave', () => tile.classList.remove('over'));
      tile.addEventListener('drop', (e) => {
        e.preventDefault(); tile.classList.remove('over');
        if (!dragId || dragId === clip.id) return;
        const from = project.clips.findIndex((c) => c.id === dragId), to = project.clips.findIndex((c) => c.id === clip.id);
        const [m] = project.clips.splice(from, 1); project.clips.splice(to, 0, m); change(true);
      });
      vtrack.append(tile);
    }
    rows.push(vtrack);

    // a lane of blocks (text or audio); overlapping blocks stack on extra rows
    const lane = (kind, arr, cls, rowH) => {
      const { m, n } = packRows(arr, total);
      const track = h('div', { class: `vc-btrack ${cls}`, style: { height: `${n * rowH + 6}px` } });
      for (const b of arr) {
        const e = blockEnd(b, total), len = Math.max(0.05, e - b.start), on = sk === kind && sid === b.id;
        const seg = h('div', { class: `vc-seg ${cls}${on ? ' on' : ''}`, 'data-id': b.id, style: { left: px(b.start), width: px(len), top: `${3 + m.get(b.id) * rowH}px`, height: `${rowH - 3}px` } });
        if (kind === 'audio') {
          const cv = document.createElement('canvas'); cv.className = 'wv'; paintWave(cv, b, len);
          seg.append(cv, h('i', { class: 'fi', style: { width: px(Math.min(len, b.fi)) } }), h('i', { class: 'fo', style: { width: px(Math.min(len, b.fo)) } }));
        }
        seg.append(h('span', { class: 'ml' }, kind === 'text' ? (b.text || 'Text').split('\n')[0] : b.name), h('i', { class: 'hd l', 'data-m': 'l' }), h('i', { class: 'hd r', 'data-m': 'r' }));
        track.append(seg);
      }
      track.addEventListener('pointerdown', (ev) => {
        const segEl = ev.target.closest('.vc-seg');
        if (!segEl) { select(null, null); seekTo((ev.clientX - track.getBoundingClientRect().left) / pps); return; }
        const b = arr.find((x) => x.id === segEl.dataset.id); if (b) blockDrag(ev, b, ev.target.dataset.m || 'move', kind);
      });
      return track;
    };
    if (project.texts.length) rows.push(lane('text', project.texts, 'txt', 28));
    if (project.audios.length) rows.push(lane('audio', project.audios, 'aud', 40));
    lanePh = h('div', { class: 'vc-ph', style: { left: px(curT) } });
    tlScroll.replaceChildren(h('div', { class: 'vc-tli', style: { width: `${W}px` } }, ...rows, lanePh));
  }

  // ---------- inspector (shows the controls for whatever is selected, plus whole-video settings) ----------
  const slider = (label, get, set, min, max, step, fmt = (v) => v) => {
    const val = h('b', {}, String(fmt(get()))), inp = h('input', { type: 'range', min, max, step, value: get() });
    inp.addEventListener('input', () => { set(Number(inp.value)); val.textContent = String(fmt(Number(inp.value))); });
    inp.addEventListener('change', () => change(true));
    return h('label', { class: 'pe-row' }, h('span', {}, label, val), inp);
  };
  // lighter slider for overlays and audio: redraws the preview instantly and doesn't reload clips
  const lslider = (label, get, set, min, max, step, fmt = (v) => v) => {
    const val = h('b', {}, String(fmt(get()))), inp = h('input', { type: 'range', min, max, step, value: get() });
    inp.addEventListener('input', () => { set(Number(inp.value)); val.textContent = String(fmt(Number(inp.value))); saveDraft(); if (!playing) eng.draw(curT); });
    inp.addEventListener('change', () => { drawTracks(); updateTime(); });
    return h('label', { class: 'pe-row' }, h('span', {}, label, val), inp);
  };
  const chips = (opts, get, set) => h('div', { class: 'pe-chips' }, opts.map(([v, l]) => h('button', { class: `chip${get() === v ? ' on' : ''}`, onclick: () => { set(v); drawInspector(); } }, l)));
  const check = (label, get, set) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: get(), onchange: (e) => set(e.target.checked) }), h('span', {}, label));

  function drawInspector() {
    inspector.replaceChildren();
    const c = selClip(), tx = selTxt(), au = selAud();
    const box = h('div', { class: 'vc-box' });
    if (c) {
      box.append(h('div', { class: 'pe-sub' }, c.kind === 'video' ? 'Video clip' : 'Photo'), h('div', { class: 'vc-cname' }, c.name));
      if (c.kind === 'photo') box.append(slider('Duration', () => c.dur, (v) => { c.dur = v; }, 0.5, 15, 0.5, (v) => `${v}s`));
      else {
        const max = c.srcDur || 60;
        box.append(
          slider('Start', () => Math.round(c.tIn * 10) / 10, (v) => { c.tIn = Math.min(v, c.tOut - 0.3); }, 0, max, 0.1, (v) => `${v}s`),
          slider('End', () => Math.round(c.tOut * 10) / 10, (v) => { c.tOut = Math.max(v, c.tIn + 0.3); }, 0, max, 0.1, (v) => `${v}s`),
          slider('Clip sound', () => Math.round(c.volume * 100), (v) => { c.volume = v / 100; }, 0, 100, 1, (v) => `${v}%`),
          h('p', { class: 'pe-hint' }, `Plays ${fmtDuration(clipLen(c))} of ${fmtDuration(max)}.`));
      }
      box.append(check('Fill the whole frame (crops the edges)', () => !!c.fill, (v) => { c.fill = v; change(false); }));
      const ta = h('textarea', { class: 'pe-ta', rows: '2', placeholder: 'Caption at the bottom (optional)' }); ta.value = c.caption || '';
      ta.addEventListener('change', () => { c.caption = ta.value.trim(); change(false); });
      box.append(ta, h('div', { class: 'pe-btnrow' },
        h('button', { class: 'btn', title: 'Move earlier', html: `${icon('back', 14)} Earlier`, onclick: () => move(c.id, -1) }),
        h('button', { class: 'btn', title: 'Move later', html: `Later ${icon('back', 14)}`.replace('<svg', '<svg style="transform:scaleX(-1)"'), onclick: () => move(c.id, 1) }),
        h('button', { class: 'btn', onclick: () => { const i = project.clips.indexOf(c); const copy = { ...c, id: newId() }; if (thumbs.has(c.id)) thumbs.set(copy.id, thumbs.get(c.id)); project.clips.splice(i + 1, 0, copy); sk = 'clip'; sid = copy.id; change(true); } }, 'Duplicate'),
        h('button', { class: 'btn', onclick: () => removeSelected() }, 'Remove')));
    } else if (tx) {
      const ta = h('textarea', { class: 'pe-ta vc-textarea', rows: '3', placeholder: 'Type your text' }); ta.value = tx.text;
      ta.addEventListener('input', () => { tx.text = ta.value; saveDraft(); if (!playing) eng.draw(curT); });
      ta.addEventListener('change', () => drawTracks());
      box.append(h('div', { class: 'pe-sub' }, 'Text overlay'), ta,
        lslider('Size', () => Math.round(tx.size * 1000), (v) => { tx.size = v / 1000; }, 20, 160, 1, (v) => `${Math.round(v / 10)}`),
        h('label', { class: 'pe-row' }, h('span', {}, 'Colour'), h('input', { type: 'color', value: tx.color, oninput: (e) => { tx.color = e.target.value; saveDraft(); if (!playing) eng.draw(curT); } })),
        check('Bold', () => tx.bold, (v) => { tx.bold = v; saveDraft(); if (!playing) eng.draw(curT); }),
        check('Dark label behind text', () => tx.bg, (v) => { tx.bg = v; saveDraft(); if (!playing) eng.draw(curT); }),
        h('div', { class: 'pe-sub' }, 'Style'), chips([['sans', 'Clean'], ['serif', 'Serif'], ['mono', 'Mono']], () => tx.font, (v) => { tx.font = v; saveDraft(); if (!playing) eng.draw(curT); }),
        h('div', { class: 'pe-sub' }, 'Animation'), chips([['fade', 'Fade'], ['pop', 'Pop'], ['none', 'None']], () => tx.anim, (v) => { tx.anim = v; saveDraft(); if (!playing) eng.draw(curT); }),
        h('div', { class: 'pe-sub' }, 'Position — or drag the text in the preview'),
        h('div', { class: 'pe-btnrow' }, [['Top', 0.14], ['Middle', 0.5], ['Bottom', 0.86]].map(([l, y]) => h('button', { class: 'btn', onclick: () => { tx.x = 0.5; tx.y = y; saveDraft(); if (!playing) eng.draw(curT); } }, l))),
        h('div', { class: 'pe-btnrow' }, h('button', { class: 'btn', onclick: () => { const copy = { ...tx, id: newId(), start: Math.min(eng.total - 0.5, tx.start + tx.dur) }; project.texts.push(copy); sk = 'text'; sid = copy.id; change(false); } }, 'Duplicate'), h('button', { class: 'btn', onclick: () => removeSelected() }, 'Delete')));
    } else if (au) {
      box.append(h('div', { class: 'pe-sub' }, au.kind === 'ambient' ? 'Ambient music' : 'Audio'), h('div', { class: 'vc-cname' }, au.name),
        lslider('Volume', () => Math.round((au.vol ?? 1) * 100), (v) => { au.vol = v / 100; }, 0, 100, 1, (v) => `${v}%`),
        lslider('Fade in', () => au.fi, (v) => { au.fi = v; }, 0, 8, 0.5, (v) => `${v}s`),
        lslider('Fade out', () => au.fo, (v) => { au.fo = v; }, 0, 8, 0.5, (v) => `${v}s`),
        h('p', { class: 'pe-hint' }, 'Drag the block to move it, drag its edges to trim, or use Split at the playhead to cut it in two.'),
        h('div', { class: 'pe-btnrow' },
          h('button', { class: 'btn', onclick: () => { au.start = 0; au.end = null; au.off = 0; change(false); } }, 'Fit to whole video'),
          h('button', { class: 'btn', onclick: splitAtPlayhead }, 'Split'),
          h('button', { class: 'btn', onclick: () => removeSelected() }, 'Delete')));
    } else box.append(h('div', { class: 'pe-sub' }, 'Selected item'), h('p', { class: 'pe-hint' }, 'Click a clip, a text or an audio block on the timeline to edit it. Use the buttons above the timeline to add photos, videos, text and music. Drag text directly in the preview to place it.'));

    const proj = h('div', { class: 'vc-box' }, h('div', { class: 'pe-sub' }, 'Whole video'));
    const sel2 = (label, opts, get, set) => h('label', { class: 'pe-row' }, h('span', {}, label),
      h('select', { class: 'sel', onchange: (e) => { set(e.target.value); change(true); drawInspector(); } }, opts.map(([v, l]) => h('option', { value: v, selected: v === get() }, l))));
    proj.append(...[
      h('div', { class: 'pe-sub sm' }, 'Background behind photos that don’t fit the frame'),
      chips([['blur', 'Blurred'], ['glow', 'Glow'], ['black', 'Black'], ['color', 'Colour']], () => project.bg, (v) => { project.bg = v; change(false); }),
      project.bg === 'color' ? h('label', { class: 'pe-row' }, h('span', {}, 'Background colour'), h('input', { type: 'color', value: project.bgColor, oninput: (e) => { project.bgColor = e.target.value; saveDraft(); if (!playing) eng.draw(curT); } })) : null,
      sel2('Transition', TRANSITIONS, () => project.transition, (v) => { project.transition = v; }),
      project.transition !== 'cut' ? slider('Transition length', () => project.transLen, (v) => { project.transLen = v; }, 0.2, 2, 0.1, (v) => `${v}s`) : null,
      sel2('Look', Object.entries(FILTER_NAMES), () => project.filter, (v) => { project.filter = v; }),
      check('Slow zoom on photos', () => project.kenburns, (v) => { project.kenburns = v; change(false); }),
      check('Title card at the start', () => project.titleOn, (v) => { project.titleOn = v; change(true); drawInspector(); })].filter(Boolean));
    if (project.titleOn) {
      const t1 = h('input', { class: 'sel', placeholder: 'Title', value: project.title }), t2 = h('input', { class: 'sel', placeholder: 'Subtitle (optional)', value: project.subtitle });
      t1.addEventListener('change', () => { project.title = t1.value; change(true); }); t2.addEventListener('change', () => { project.subtitle = t2.value; change(true); });
      proj.append(t1, t2);
    }
    inspector.append(box, proj);
  }

  // drag text straight on the preview
  let tdrag = null;
  canvas.addEventListener('pointerdown', (e) => {
    const r = canvas.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * canvas.width, py = ((e.clientY - r.top) / r.height) * canvas.height;
    const hit = [...(eng?.textBoxes || [])].reverse().find((b) => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h);
    if (!hit) return;
    if (playing) stop();
    const t = project.texts.find((x) => x.id === hit.id); if (!t) return;
    if (!(sk === 'text' && sid === t.id)) select('text', t.id);
    tdrag = { t, sx: e.clientX, sy: e.clientY, ox: t.x, oy: t.y, r };
    try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!tdrag) return;
    tdrag.t.x = Math.max(0.02, Math.min(0.98, tdrag.ox + (e.clientX - tdrag.sx) / tdrag.r.width));
    tdrag.t.y = Math.max(0.02, Math.min(0.98, tdrag.oy + (e.clientY - tdrag.sy) / tdrag.r.height));
    eng.draw(curT);
  });
  const endTdrag = () => { if (tdrag) { tdrag = null; saveDraft(); } };
  canvas.addEventListener('pointerup', endTdrag); canvas.addEventListener('pointercancel', endTdrag);

  // ---------- export ----------
  function openExport() {
    if (!project.clips.length) { toast('Add some clips first.'); return; }
    if (playing) stop();
    const q = h('select', { class: 'sel' }, h('option', { value: '1' }, 'Full quality (1080p)'), h('option', { value: '0.667' }, 'Smaller file (720p)'));
    const dest = h('select', { class: 'sel' }, h('option', { value: 'save' }, 'Save to this PC'), h('option', { value: 'upload' }, 'Upload to Immich'), h('option', { value: 'both' }, 'Both'));
    const bar = h('div', { class: 'xp-bar' }, h('i')), status = h('div', { class: 'xp-status' }, 'Ready');
    let cancel = false, running = false;
    const go = h('button', { class: 'btn primary' }, 'Start export'), close = h('button', { class: 'btn' }, 'Close');
    const total = Math.round((eng?.total || 0));
    const modal = h('div', { class: 'modal' }, h('div', { class: 'modal-card' },
      h('h2', {}, 'Export video'),
      h('p', { class: 'lead' }, `It’s recorded in real time, so this takes about ${fmtDuration(total)}. Keep this window open and in front.`),
      h('div', { class: 'pe-row' }, h('span', {}, 'Quality'), q), h('div', { class: 'pe-row' }, h('span', {}, 'When it’s done'), dest),
      bar, status, h('div', { class: 'modal-actions' }, close, go)));
    document.getElementById('overlay-root').append(modal);
    close.onclick = () => { if (running) cancel = true; else modal.remove(); };
    go.onclick = async () => {
      running = true; go.disabled = true; q.disabled = dest.disabled = true; close.textContent = 'Cancel';
      try {
        const r = await exportProject(project, { scale: Number(q.value), shouldCancel: () => cancel, onProgress: (f, t) => { bar.firstChild.style.width = `${Math.round(f * 100)}%`; if (t) status.textContent = t; } });
        status.textContent = 'Saving…';
        const data = await r.blob.arrayBuffer();
        const name = `${(project.name || 'My video').replace(/[\\/:*?"<>|]+/g, ' ').trim()}.${r.ext}`;
        const msgs = [];
        if (dest.value !== 'upload') { const p = await window.bridge.saveFile({ name, data, filters: [{ name: r.ext.toUpperCase(), extensions: [r.ext] }] }); if (p) { msgs.push(`Saved — ${p}`); window.bridge.reveal(p); } }
        if (dest.value !== 'save') { status.textContent = 'Uploading to Immich…'; const u = await window.bridge.uploadAsset({ name, data, mime: r.blob.type, createdAt: Date.now() }); msgs.push(u?.status === 'duplicate' ? 'Immich already has this video.' : 'Uploaded to Immich as a new video.'); }
        modal.remove(); if (msgs.length) toast(msgs.join('  ·  '));
      } catch (e) {
        running = false; go.disabled = false; q.disabled = dest.disabled = false; close.textContent = 'Close';
        status.textContent = e.message === 'cancelled' ? 'Cancelled.' : (/403|permission/i.test(e.message) ? `Immich refused the upload: your API key needs the “asset.upload” permission. (${e.message})` : `Export failed: ${e.message}`);
      }
    };
  }

  // ---------- keys, boot ----------
  const onKey = (e) => {
    if (e.target.matches?.('input, textarea, select')) return;
    if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && sk) { e.preventDefault(); removeSelected(); }
    else if (e.key === 's' || e.key === 'S') splitAtPlayhead();
  };
  document.addEventListener('keydown', onKey);
  playBtn.innerHTML = icon('play', 22);
  await rebuildEngine();
  if (restored) toast('Restored your last project');
  return { title: 'Video Creator', back: '#/studio', destroy: () => { dead = true; document.removeEventListener('keydown', onKey); eng?.dispose(); project.clips.forEach((c) => c.objectUrl && URL.revokeObjectURL(c.objectUrl)); project.audios.forEach((a) => a.url && URL.revokeObjectURL(a.url)); } };
}
