import { shuffle } from './util.js';

// Slideshow soundtrack. If the user picked a music folder we shuffle those files;
// otherwise we synthesise a slow, evolving ambient pad so there's always something nice playing.

const CHORDS = [
  [48, 55, 59, 62, 64], // Cmaj9
  [45, 52, 55, 59, 60], // Am9
  [41, 48, 52, 55, 57], // Fmaj9
  [43, 50, 52, 57, 59], // G6/9
];
const BELLS = [72, 74, 76, 79, 81, 84];
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

class Ambient {
  constructor(ctx) {
    this.ownsCtx = !ctx;                 // when a shared context is passed in, we must not close it
    this.ctx = ctx || new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0;
    this.duck = this.ctx.createGain();
    this.master.connect(this.duck).connect(this.ctx.destination);
    this.reverb = this.ctx.createConvolver();
    this.reverb.buffer = this.impulse(5.5);
    const wet = this.ctx.createGain();
    wet.gain.value = 0.75;
    this.reverb.connect(wet).connect(this.master);
    this.dry = this.ctx.createGain();
    this.dry.gain.value = 0.55;
    this.dry.connect(this.master);
    this.shift = Math.floor(Math.random() * 7) - 3;
    this.i = Math.floor(Math.random() * CHORDS.length);
    this.timers = [];
  }

  impulse(sec) {
    const rate = this.ctx.sampleRate, len = rate * sec;
    const buf = this.ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    }
    return buf;
  }

  start() {
    this.ctx.resume();
    this.master.gain.cancelScheduledValues(0);
    this.master.gain.setTargetAtTime(0.5, this.ctx.currentTime, 2.5);
    const loop = () => { this.chord(); this.timers.push(setTimeout(loop, 9000)); };
    loop();
    const bell = () => { this.bell(); this.timers.push(setTimeout(bell, 2200 + Math.random() * 4200)); };
    this.timers.push(setTimeout(bell, 3000));
  }

  chord() {
    const t = this.ctx.currentTime;
    const notes = CHORDS[this.i++ % CHORDS.length];
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 700 + Math.random() * 500;
    filter.Q.value = 0.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.16, t + 3.5);
    g.gain.setValueAtTime(0.16, t + 7);
    g.gain.linearRampToValueAtTime(0, t + 12);
    filter.connect(g);
    g.connect(this.reverb);
    g.connect(this.dry);
    for (const n of notes) {
      for (const [type, det] of [['sine', -5], ['triangle', 6]]) {
        const o = this.ctx.createOscillator();
        o.type = type;
        o.frequency.value = mtof(n + this.shift);
        o.detune.value = det;
        const og = this.ctx.createGain();
        og.gain.value = type === 'sine' ? 0.22 : 0.08;
        o.connect(og).connect(filter);
        o.start(t);
        o.stop(t + 12.5);
      }
    }
  }

  bell() {
    const t = this.ctx.currentTime;
    const n = BELLS[Math.floor(Math.random() * BELLS.length)] + this.shift;
    const o = this.ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = mtof(n);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.09, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 4);
    o.connect(g);
    g.connect(this.reverb);
    o.start(t);
    o.stop(t + 4.2);
  }

  setDuck(on) { this.duck.gain.setTargetAtTime(on ? 0.15 : 1, this.ctx.currentTime, 0.4); }
  setMuted(m) { this.master.gain.setTargetAtTime(m ? 0 : 0.5, this.ctx.currentTime, 0.3); }

  stop() {
    this.timers.forEach(clearTimeout);
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.5);
    if (this.ownsCtx) setTimeout(() => this.ctx.close(), 2500);
  }
}

class FolderPlayer {
  constructor(tracks) {
    this.tracks = shuffle(tracks);
    this.i = 0;
    this.audio = new Audio();
    this.audio.volume = 0.6;
    this.audio.addEventListener('ended', () => this.next());
    this.audio.addEventListener('error', () => this.next());
  }
  get label() { return this.tracks[this.i % this.tracks.length].name; }
  start() { this.load(); }
  load() { this.audio.src = this.tracks[this.i % this.tracks.length].url; this.audio.play().catch(() => {}); this.onTrack?.(this.label); }
  next() { this.i++; this.load(); }
  setDuck(on) { this.audio.volume = on ? 0.1 : 0.6; }
  setMuted(m) { this.audio.muted = m; }
  stop() {
    const a = this.audio;
    let v = a.volume;
    const t = setInterval(() => { v -= 0.05; if (v <= 0) { clearInterval(t); a.pause(); a.src = ''; } else a.volume = v; }, 80);
  }
}

export async function createMusic(custom = null) {
  let tracks = [];
  if (custom?.length) tracks = custom; // audio the user chose for this slideshow
  else try { tracks = await window.bridge.listMusic(); } catch { /* ignore */ }
  if (tracks.length) {
    const p = new FolderPlayer(tracks);
    p.kind = 'folder';
    return p;
  }
  const a = new Ambient();
  a.kind = 'ambient';
  a.label = 'Ambient · generated for you';
  return a;
}

// Ambient pad routed into a MediaStream (silent locally) so it can be recorded into an exported video.
export function createCapturedAmbient() {
  const a = new Ambient();
  const dest = a.ctx.createMediaStreamDestination();
  a.duck.disconnect();
  a.duck.connect(dest);
  return { ambient: a, stream: dest.stream };
}

// The user's own audio files, routed into a MediaStream so they can be recorded into an exported video.
export function createCapturedTracks(tracks) {
  const ctx = new AudioContext(), dest = ctx.createMediaStreamDestination();
  const a = new Audio(); a.crossOrigin = 'anonymous';
  ctx.createMediaElementSource(a).connect(dest);
  let i = 0;
  const load = () => { a.src = tracks[i % tracks.length].url; a.play().catch(() => {}); };
  a.addEventListener('ended', () => { i++; load(); });
  return { ambient: { start() { ctx.resume(); load(); }, stop() { a.pause(); a.removeAttribute('src'); ctx.close().catch(() => {}); } }, stream: dest.stream };
}

// Ambient pad for the video creator: to the speakers for preview, or into a given audio node (a recording mix) for export.
export function createAmbient(ctx = null, destNode = null) {
  const a = new Ambient(ctx);
  if (destNode) { a.duck.disconnect(); a.duck.connect(destNode); }
  return a;
}
