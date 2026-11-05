// Generates build/icon.png and build/icon.ico (pure Node, no dependencies): `node build/make-icon.js`
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const STOPS = ['#ff5e62', '#ff9966', '#ffd86f', '#5ee7a0', '#4facfe', '#b86bff', '#ff5e62'].map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const rainbow = (t) => { const x = t * (STOPS.length - 1), i = Math.min(STOPS.length - 2, Math.floor(x)); return mix(STOPS[i], STOPS[i + 1], x - i); };

// signed distance to a rounded box centred at 0
const sdRound = (x, y, h, r) => { const qx = Math.abs(x) - (h - r), qy = Math.abs(y) - (h - r); return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r; };

function render(N) {
  const px = Buffer.alloc(N * N * 4);
  const SS = 3;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const u = (x + (sx + .5) / SS) / N * 2 - 1, v = (y + (sy + .5) / SS) / N * 2 - 1; // -1..1
      if (sdRound(u, v, 0.94, 0.42) > 0) continue;
      // background: deep indigo gradient with a soft top-left glow
      const t = (u + v + 2) / 4;
      let c = mix([34, 34, 54], [12, 12, 20], t);
      c = mix(c, [70, 70, 110], Math.max(0, 0.9 - Math.hypot(u + .5, v + .6)) * 0.35);
      // rainbow ring
      const d = Math.hypot(u, v), ang = (Math.atan2(v, u) / (2 * Math.PI) + 0.25 + 1) % 1;
      const ring = d > 0.34 && d < 0.66;
      if (ring) { const e = Math.min(d - 0.34, 0.66 - d); c = mix(c, rainbow(ang), Math.min(1, e / 0.012)); }
      // lens highlight in the centre
      if (d < 0.2) c = mix(c, [255, 255, 255], 0.92 - d * 2.2);
      r += c[0]; g += c[1]; b += c[2]; a += 1;
    }
    const n = SS * SS, o = (y * N + x) * 4;
    if (a) { px[o] = r / a; px[o + 1] = g / a; px[o + 2] = b / a; px[o + 3] = Math.round((a / n) * 255); }
  }
  return px;
}

function png(N, px) {
  const raw = Buffer.alloc((N * 4 + 1) * N);
  for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4); }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const out = __dirname;
const sizes = [256, 128, 64, 48, 32, 16];
const pngs = sizes.map((s) => png(s, render(s)));
fs.writeFileSync(path.join(out, 'icon.png'), png(512, render(512)));

const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = 6 + sizes.length * 16;
const dir = sizes.map((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(offset, 12); offset += pngs[i].length;
  return e;
});
fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([head, ...dir, ...pngs]));
console.log('wrote icon.png and icon.ico');
