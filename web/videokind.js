// Is a video HDR or Dolby Vision? Immich doesn't say, but an MP4 / MOV file does, in its own header: this reads only that
// (a few small pieces), wherever in the file it is. Other kinds of file come back as null.
'use strict';

/** The boxes in buf between a and z: { type, at, size, body } (body = where its contents start). Cut-off ones are fine. */
function* boxes(buf, a, z) {
  while (a + 8 <= Math.min(z, buf.length)) {
    let size = buf.readUInt32BE(a), head = 8;
    if (size === 1) { if (a + 16 > buf.length) return; size = Number(buf.readBigUInt64BE(a + 8)); head = 16; }
    if (size === 0) size = z - a;
    if (size < head) return;
    yield { type: buf.toString('latin1', a + 4, a + 8), at: a, size, body: a + head, end: a + size };
    a += size;
  }
}
const child = (buf, b, type) => { for (const x of boxes(buf, b.body, b.end)) if (x.type === type) return x; return null; };

/** What a moov box says about its picture: 'dv', 'hlg', 'hdr10', 'sdr'; undefined = no picture found (yet). */
function kindOfMoov(buf, moov) {
  for (const trak of boxes(buf, moov.body, moov.end)) {
    if (trak.type !== 'trak') continue;
    const mdia = child(buf, trak, 'mdia'), minf = mdia && child(buf, mdia, 'minf'), stbl = minf && child(buf, minf, 'stbl'), stsd = stbl && child(buf, stbl, 'stsd');
    if (!stsd || !child(buf, minf, 'vmhd')) continue;
    for (const entry of boxes(buf, stsd.body + 8, stsd.end)) {
      if (!/^(hvc1|hev1|dvh1|dvhe|avc1|avc3|dva1|dvav|av01|dav1|vp09|ap4[chnsx]|apc[hnso])$/.test(entry.type)) continue;
      if (entry.end > buf.length) return undefined; // cut off: ask for more
      if (/^(dvh1|dvhe|dva1|dvav|dav1)$/.test(entry.type)) return 'dv';
      let kind = 'sdr', told = false, deep = false;
      for (const x of boxes(buf, entry.body + 78, entry.end)) {
        if (x.type === 'hvcC' && (buf[x.body + 17] & 7) >= 2) deep = true; // 10 bits
        if (/^dv[cvw]C$/.test(x.type)) return 'dv';
        if (x.type === 'colr' && /^ncl[xc]$/.test(buf.toString('latin1', x.body, x.body + 4))) {
          const transfer = buf.readUInt16BE(x.body + 6);
          told = transfer !== 2;
          if (transfer === 16) kind = 'hdr10';
          else if (transfer === 18) kind = 'hlg';
        }
      }
      return deep && !told ? null : kind; // 10 bits without saying how they are meant: can't tell
    }
  }
  return undefined;
}

/**
 * read(from, length) -> Buffer (shorter at the end of the file).
 * Resolves to 'dv', 'hlg', 'hdr10', 'sdr', or null when the file doesn't say.
 */
async function videoKind(read) {
  let at = 0, buf = await read(0, 64 * 1024), base = 0;
  if (buf.length < 16 || !/^(ftyp|wide|moov|mdat|free|skip)$/.test(buf.toString('latin1', 4, 8))) return null;
  for (let step = 0; step < 24; step++) {
    if (at - base + 16 > buf.length) { base = at; buf = await read(at, 64 * 1024); }
    const o = at - base;
    if (o + 8 > buf.length) return null;
    let size = buf.readUInt32BE(o), head = 8;
    if (size === 1) { if (o + 16 > buf.length) return null; size = Number(buf.readBigUInt64BE(o + 8)); head = 16; }
    const type = buf.toString('latin1', o + 4, o + 8);
    if (type === 'moov') {
      // the picture's track usually comes first, so the start is enough; if not, all of it
      for (const want of [256 * 1024, 12 * 1024 * 1024]) {
        const n = Math.min(size || want, want);
        const part = o + n <= buf.length ? buf.subarray(o, o + n) : await read(at, n);
        const kind = kindOfMoov(part, { body: head, end: size || part.length });
        if (kind !== undefined) return kind;
        if (size && n >= size) break;
      }
      return null;
    }
    if (size === 0 || size < head) return null;
    at += size;
  }
  return null;
}

module.exports = { videoKind };
