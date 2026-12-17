import { h, icon, toast, plural, fmtDuration, parseDuration, t } from '../util.js';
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

export const newProject = () => ({ name: 'My video', aspect: '9:16', transition: 'fade', transLen: 0.7, filter: 'none', kenburns: true, titleOn: false, title: '', subtitle: '', bg: 'blur', bgColor: '#000000', audios: [], texts: [], clips: [], beatSync: null, beats: [] });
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

// ======================= beat finder =======================
// Finds the beats of a song: how sharply the sound gets louder (mostly the bass) gives an "onset" curve, its
// rhythm gives the tempo, and a best-path search then places one beat per period on the strongest hits.
export function findBeats(audio) {
  const sr = audio.sampleRate, ch = audio.getChannelData(0), FPS = 100, hop = Math.round(sr / FPS), n = Math.floor(ch.length / hop);
  if (n < FPS * 2) return { beats: [], bpm: 0, bass: [], hits: [] };
  const low = new Float32Array(n), full = new Float32Array(n), a = 1 - Math.exp(-2 * Math.PI * 160 / sr);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    let el = 0, ef = 0;
    for (let j = i * hop, e = j + hop; j < e; j++) { const v = ch[j]; lp += a * (v - lp); el += lp * lp; ef += v * v; }
    low[i] = Math.log1p(200 * Math.sqrt(el / hop)); full[i] = Math.log1p(200 * Math.sqrt(ef / hop));
  }
  const raw = new Float32Array(n), pre = new Float64Array(n + 1);
  for (let i = 1; i < n; i++) raw[i] = Math.max(0, low[i] - low[i - 1]) + 0.6 * Math.max(0, full[i] - full[i - 1]);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + raw[i];
  const on = new Float32Array(n), W = FPS / 2; let sd = 0;
  for (let i = 0; i < n; i++) { const lo = Math.max(0, i - W), hi = Math.min(n, i + W); const v = Math.max(0, raw[i] - (pre[hi] - pre[lo]) / (hi - lo)); on[i] = v; sd += v * v; }
  sd = Math.sqrt(sd / n); if (!(sd > 1e-6)) return { beats: [], bpm: 0, bass: [], hits: [] };
  for (let i = 0; i < n; i++) on[i] /= sd;
  // single hits: the moments a curve jumps well above its surroundings, as [time, strength] (strength 1 = a typical jump)
  const peaksOf = (cv) => {
    const out = [];
    for (let i = 2; i < n - 2; i++) { const v = cv[i]; if (v > 0 && v >= cv[i - 1] && v >= cv[i - 2] && v > cv[i + 1] && v >= cv[i + 2]) out.push([i / FPS, v]); }
    const vals = out.map((x) => x[1]).sort((x, y) => x - y), ref = vals[Math.floor(vals.length * 0.9)] || 1; // 1 = a big hit for this song
    for (const x of out) x[1] /= ref;
    return out;
  };
  const lowOn = new Float32Array(n); { const q = new Float64Array(n + 1); for (let i = 1; i < n; i++) { lowOn[i] = Math.max(0, low[i] - low[i - 1]); q[i + 1] = q[i] + lowOn[i]; } q[1] = 0;
    for (let i = 0; i < n; i++) { const lo = Math.max(0, i - W), hi = Math.min(n, i + W); lowOn[i] = Math.max(0, lowOn[i] - 1.5 * (q[hi] - q[lo]) / (hi - lo)); } }
  const bass = peaksOf(lowOn), hits = peaksOf(on);
  // tempo: the lag at which the onset curve best repeats, between 60 and 200 BPM, leaning towards ~120
  let best = -1, P = 50;
  for (let L = Math.round(FPS * 60 / 200); L <= FPS; L++) {
    let sum = 0; for (let i = 0; i + 2 * L < n; i++) sum += on[i] * (on[i + L] + 0.5 * on[i + 2 * L]);
    const wgt = Math.exp(-0.5 * (Math.log2(60 * FPS / L / 120) / 0.9) ** 2);
    if (sum * wgt > best) { best = sum * wgt; P = L; }
  }
  // best path: each beat sits on a strong onset, about one period after the beat before it
  const loc = new Float32Array(n); for (let i = 1; i < n - 1; i++) loc[i] = 0.25 * on[i - 1] + 0.5 * on[i] + 0.25 * on[i + 1];
  const dMin = Math.max(1, Math.round(P / 2)), dMax = 2 * P, pen = new Float32Array(dMax + 1);
  for (let d = dMin; d <= dMax; d++) pen[d] = -100 * Math.log(d / P) ** 2;
  const cum = new Float32Array(n), back = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    let bv = -Infinity, bi = -1;
    for (let d = dMin; d <= dMax && i - d >= 0; d++) { const v = cum[i - d] + pen[d]; if (v > bv) { bv = v; bi = i - d; } }
    if (bi >= 0 && bv > 0) { cum[i] = loc[i] + bv; back[i] = bi; } else cum[i] = loc[i];
  }
  let end = n - 1; for (let i = Math.max(0, n - P); i < n; i++) if (cum[i] > cum[end]) end = i;
  const beats = []; for (let i = end; i >= 0; i = back[i]) beats.push(i / FPS);
  beats.reverse();
  if (beats.length < 8) return { beats: [], bpm: 0, bass, hits };
  const gaps = beats.slice(1).map((t, i) => t - beats[i]).sort((x, y) => x - y);
  return { beats, bpm: Math.round(60 / gaps[gaps.length >> 1]), bass, hits };
}

const HIT_LEVEL = { few: 0.7, some: 0.35, all: 0.12 }; // how strong a hit must be to count, against a big one for this song
/** The moments in the song (song time) that photos may change on, for the chosen way of following the music. */
export function syncPoints(w, bs) {
  const mode = bs.mode || 'beat';
  if (mode === 'beat') return w.beats || [];
  const thr = HIT_LEVEL[bs.level] ?? HIT_LEVEL.some;
  return (mode === 'bass' ? w.bass : w.hits).filter(([, v]) => v >= thr).map(([t]) => t);
}

// ======================= opening a ready-made project =======================
// Other pages (One-click reel, Growing up, Year in review) build a project and hand it over here.
let pending = null;
export function openInVideoCreator(project, note = '') {
  pending = { project, note };
  location.hash = '#/studio/video';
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
      if (it.bmp && p.kenburns && !seg.clip.focus) k *= 1 + 0.06 * Math.min(1, local / Math.max(0.1, seg.len));
      k *= this.pulse || 1; // beat sync: a small zoom kick on every beat
      let x0 = (W - f.w * k) / 2, y0 = (H - f.h * k) / 2;
      const fo = seg.clip.focus;
      if (fo && it.bmp) { // face lined up: the same size, in the same spot, on every photo
        const face = Math.max(fo.w * f.w, fo.h * f.h, 1);
        k = (Math.min(W, H) * 0.34 / face) * (this.pulse || 1);
        x0 = W / 2 - (fo.x + fo.w / 2) * f.w * k; y0 = H * 0.44 - (fo.y + fo.h / 2) * f.h * k;
      }
      ctx.filter = FILTER_CSS[p.filter] || 'none';
      ctx.drawImage(f.src, x0, y0, f.w * k, f.h * k);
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
    this.pulse = 1;
    if (p.beatSync?.pulse && p.beats?.length) { // time since the last beat -> a zoom that snaps in and eases out
      const bt = p.beats; let lo = 0, hi = bt.length - 1, last = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (bt[m] <= t) { last = m; lo = m + 1; } else hi = m - 1; }
      if (last >= 0) this.pulse = 1 + 0.045 * Math.exp(-(t - bt[last]) * 9);
    }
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

// ======================= continue a saved video? =======================
function askDraft(d) {
  return new Promise((resolve) => {
    const lib = d.clips.filter((c) => c.assetId);
    const mins = d.savedAt ? Math.round((Date.now() - d.savedAt) / 60000) : null;
    const when = mins == null ? '' : mins < 2 ? 'just now' : mins < 60 ? `${mins} minutes ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} hours ago` : `${Math.round(mins / 1440)} days ago`;
    const len = d.clips.reduce((t, c) => t + (c.kind === 'photo' ? c.dur || 0 : Math.max(0, (c.tOut || 0) - (c.tIn || 0))), 0);
    const done = (v) => { modal.remove(); resolve(v); };
    const modal = h('div', { class: 'modal' }, h('div', { class: 'modal-card vc-draft' },
      h('div', { class: 'vc-draftpics' }, lib.slice(0, 4).map((c) => h('img', { src: thumbUrl(c.assetId), alt: '' })), lib.length ? null : h('i', { html: icon('film', 34) })),
      h('h2', {}, 'Continue your last video?'),
      h('p', { class: 'lead' }, h('b', {}, d.name || 'My video'), ` · ${d.clips.length} ${d.clips.length === 1 ? 'clip' : 'clips'} · ${fmtDuration(len)}${when ? ` · edited ${when}` : ''}`),
      h('div', { class: 'modal-actions' },
        h('button', { class: 'btn', onclick: () => done(false) }, 'Start a new video'),
        h('button', { class: 'btn primary', onclick: () => done(true) }, 'Continue editing')),
      h('p', { class: 'vc-draftnote' }, 'Starting a new video keeps this one until you add something to the new one.')));
    document.getElementById('overlay-root').append(modal);
    modal.querySelector('.btn.primary').focus();
  });
}

// ======================= the view =======================
export async function videoCreatorView(el) {
  let project = newProject();
  let restored = false;
  const handed = pending; pending = null;
  if (handed) project = { ...newProject(), ...handed.project };
  else {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch { /* ignore a corrupt draft */ }
    // a saved video: ask whether to carry on with it or start a new one (the saved one stays until something new is made)
    if (d && Array.isArray(d.clips) && d.clips.length && await askDraft(d)) { project = { ...newProject(), ...d, clips: d.clips }; restored = true; }
  }
  project.clips.forEach((c) => { if (!c.id) c.id = newId(); });
  if (!Array.isArray(project.audios)) project.audios = project.music === 'ambient' ? [{ id: newId(), kind: 'ambient', name: 'Generated ambient', start: 0, end: null, off: 0, fi: 1, fo: 2, vol: 0.6 }] : [];
  if (!Array.isArray(project.texts)) project.texts = [];
  if (!project.clips.length) { project.texts = []; project.audios = []; } // nothing to put them on
  if (!handed) { project.beatSync = null; project.beats = []; } // songs from files aren't kept in a draft, so neither is their beat sync

  // what is selected: a video 'clip', a 'text' overlay or an 'audio' block
  let sk = project.clips.length ? 'clip' : null, sid = project.clips[0]?.id || null;
  let curT = 0, playing = false, dead = false, lanePh = null;
  const thumbs = new Map(); // clip id -> poster data URL (local video files)
  const blobs = new Set(); const blobOf = (f) => { const u = URL.createObjectURL(f); blobs.add(u); return u; };
  for (const x of [...project.clips, ...project.audios]) for (const u of [x.objectUrl, x.url]) if (u?.startsWith('blob:')) blobs.add(u); // handed over by another page
  const waves = new Map();  // audio url -> { peaks, dur }
  const selClip = () => (sk === 'clip' ? project.clips.find((c) => c.id === sid) : null);
  const selTxt = () => (sk === 'text' ? project.texts.find((c) => c.id === sid) : null);
  const selAud = () => (sk === 'audio' ? project.audios.find((c) => c.id === sid) : null);

  // ---------- DOM ----------
  const root = h('div', { class: 'vc' });
  el.append(root);
  const canvas = document.createElement('canvas'); canvas.className = 'vc-canvas';
  const fileInp = h('input', { type: 'file', multiple: true, accept: 'image/*,video/*', style: { display: 'none' }, onchange: (e) => { addFiles([...e.target.files]); e.target.value = ''; } });
  const emptyBox = h('div', { class: 'vc-emptystage' },
    h('div', { class: 'vc-emptyico', html: icon('film', 34) }),
    h('b', {}, 'Start your video'),
    h('span', {}, 'Add photos and clips, then music and text.'),
    h('button', { class: 'btn primary', onclick: () => addFromLibrary() }, 'Add photos & videos'),
    h('button', { class: 'btn glass', onclick: () => fileInp.click() }, window.bridge.web ? 'From this device' : 'From this PC'));
  const frame = h('div', { class: 'vc-frame empty' }, canvas, h('div', { class: 'vc-bigplay', html: icon('play', 30) }), emptyBox);
  const stageBox = h('div', { class: 'vc-stage' }, frame);
  const playBtn = h('button', { class: 'icon-btn big vc-play', title: 'Play / pause (Space)', onclick: () => togglePlay() });
  const timeLbl = h('span', { class: 'vc-time' }, '0:00 / 0:00');
  const scrub = h('input', { type: 'range', class: 'vc-scrub', min: 0, max: 1000, value: 0 });
  const timeline = h('div', { class: 'vc-tl2' });
  const inspector = h('div', { class: 'vc-insp' });
  const sheetShade = h('div', { class: 'vc-sheetshade', onclick: () => root.classList.remove('insp-open') }); // behind the settings sheet on phones
  const nameInp = h('input', { class: 'vc-name', value: project.name, placeholder: 'Project name', title: 'Rename your video', oninput: (e) => { project.name = e.target.value; saveDraft(); } });
  const SHAPES = [['9:16', 'Reel', 9 / 16, 'Tall video for Reels and Stories'], ['16:9', 'Wide', 16 / 9, 'Wide video for TV and YouTube'], ['1:1', 'Square', 1, 'Square video'], ['4:5', 'Portrait', 4 / 5, 'Portrait video for feeds']];
  const shapeBtns = h('div', { class: 'seg vc-shape' });
  const drawShape = () => shapeBtns.replaceChildren(...SHAPES.map(([a, l, r, tip]) => h('button', { type: 'button', class: project.aspect === a ? 'on' : '', title: `${tip} (${a})`, onclick: () => { if (project.aspect === a) return; project.aspect = a; drawShape(); rebuildEngine(); saveDraft(); } }, h('i', { class: 'shp', style: { aspectRatio: String(r) } }), l)));
  const lenLbl = h('span', { class: 'vc-len' });
  const exportBtn = h('button', { class: 'btn primary vc-export', onclick: () => openExport() }, 'Export video');
  async function addFromLibrary() { const r = await pickAssets({ title: 'Add photos and videos', multiple: true }); if (r) addAssets(r); }
  const railBtn = (ic, label, title, fn, cls) => h('button', { class: `vc-rb ${cls}`, title, onclick: fn }, h('i', { html: icon(ic, 20) }), h('span', {}, label));
  const rail = h('div', { class: 'vc-rail' },
    railBtn('photos', 'Library', 'Add photos and videos from your Immich library', () => addFromLibrary(), 'media'),
    railBtn('upload', window.bridge.web ? 'Files' : 'This PC', 'Add photos and videos from this device', () => fileInp.click(), 'media'),
    railBtn('music', 'Music', 'Add a song and choose which part of it plays', () => openMusic(), 'aud'),
    railBtn('text', 'Text', 'Add text at the playhead', () => addText(), 'txt'),
    railBtn('beat', 'Beat sync', 'Change photos in time with the beat of your song', () => openBeatSync(), 'beat'),
    fileInp);

  drawShape();
  root.append(
    h('div', { class: 'vc-top' },
      h('button', { class: 'vc-close', title: 'Close the editor', html: icon('close', 20), onclick: () => { location.hash = '#/studio'; } }), // phones only: the editor covers the whole screen there
      nameInp, shapeBtns, lenLbl,
      h('button', { class: 'btn', title: 'Start a new, empty video', onclick: () => { if (!project.clips.length || confirm('Clear the whole project?')) { stop(); const keep = project.aspect; project = newProject(); project.aspect = keep; project.name = nameInp.value; sk = sid = null; curT = 0; rebuildEngine(); saveDraft(); } } }, 'New'),
      exportBtn),
    h('div', { class: 'vc-main' },
      rail,
      h('div', { class: 'vc-previewcol' }, stageBox,
        h('div', { class: 'vc-transport' }, playBtn, timeLbl, scrub)),
      inspector),
    timeline);

  // ---------- engine ----------
  let eng = null;
  const previewSize = () => { const [w, h2] = ASPECTS[project.aspect]; const k = 960 / Math.max(w, h2); return [Math.round(w * k), Math.round(h2 * k)]; };
  // the preview is a rounded "phone" frame, sized to fit the stage whatever the video shape
  function fitFrame() {
    const pad = window.innerWidth <= 900 ? 0 : 28; // on a phone the video goes edge to edge
    const [w, h2] = previewSize(), bw = stageBox.clientWidth - pad, bh = stageBox.clientHeight - pad;
    if (bw <= 0 || bh <= 0) return;
    const k = Math.min(bw / w, bh / h2);
    frame.style.width = `${Math.floor(w * k)}px`; frame.style.height = `${Math.floor(h2 * k)}px`;
  }
  const frameRO = new ResizeObserver(fitFrame); frameRO.observe(stageBox);
  async function rebuildEngine() {
    eng?.dispose(); drawShape();
    const [w, h2] = previewSize(); canvas.width = w; canvas.height = h2;
    fitFrame();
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
    frame.classList.toggle('playing', playing); frame.classList.toggle('empty', !project.clips.length);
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
    drawTimeline(); drawInspector();
  }

  // ---------- project edits ----------
  let saveT = 0;
  function saveDraft() {
    clearTimeout(saveT);
    saveT = setTimeout(writeDraft, 400);
  }
  function writeDraft() {
    saveT = 0; record();
    {
      try { // clips and audio files from this PC can't be restored later, so only library clips and generated ambience are kept
        const slim = { ...project, savedAt: Date.now(), clips: project.clips.filter((c) => !c.file).map(({ objectUrl, file, ...c }) => c), audios: project.audios.filter((a) => a.kind === 'ambient').map(({ url, ...a }) => a) };
        localStorage.setItem(DRAFT_KEY, JSON.stringify(slim));
      } catch { /* storage unavailable */ }
    }
  }
  // undo / redo: a copy of the whole project after each edit (typing and dragging settle into one step)
  const hist = { past: [], future: [], last: null };
  const sig = () => JSON.stringify(project, (k, v) => (v instanceof Blob ? `file:${v.name}:${v.size}` : k === 'beats' ? undefined : v));
  function record() {
    const now = sig();
    if (hist.last?.sig === now) return;
    if (hist.last) { hist.past.push(hist.last); if (hist.past.length > 150) hist.past.shift(); hist.future = []; }
    hist.last = { sig: now, p: structuredClone(project) };
    if (!dead) drawToolbar();
  }
  function flushSave() { if (saveT) { clearTimeout(saveT); saveT = 0; writeDraft(); } }
  async function travel(back) {
    flushSave();
    const from = back ? hist.past : hist.future, to = back ? hist.future : hist.past;
    if (!from.length) { toast(back ? 'Nothing to undo' : 'Nothing to redo'); return; }
    if (playing) stop();
    to.push(hist.last); hist.last = from.pop();
    const p = structuredClone(hist.last.p), newShape = p.aspect !== project.aspect;
    for (const k of Object.keys(project)) delete project[k];
    Object.assign(project, p); // the same object, so the preview engine keeps its loaded pictures
    const found = sk === 'clip' ? project.clips : sk === 'text' ? project.texts : sk === 'audio' ? project.audios : [];
    if (!found.some((x) => x.id === sid)) { sk = sid = null; }
    nameInp.value = project.name || '';
    applyBeatSync(); writeDraft();
    if (newShape) await rebuildEngine(); else await refresh(true);
    toast(back ? 'Undone' : 'Redone');
  }
  const undo = () => travel(true), redo = () => travel(false);
  const change = async (full) => { applyBeatSync(); saveDraft(); if (full) await refresh(); else { eng.layout(); updateTime(); drawTimeline(); drawInspector(); await eng.seek(curT); } };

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
      const clip = { id: newId(), kind: video ? 'video' : 'photo', file: f, objectUrl: blobOf(f), name: f.name, dur: 4, tIn: 0, tOut: 0, srcDur: 0, caption: '', volume: 1 };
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
  async function addAudio({ name, url }) {
    if (!project.clips.length) { toast('Add some photos or videos first, then add music.'); return; }
    const dur = await audioLen(url), total = eng.total;
    const s0 = project.audios.length ? startHere() : 0; // the first song covers the video from the start
    const end = !dur || s0 + dur >= total - 0.05 ? null : s0 + dur;
    const b = { id: newId(), kind: 'file', name, url, srcDur: dur, start: s0, end, off: 0, fi: 1, fo: 2, vol: 0.8 };
    project.audios.push(b); sk = 'audio'; sid = b.id;
    await change(false);
    if (dur > blockEnd(b, total) - b.start + 0.5) openSection(b, true); // longer than its slot: let them pick the part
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
    else if (sk === 'audio') { project.audios = project.audios.filter((x) => x.id !== sid); sk = sid = null; change(false); }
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
  let dragId = null, zoom = 1, pps = 40, lastDown = { id: null, t: 0 };
  const tbar = h('div', { class: 'vc-tbar' });
  const tlScroll = h('div', { class: 'vc-tls' });
  timeline.append(tbar, tlScroll);
  const WPS = 20; // waveform samples per second
  const fitPps = () => Math.max(10, ((timeline.clientWidth || 900) - 28) / Math.max(eng?.total || 1, 1));
  const waveJobs = new Map(); // audio url -> promise of { peaks, dur }
  function ensureWave(url) {
    if (!waveJobs.has(url)) waveJobs.set(url, (async () => {
      try {
        const buf = await (await fetch(url)).arrayBuffer();
        const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(buf);
        const ch = audio.getChannelData(0), n = Math.max(1, Math.ceil(audio.duration * WPS)), block = Math.max(1, Math.floor(ch.length / n));
        const peaks = new Float32Array(n); let max = 0.0001;
        for (let i = 0; i < n; i++) { let m = 0; const end = Math.min(ch.length, (i + 1) * block); for (let j = i * block; j < end; j += 3) { const v = Math.abs(ch[j]); if (v > m) m = v; } peaks[i] = m; if (m > max) max = m; }
        for (let i = 0; i < n; i++) peaks[i] /= max;
        const w = { peaks, dur: audio.duration, ...findBeats(audio) }; waves.set(url, w);
        if (!dead) { if (project.beatSync) change(false); else drawTracks(); }
        return w;
      } catch { return { peaks: null, dur: 0 }; } // undecodable audio: the block just shows without a waveform
    })());
    return waveJobs.get(url);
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

  const TIPS = {
    clip: 'Drag a clip’s edges to trim it · drag the clip to reorder',
    text: 'Drag to move, drag the edges to set how long it shows · drag the text in the preview to place it',
    audio: 'Drag to move, drag the edges to trim · double-click to choose which part of the song plays',
  };
  function drawToolbar() {
    const zoomInp = h('input', { type: 'range', min: 1, max: 6, step: 0.25, value: zoom, title: 'Zoom the timeline' });
    zoomInp.addEventListener('input', () => { zoom = Number(zoomInp.value); drawTracks(); });
    const tb = (ic, label, title, fn, off, cls = '') => h('button', { class: `vc-tb ${cls}`, title, disabled: !!off, onclick: fn }, h('i', { html: icon(ic, 14) }), label);
    const au = selAud();
    tbar.replaceChildren(...[
      tb('undo', '', 'Undo (Ctrl+Z)', undo, !hist.past.length, 'vc-icon'),
      tb('redo', '', 'Redo (Ctrl+Y)', redo, !hist.future.length, 'vc-icon'),
      tb('scissors', 'Split', 'Cut the selected clip, text or song at the playhead (S)', splitAtPlayhead, !sk),
      tb('trash', 'Delete', 'Delete the selected item (Delete)', removeSelected, !sk),
      tb('edit', sk ? 'Edit' : 'Settings', 'Settings for the selected item and the whole video', () => root.classList.toggle('insp-open'), false, 'vc-phone'),
      au?.kind === 'file' ? tb('music', 'Choose part of song', 'Pick which part of this song plays', () => openSection(au), false, 'aud') : null,
      h('span', { class: 'vc-tip' }, TIPS[sk] || 'Click a clip, text or song to edit it'),
      h('span', { class: 'vc-zoom' }, h('span', {}, 'Zoom'), zoomInp)].filter(Boolean));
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
      if (project.beatSync) { change(true); return; } // the song moved, so its beats did too
      saveDraft(); drawTracks(); drawInspector(); if (!playing) eng.draw(curT);
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    drawTimeline(); drawInspector();
  }

  function drawTracks() {
    lanePh = null;
    const total = eng?.total || 0;
    if (!project.clips.length || !total) {
      tlScroll.replaceChildren(h('p', { class: 'pe-hint vc-empty' }, 'Your clips, text and music will line up here. Add photos or videos to begin.'));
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
    eng.segs.forEach((s, si) => {
      const next = eng.segs[si + 1], shown = (next ? next.start : s.end) - s.start; // each tile runs to where the next clip takes over, so tiles never hide each other
      const clip = s.clip, bg = thumbs.get(clip.id) || (clip.assetId ? thumbUrl(clip.assetId) : '');
      const tile = h('div', { class: `vc-clip${sk === 'clip' && clip.id === sid ? ' on' : ''}`, draggable: 'true', style: { left: px(s.start), width: `${Math.max(8, Math.round(shown * pps) - 4)}px`, backgroundImage: bg ? `url("${bg}")` : '' } },
        h('span', { class: 'vc-cn' }, clip.kind === 'video' ? h('i', { html: icon('video', 10) }) : null, String(si + 1)),
        h('span', { class: 'vc-cd' }, s.len < 10 ? `${s.len.toFixed(1)}s` : fmtDuration(s.len)),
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
      if (si > 0) vtrack.append(h('i', { class: `vc-join${s.ov > 0 ? ' tr' : ''}`, title: s.ov > 0 ? 'Transition between these clips' : 'Cut between these clips', style: { left: `${Math.round(s.start * pps) - 2}px` } }));
    });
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
        const b = arr.find((x) => x.id === segEl.dataset.id); if (!b) return;
        // the tracks are redrawn on every press, so a double-click is spotted here by hand
        const now = performance.now(), twice = lastDown.id === b.id && now - lastDown.t < 400; lastDown = { id: b.id, t: now };
        if (twice && kind === 'audio' && b.kind === 'file') { ev.preventDefault(); select('audio', b.id); openSection(b); return; }
        blockDrag(ev, b, ev.target.dataset.m || 'move', kind);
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
    inspector.replaceChildren(h('button', { class: 'vc-inspclose vc-phone', onclick: () => root.classList.remove('insp-open') }, 'Done'));
    const c = selClip(), tx = selTxt(), au = selAud();
    const box = h('div', { class: 'vc-box' });
    if (c) {
      box.append(h('div', { class: 'pe-sub' }, c.kind === 'video' ? 'Video clip' : 'Photo'), h('div', { class: 'vc-cname' }, c.name));
      if (c.kind === 'photo' && project.beatSync?.auto) box.append(h('p', { class: 'pe-hint' }, 'Beat sync sets how long this photo shows. Turn it off on the song to set lengths by hand.'));
      else if (c.kind === 'photo') box.append(slider('Duration', () => c.dur, (v) => { c.dur = v; }, 0.5, 15, 0.5, (v) => `${v}s`));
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
      box.append(h('div', { class: 'pe-sub' }, au.kind === 'ambient' ? 'Ambient music' : 'Song'), h('div', { class: 'vc-cname' }, au.name));
      if (au.kind === 'file') {
        const len = blockEnd(au, eng.total) - au.start, song = waves.get(au.url)?.dur || au.srcDur || 0;
        box.append(h('div', { class: 'vc-part' },
          h('span', {}, `Plays ${fmtDuration(au.off || 0)} – ${fmtDuration((au.off || 0) + len)}${song ? ` of ${fmtDuration(song)}` : ''}`),
          h('button', { class: 'btn primary', onclick: () => openSection(au) }, h('i', { html: icon('music', 15) }), 'Choose part of song')));
      }
      if (au.kind === 'file') {
        const bs = project.beatSync?.id === au.id ? project.beatSync : null, bpm = waves.get(au.url)?.bpm;
        box.append(h('div', { class: 'vc-part beat' },
          h('span', {}, bs ? `${t('Beat sync is on:')} ${beatLabel(bs)}${bpm && (bs.mode || 'beat') === 'beat' ? ` (${bpm} BPM)` : ''}` : 'Change photos in time with this song'),
          h('div', { class: 'pe-btnrow' },
            h('button', { class: 'btn primary', onclick: () => openBeatSync(au) }, h('i', { html: icon('beat', 15) }), bs ? 'Beat options' : 'Match photos to the beat'),
            bs ? h('button', { class: 'btn', onclick: () => { project.beatSync = null; change(false); } }, 'Turn off') : null)));
      }
      box.append(
        lslider('Volume', () => Math.round((au.vol ?? 1) * 100), (v) => { au.vol = v / 100; }, 0, 100, 1, (v) => `${v}%`),
        lslider('Fade in', () => au.fi, (v) => { au.fi = v; }, 0, 8, 0.5, (v) => `${v}s`),
        lslider('Fade out', () => au.fo, (v) => { au.fo = v; }, 0, 8, 0.5, (v) => `${v}s`),
        h('p', { class: 'pe-hint' }, 'On the timeline, drag the song to move it and drag its edges to make it shorter or longer.'),
        h('div', { class: 'pe-btnrow' },
          h('button', { class: 'btn', onclick: () => { au.start = 0; au.end = null; au.off = 0; change(false); } }, 'Fit to whole video'),
          h('button', { class: 'btn', onclick: splitAtPlayhead }, 'Split'),
          h('button', { class: 'btn', onclick: () => removeSelected() }, 'Delete')));
    } else box.append(h('div', { class: 'pe-sub' }, 'Nothing selected'), h('p', { class: 'pe-hint' }, 'Click a clip, a text or a song on the timeline to edit it. Use the round buttons on the left to add photos, videos, music and text.'));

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
    if (!sheetShade.isConnected) root.append(sheetShade);
  }

  // drag text straight on the preview
  let tdrag = null, onText = false;
  canvas.addEventListener('click', () => { if (!onText) togglePlay(); }); // like Reels: tap the video to play or pause
  canvas.addEventListener('pointerdown', (e) => {
    const r = canvas.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * canvas.width, py = ((e.clientY - r.top) / r.height) * canvas.height;
    const hit = [...(eng?.textBoxes || [])].reverse().find((b) => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h);
    onText = !!hit;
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

  // ---------- music: pick a song, then pick the part of it that plays ----------
  async function openMusic() {
    if (!project.clips.length) { toast('Add some photos or videos first, then add music.'); return; }
    if (playing) stop();
    let tracks = [];
    const close = () => modal.remove();
    const list = h('div', { class: 'vc-mlist' });
    const q = h('input', { class: 'vc-msearch', placeholder: 'Search your songs', oninput: () => paint() });
    const pcInp = h('input', { type: 'file', accept: 'audio/*', style: { display: 'none' }, onchange: (e) => { const f = e.target.files[0]; if (!f) return; close(); addAudio({ name: f.name.replace(/\.[^.]+$/, ''), url: blobOf(f) }); } });
    const paint = () => {
      const s = q.value.trim().toLowerCase(), hits = tracks.filter((t) => !s || t.name.toLowerCase().includes(s));
      q.style.display = tracks.length > 6 ? '' : 'none';
      list.replaceChildren(...(hits.length
        ? hits.slice(0, 300).map((t) => h('button', { class: 'vc-mrow', onclick: () => { close(); addAudio(t); } }, h('i', { html: icon('music', 16) }), h('span', {}, t.name), h('em', {}, 'Use')))
        : [h('p', { class: 'pe-hint vc-mnone' }, tracks.length ? 'No song matches.' : window.bridge.web ? '' : 'Choose your music folder and its songs will be listed here.')]));
    };
    const load = async () => { try { tracks = (await window.bridge.listMusic()) || []; } catch { tracks = []; } paint(); };
    const src = (ic, title, sub, fn) => h('button', { class: 'vc-msrc', onclick: fn }, h('i', { html: icon(ic, 20) }), h('span', {}, h('b', {}, title), h('small', {}, sub)));
    const modal = h('div', { class: 'modal', onclick: (e) => { if (e.target === modal) close(); } }, h('div', { class: 'modal-card vc-music' },
      h('h2', {}, 'Add music'), h('p', { class: 'lead' }, 'Pick a song, then choose which part of it plays.'),
      h('div', { class: 'vc-msrcs' },
        src('upload', window.bridge.web ? 'Song from this device' : 'Song from this PC', 'MP3, M4A, WAV…', () => pcInp.click()),
        window.bridge.web ? null : src('folder', 'Music folder', 'Choose where your songs are', async () => { try { await window.bridge.pickMusicFolder(); } catch { /* cancelled */ } load(); }),
        src('memories', 'Soft ambient', 'Made for you, no file needed', () => { close(); addAmbient(); })),
      pcInp, q, list,
      h('div', { class: 'modal-actions' }, h('button', { class: 'btn', 'data-modal-close': true, onclick: close }, 'Close'))));
    document.getElementById('overlay-root').append(modal);
    paint(); load();
  }

  // ---------- beat sync: photos change on the beats of a song ----------
  const beatLabel = (bs) => t((bs.mode || 'beat') === 'beat' ? `a new photo every ${bs.every === 1 ? 'beat' : `${bs.every} beats`}` : bs.mode === 'bass' ? 'a new photo on the bass hits' : 'a new photo on the strong hits');
  /** Works out where the song's beats fall in the video and (when beat sync is on) sets clip lengths so cuts land on them. */
  function applyBeatSync(force = false) {
    const bs = project.beatSync; if (!bs) { project.beats = []; return; }
    const b = project.audios.find((x) => x.id === bs.id);
    if (!b) { project.beatSync = null; project.beats = []; return; }
    const w = waves.get(b.url); if (!w?.hits) return; // still listening to the song
    const beats = syncPoints(w, bs).map((t) => b.start + (t - (b.off || 0))).filter((v) => v >= b.start - 0.001);
    project.beats = beats;
    if (!bs.auto && !force) return;
    const steady = (bs.mode || 'beat') === 'beat';
    const tl = project.transition === 'cut' ? 0 : project.transLen, N = steady ? bs.every : 1, MIN = steady ? 0.35 : bs.minGap || 0.5;
    let start = project.titleOn && (project.title || project.subtitle) && project.clips.length ? INTRO : 0, prevLen = null, base = -1;
    const firstAt = (t) => { let lo = 0, hi = beats.length; while (lo < hi) { const m = (lo + hi) >> 1; if (beats[m] < t) lo = m + 1; else hi = m; } return lo; }; // index of the first beat at or after t
    for (const c of project.clips) {
      const len = clipLen(c);
      if (prevLen != null) start -= Math.min(tl, prevLen * 0.8, len * 0.8); // clips overlap by the transition
      if (base < 0) base = firstAt(start - 0.05);
      if (c.kind === 'photo') {
        let i = firstAt(start + MIN + tl / 2); i = base + Math.ceil(Math.max(1, i - base) / N) * N; // next beat on the every-N grid
        if (i < beats.length) { c.dur = Math.max(0.3, Math.min(60, beats[i] + tl / 2 - start)); base = i; }
      } else if (bs.trimVideos) {
        let i = firstAt(start + len - tl / 2 + 0.02) - 1; i = base + Math.floor((i - base) / N) * N;     // last grid beat inside the clip
        if (i > base && i < beats.length && beats[i] + tl / 2 - start >= Math.max(MIN, 0.6)) { c.tOut = c.tIn + (beats[i] + tl / 2 - start); base = i; }
      }
      prevLen = clipLen(c); start += prevLen;
    }
  }

  async function openBeatSync(song = null) {
    const b = song || (selAud()?.kind === 'file' ? selAud() : null) || project.audios.find((x) => x.id === project.beatSync?.id) || project.audios.find((x) => x.kind === 'file');
    if (!b) { toast('Add a song first. Beat sync follows the beat of your music.'); if (project.clips.length) openMusic(); return; }
    if (playing) stop();
    const cur = project.beatSync?.id === b.id ? project.beatSync : null;
    const o = { mode: cur ? 'beat' : 'bass', level: 'some', minGap: 0.5, every: 2, cuts: 'cut', trimVideos: false, pulse: false, auto: true, ...(cur || {}), id: b.id };
    const body = h('div', { class: 'vc-beat' }, h('p', { class: 'pe-hint' }, 'Listening to the song to find its beat…'));
    const go = h('button', { class: 'btn primary', disabled: true }, cur ? 'Update' : 'Match to the beat');
    const close = () => modal.remove();
    const modal = h('div', { class: 'modal', onclick: (e) => { if (e.target === modal) close(); } }, h('div', { class: 'modal-card vc-music' },
      h('h2', {}, 'Match photos to the beat'), h('p', { class: 'lead' }, b.name), body,
      h('div', { class: 'modal-actions' },
        cur ? h('button', { class: 'btn', onclick: () => { close(); project.beatSync = null; change(false); } }, 'Turn off') : null,
        h('button', { class: 'btn', onclick: close }, 'Cancel'), go)));
    document.getElementById('overlay-root').append(modal);
    const w = await ensureWave(b.url);
    if (!modal.isConnected) return;
    if (!w.hits?.length) { body.replaceChildren(h('p', { class: 'pe-hint' }, 'This song could not be read, so photos can’t be matched to it.')); return; }
    const hasBeat = w.beats?.length > 0, len = blockEnd(b, eng.total) - b.start, from = b.off || 0;
    if (!hasBeat && o.mode === 'beat') o.mode = 'bass';
    const draw = () => {
      const pick = (opts, key) => h('div', { class: 'pe-chips' }, opts.map(([v, l]) => h('button', { class: `chip${o[key] === v ? ' on' : ''}`, onclick: () => { o[key] = v; draw(); } }, l)));
      const chk = (key, label, sub) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: o[key], onchange: (e) => { o[key] = e.target.checked; } }), h('span', {}, label, sub ? h('small', { class: 'check-sub' }, sub) : null));
      const steady = o.mode === 'beat';
      // how many changes that gives in the part of the song that plays
      const pts = syncPoints(w, o).filter((t) => t >= from && t < from + len); let count = 0, last = -1e9;
      if (steady) count = Math.floor(pts.length / o.every); else for (const t of pts) if (t - last >= o.minGap) { count++; last = t; }
      const what = steady ? `${w.bpm} beats a minute` : o.mode === 'bass' ? 'Following the bass' : 'Following every strong hit';
      body.replaceChildren(...[
        h('div', { class: 'vc-bpm' }, h('i', { html: icon('beat', 20) }), h('span', {}, h('b', {}, what), h('small', {}, count ? `About ${count} photo changes in the ${fmtDuration(len)} that plays` : 'No hits this strong in the part that plays. Try “All of them”.'))),
        h('div', { class: 'pe-sub' }, 'Change photos on'),
        pick([['bass', 'Bass hits'], ['hits', 'Every strong hit'], ...(hasBeat ? [['beat', 'Steady beat']] : [])], 'mode'),
        steady ? h('div', { class: 'pe-sub' }, 'New photo every') : h('div', { class: 'pe-sub' }, 'Which hits'),
        steady ? pick([[1, '1 beat'], [2, '2 beats'], [4, '4 beats'], [8, '8 beats'], [16, '16 beats']], 'every')
          : pick([['few', 'Only the big ones'], ['some', 'Most'], ['all', 'All of them']], 'level'),
        steady ? null : h('div', { class: 'pe-sub' }, 'Shortest time a photo shows'),
        steady ? null : pick([[0.25, '¼ second'], [0.5, '½ second'], [1, '1 second'], [2, '2 seconds'], [4, '4 seconds']], 'minGap'),
        h('div', { class: 'pe-sub' }, 'How photos change'),
        pick([['cut', 'Sharp cut'], ['fade', 'Quick fade'], ['keep', 'Keep my transition']], 'cuts'),
        chk('pulse', steady ? 'Pulse on every beat' : 'Pulse on every hit', 'The picture gives a small zoom kick in time with the music.'),
        chk('trimVideos', 'Trim video clips to the music too', 'Each video clip is shortened so it ends on a beat or hit.'),
        chk('auto', 'Keep it matched automatically', 'Stays in time when you add, remove or reorder photos, or move the song.')].filter(Boolean));
    };
    draw(); go.disabled = false;
    go.onclick = () => {
      close();
      if (o.cuts === 'cut') project.transition = 'cut'; else if (o.cuts === 'fade') { project.transition = 'fade'; project.transLen = 0.2; }
      project.beatSync = { ...o };
      applyBeatSync(true); change(true);
      toast(`${t('Beat sync is on:')} ${beatLabel(o)}.`);
    };
  }

  // Like Reels: the box in the middle stays put and the song slides underneath it. Whatever is inside the box plays.
  async function openSection(b, fresh = false) {
    if (!b || b.kind !== 'file' || !b.url) return;
    if (playing) stop();
    const len = Math.max(0.3, blockEnd(b, eng.total) - b.start);
    let off = b.off || 0, song = b.srcDur || 0, peaks = null, closed = false, previewing = false, raf = 0, geo = { pps: 1, winX: 0, winW: 1 };
    const maxOff = () => Math.max(0, song - len);
    const a = new Audio(b.url); a.loop = true; a.volume = Math.max(0, Math.min(1, b.vol ?? 0.8));
    const wave = h('canvas', { class: 'vc-secwave' }), win = h('div', { class: 'vc-secwin' }, h('b', {}, fmtDuration(len)));
    const box = h('div', { class: 'vc-secbox', title: 'Drag left or right' }, wave, win);
    const mini = h('canvas', { class: 'vc-secmini', title: 'The whole song: click to jump' });
    const range = h('b', {}), songLbl = h('span', {});
    const note = h('p', { class: 'pe-hint' }, 'Loading the song…');
    const playB = h('button', { class: 'btn vc-secplay', onclick: () => (previewing ? stopPrev() : startPrev()) });
    const drawBtn = () => { playB.innerHTML = `${icon(previewing ? 'pause' : 'play', 16)} ${previewing ? 'Pause' : 'Listen'}`; };
    const peakAt = (t0, t1) => { if (!peaks) return 0.28; let m = 0; const e = Math.min(peaks.length - 1, Math.floor(t1 * WPS)); for (let i = Math.max(0, Math.floor(t0 * WPS)); i <= e; i++) if (peaks[i] > m) m = peaks[i]; return m; };
    const size = (cv) => { const d = window.devicePixelRatio || 1, w = cv.clientWidth, hh = cv.clientHeight; if (cv.width !== Math.round(w * d) || cv.height !== Math.round(hh * d)) { cv.width = Math.round(w * d); cv.height = Math.round(hh * d); } const x = cv.getContext('2d'); x.setTransform(d, 0, 0, d, 0, 0); x.clearRect(0, 0, w, hh); return [x, w, hh]; };
    const paint = () => {
      if (closed || !wave.clientWidth) return;
      const cs = getComputedStyle(wave), dim = cs.color, hot = cs.getPropertyValue('--accent').trim() || '#0a84ff';
      const [x, cw, ch] = size(wave);
      const winW = Math.min(cw - 40, Math.max(140, cw * 0.5)), pps = winW / len, winX = (cw - winW) / 2;
      geo = { pps, winX, winW };
      win.style.left = `${winX}px`; win.style.width = `${winW}px`;
      for (let px = 0; px < cw; px += 4) {
        const t = off + (px - winX) / pps; if (t < 0 || t > song) continue;
        const inside = px >= winX && px < winX + winW, bh = Math.max(3, peakAt(t, t + 4 / pps) * (ch - 34));
        x.fillStyle = inside ? hot : dim; x.globalAlpha = inside ? 1 : 0.4;
        x.beginPath(); x.roundRect(px, (ch - bh) / 2, 2.5, bh, 1.25); x.fill();
      }
      x.globalAlpha = 1;
      if (previewing) { const p = winX + (a.currentTime - off) * pps; if (p >= winX && p <= winX + winW) { x.fillStyle = cs.getPropertyValue('--fg').trim() || '#fff'; x.fillRect(p - 1, 12, 2, ch - 24); } }
      // the whole song, with the chosen part lit up
      const [m, mw, mh] = size(mini);
      if (song > 0) {
        for (let px = 0; px < mw; px += 3) {
          const t = (px / mw) * song, inside = t >= off && t < off + len, bh = Math.max(2, peakAt(t, t + (3 / mw) * song) * (mh - 8));
          m.fillStyle = inside ? hot : dim; m.globalAlpha = inside ? 1 : 0.45; m.fillRect(px, (mh - bh) / 2, 2, bh);
        }
        m.globalAlpha = 1; m.strokeStyle = hot; m.lineWidth = 2; m.beginPath(); m.roundRect((off / song) * mw + 1, 1, Math.max(4, (Math.min(len, song) / song) * mw - 2), mh - 2, 5); m.stroke();
      }
      range.textContent = `${fmtDuration(off)} – ${fmtDuration(off + len)}`;
      songLbl.textContent = song ? `Song length ${fmtDuration(song)}` : '';
    };
    const setOff = (v) => { off = Math.max(0, Math.min(maxOff(), v)); paint(); };
    const jump = () => { try { a.currentTime = off; } catch { /* not ready yet */ } };
    function startPrev() {
      previewing = true; jump(); a.play().catch(() => {}); drawBtn();
      cancelAnimationFrame(raf);
      const tick = () => {
        if (!previewing || closed) return;
        if (a.currentTime < off - 0.05 || a.currentTime >= Math.min(off + len, song || 1e9) - 0.03) jump(); // loop the chosen part
        paint(); raf = requestAnimationFrame(tick);
      };
      tick();
    }
    function stopPrev() { previewing = false; cancelAnimationFrame(raf); a.pause(); drawBtn(); paint(); }
    const dragOn = (elm, fn) => elm.addEventListener('pointerdown', (e) => {
      e.preventDefault(); const st = { x: e.clientX, off }; box.classList.add('grab'); fn(e, st);
      const mv = (ev) => fn(ev, st);
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); box.classList.remove('grab'); if (previewing) jump(); else startPrev(); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    });
    dragOn(box, (e, st) => setOff(st.off - (e.clientX - st.x) / geo.pps));
    dragOn(mini, (e) => { const r = mini.getBoundingClientRect(); setOff(((e.clientX - r.left) / r.width) * song - len / 2); });
    box.addEventListener('wheel', (e) => { e.preventDefault(); setOff(off + (e.deltaX || e.deltaY) / geo.pps); if (previewing) jump(); }, { passive: false });
    const nudge = (d) => { setOff(off + d); if (previewing) jump(); };
    const close = (how) => {
      closed = true; cancelAnimationFrame(raf); a.pause(); a.removeAttribute('src'); try { a.load(); } catch { /* ignore */ }
      ro.disconnect(); document.removeEventListener('keydown', key); modal.remove();
      if (how === 'done') { b.off = off; change(false); }
      else if (how === 'remove') { select('audio', b.id); removeSelected(); }
    };
    const key = (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); nudge((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 5 : 1)); }
      else if (e.key === ' ') { e.preventDefault(); previewing ? stopPrev() : startPrev(); }
      else if (e.key === 'Enter') { e.preventDefault(); close('done'); }
      else if (e.key === 'Escape') close(fresh ? 'done' : 'cancel');
    };
    const modal = h('div', { class: 'modal' }, h('div', { class: 'modal-card vc-sec' },
      h('h2', {}, 'Choose the part of the song'),
      h('p', { class: 'lead' }, b.name),
      box, mini,
      h('div', { class: 'vc-secinfo' }, h('span', {}, 'Plays ', range), songLbl),
      h('div', { class: 'vc-secrow' }, playB,
        h('button', { class: 'btn', title: 'One second earlier (Left arrow)', onclick: () => nudge(-1) }, '− 1s'),
        h('button', { class: 'btn', title: 'One second later (Right arrow)', onclick: () => nudge(1) }, '+ 1s'),
        h('button', { class: 'btn', onclick: () => nudge(-1e9) }, 'Start of song')),
      note,
      h('div', { class: 'modal-actions' },
        fresh ? h('button', { class: 'btn', onclick: () => close('remove') }, 'Remove song') : h('button', { class: 'btn', onclick: () => close('cancel') }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => close('done') }, 'Done'))));
    document.getElementById('overlay-root').append(modal);
    document.addEventListener('keydown', key);
    const ro = new ResizeObserver(paint); ro.observe(box);
    drawBtn(); paint();
    const w = await ensureWave(b.url);
    if (closed) return;
    peaks = w.peaks; song = w.dur || song; if (w.dur) b.srcDur = w.dur;
    off = Math.min(off, maxOff());
    note.textContent = !song ? 'This song could not be read, so its sound wave can’t be shown.'
      : song <= len + 0.2 ? 'This song is shorter than the space it fills, so it plays from its start and repeats.'
        : 'Drag the sound wave left or right. The part inside the blue box is what plays in your video.';
    paint();
    if (song > len + 0.2) startPrev();
  }

  // ---------- export ----------
  function openExport() {
    if (!project.clips.length) { toast('Add some clips first.'); return; }
    if (playing) stop();
    const q = h('select', { class: 'sel' }, h('option', { value: '1' }, 'Full quality (1080p)'), h('option', { value: '0.667' }, 'Smaller file (720p)'));
    const dest = h('select', { class: 'sel' }, h('option', { value: 'save' }, 'Save to this PC'), h('option', { value: 'upload' }, 'Upload to Immich'), h('option', { value: 'both' }, 'Both'));
    const bar = h('div', { class: 'xp-bar' }, h('i')), status = h('div', { class: 'xp-status' }, 'Ready');
    let cancel = false, running = false;
    const go = h('button', { class: 'btn primary' }, 'Start export'), close = h('button', { class: 'btn', 'data-modal-close': true }, 'Close');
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
    if (e.target.matches?.('input, textarea, select') || document.querySelector('#overlay-root .modal')) return; // text boxes keep their own undo
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod) return;
    if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && sk) { e.preventDefault(); removeSelected(); }
    else if (e.key === 's' || e.key === 'S') splitAtPlayhead();
  };
  document.addEventListener('keydown', onKey);
  playBtn.innerHTML = icon('play', 22);
  await rebuildEngine();
  record(); // the starting point for undo
  if (handed?.note) toast(handed.note);
  if (handed) saveDraft();
  return { title: 'Video Creator', back: '#/studio', destroy: () => { dead = true; frameRO.disconnect(); document.removeEventListener('keydown', onKey); eng?.dispose(); blobs.forEach((u) => URL.revokeObjectURL(u)); } };
}
