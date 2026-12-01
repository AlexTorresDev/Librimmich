#!/usr/bin/env node
// Librimmich as a web app: serves the same pages as the desktop app (renderer/) to a browser, with a sign-in.
// People sign in with their own Immich account (or an API key); the server keeps that secret, hands the browser
// only a session cookie, and passes API calls, pictures and video through to Immich.
//
//   IMMICH_URL=http://immich-server:2283 node web/server.js
//
// No dependencies: Node 18.17 or newer.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { videoKind } = require('./videokind');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 2284;
const HOST = process.env.HOST || '0.0.0.0';
const IMMICH = (process.env.IMMICH_URL || '').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SESSION_DAYS = Number(process.env.SESSION_DAYS) || 30;
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
if (!/^https?:\/\//.test(IMMICH)) { console.error('Set IMMICH_URL to your Immich server, for example IMMICH_URL=http://192.168.1.10:2283'); process.exit(1); }

// ---------- sessions (cookie id -> the person's Immich token; kept on disk so a restart doesn't sign everyone out) ----------
const SESSION_FILE = path.join(DATA_DIR, 'sessions.json');
let sessions = new Map();
try { sessions = new Map(Object.entries(JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')))); } catch { /* none yet */ }
let saveTimer = null;
function saveSessions() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = SESSION_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 });
      fs.renameSync(tmp, SESSION_FILE);
    } catch (e) { console.error('Could not save sessions:', e.message); }
  }, 200);
}
const sid = (s) => crypto.createHash('sha256').update(s).digest('hex'); // only a hash of the cookie is stored
function sessionOf(req) {
  const m = /(?:^|;\s*)ls=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const key = sid(m[1]), s = sessions.get(key);
  if (!s) return null;
  if (Date.now() > s.expires) { sessions.delete(key); saveSessions(); return null; }
  return { key, ...s };
}
const authHeaders = (s) => (s.apiKey ? { 'x-api-key': s.apiKey } : { Authorization: `Bearer ${s.token}` });
const isHttps = (req) => req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted;
function setCookie(req, res, value, maxAge) {
  res.setHeader('Set-Cookie', `ls=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`);
}
setInterval(() => { const now = Date.now(); let n = 0; for (const [k, s] of sessions) if (now > s.expires) { sessions.delete(k); n++; } if (n) saveSessions(); }, 3600e3).unref();

// a few wrong passwords from one address and it has to wait
const tries = new Map();
const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
function tooManyTries(ip) {
  const now = Date.now(), t = (tries.get(ip) || []).filter((x) => now - x < 10 * 60e3);
  tries.set(ip, t);
  return t.length >= 8;
}
const failedTry = (ip) => { tries.get(ip)?.push(Date.now()); if (tries.size > 5000) tries.clear(); };

// ---------- the pages: renderer/ as it is, with the desktop-only pieces swapped for browser ones ----------
function patch(file, text, edits) {
  for (const [from, to] of edits) {
    const next = typeof from === 'string' ? text.split(from).join(to) : text.replace(from, to);
    if (next === text) throw new Error(`web/server.js: a patch for ${file} no longer matches (${String(from).slice(0, 60)})`);
    text = next;
  }
  return text;
}
const PATCHES = {
  'index.html': (t) => patch('index.html', t, [
    [/^\s*<meta http-equiv="Content-Security-Policy".*\r?\n/m, ''],
    ['../node_modules/', 'node_modules/'],
    ['width=device-width, initial-scale=1', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'],
    ['<link rel="stylesheet" href="styles.css">', `<link rel="stylesheet" href="styles.css">
  <link rel="stylesheet" href="web/web.css">
  <link rel="manifest" href="web/manifest.webmanifest">
  <link rel="icon" href="web/icon.png">
  <link rel="apple-touch-icon" href="web/icon.png">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="apple-mobile-web-app-title" content="Librimmich">
  <meta name="theme-color" content="#121214">`],
    ['<script type="module" src="js/app.js"></script>', '<script src="web/bridge-web.js"></script>\n  <script type="module" src="js/app.js"></script>'],
  ]),
  'js/api.js': (t) => patch('js/api.js', t, [['immich://', '/_immich/']]),
  'js/app.js': (t) => patch('js/app.js', t, [["img.src.startsWith('immich:')", "img.src.includes('/_immich/')"], ['Match Windows', 'Match device']]),
};
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json' };
// where a URL path may be read from; anything else is a 404
const STATIC = [
  ['/web/', path.join(__dirname, 'public')],
  ['/node_modules/leaflet/dist/', path.join(ROOT, 'node_modules/leaflet/dist')],
  ['/node_modules/leaflet.markercluster/dist/', path.join(ROOT, 'node_modules/leaflet.markercluster/dist')],
  ['/node_modules/leaflet.heat/dist/', path.join(ROOT, 'node_modules/leaflet.heat/dist')],
  ['/node_modules/maplibre-gl/dist/', path.join(ROOT, 'node_modules/maplibre-gl/dist')],
  ['/node_modules/@maplibre/maplibre-gl-leaflet/', path.join(ROOT, 'node_modules/@maplibre/maplibre-gl-leaflet')],
  ['/', path.join(ROOT, 'renderer')],
];
const fileCache = new Map(); // path -> { body, type, etag } for the small patched/served text files
function readStatic(urlPath) {
  for (const [prefix, dir] of STATIC) {
    if (!urlPath.startsWith(prefix)) continue;
    const rel = urlPath.slice(prefix.length);
    const file = path.resolve(dir, rel);
    if (file !== dir && !file.startsWith(dir + path.sep)) return null; // no climbing out of the folder
    let st; try { st = fs.statSync(file); } catch { continue; }
    if (!st.isFile()) continue;
    const key = file + st.mtimeMs;
    let hit = fileCache.get(key);
    if (!hit) {
      let body = fs.readFileSync(file);
      const fix = prefix === '/' ? PATCHES[rel] : null;
      if (fix) body = Buffer.from(fix(body.toString('utf8')));
      hit = { body, type: MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', etag: `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 20)}"` };
      fileCache.set(key, hit);
    }
    return hit;
  }
  return null;
}
for (const f of Object.keys(PATCHES)) readStatic('/' + f); // fail at start, not on a phone, if the desktop pages changed shape

const CSP = "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; worker-src blob:; child-src blob:; script-src 'self'; connect-src 'self' blob: https:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
function secure(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
}
function send(res, status, body, headers = {}) {
  secure(res);
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}
const json = (res, status, obj, headers = {}) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
// Requests that change something must come from our own pages: a page on another site can't add this header.
const fromOurPage = (req) => req.headers['x-requested-with'] === 'librimmich';

// ---------- sign in / out ----------
async function login(req, res) {
  if (!fromOurPage(req)) return json(res, 403, { message: 'Forbidden' });
  const ip = clientIp(req);
  if (tooManyTries(ip)) return json(res, 429, { message: 'Too many tries. Wait ten minutes and try again.' });
  let body; try { body = JSON.parse((await readBody(req)).toString('utf8')); } catch { return json(res, 400, { message: 'Bad request' }); }
  let session;
  try {
    if (body.apiKey) {
      const r = await fetch(IMMICH + '/api/users/me', { headers: { 'x-api-key': String(body.apiKey), Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      if (r.status === 401 || r.status === 403) { failedTry(ip); return json(res, 401, { message: 'That API key was not accepted.' }); }
      if (!r.ok) return json(res, 502, { message: `Immich answered ${r.status}.` });
      const u = await r.json();
      session = { apiKey: String(body.apiKey), name: u.name || u.email || 'You', email: u.email || '' };
    } else {
      const r = await fetch(IMMICH + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ email: String(body.email || ''), password: String(body.password || '') }), signal: AbortSignal.timeout(15000) });
      if (r.status === 400 || r.status === 401) { failedTry(ip); return json(res, 401, { message: 'Wrong email or password.' }); }
      if (!r.ok) return json(res, 502, { message: `Immich answered ${r.status}.` });
      const u = await r.json();
      if (!u.accessToken) return json(res, 502, { message: 'Immich did not return a sign-in token.' });
      session = { token: u.accessToken, name: u.name || u.userEmail || 'You', email: u.userEmail || '' };
    }
  } catch (e) { return json(res, 502, { message: `Could not reach Immich (${e.cause?.code || e.name}).` }); }
  const cookie = crypto.randomBytes(32).toString('hex');
  sessions.set(sid(cookie), { ...session, created: Date.now(), expires: Date.now() + SESSION_DAYS * 864e5 });
  saveSessions();
  setCookie(req, res, cookie, SESSION_DAYS * 86400);
  json(res, 200, { name: session.name, email: session.email });
}
async function logout(req, res, s) {
  if (!fromOurPage(req)) return json(res, 403, { message: 'Forbidden' });
  if (s) {
    sessions.delete(s.key); saveSessions();
    if (s.token) fetch(IMMICH + '/api/auth/logout', { method: 'POST', headers: authHeaders(s), signal: AbortSignal.timeout(8000) }).catch(() => {}); // also ends it on Immich
  }
  setCookie(req, res, '', 0);
  json(res, 200, { ok: true });
}

// ---------- pass-through to Immich ----------
const PASS_REQ = ['content-type', 'range', 'accept', 'if-none-match', 'if-modified-since'];
const PASS_RES = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified', 'content-disposition'];
async function proxy(req, res, s, target, { cache = false, download = '', extra = null } = {}) {
  const headers = { ...authHeaders(s) };
  for (const h of PASS_REQ) if (req.headers[h]) headers[h] = req.headers[h];
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); }); // the browser let go (closed a video): stop pulling it from Immich too
  let up;
  try {
    up = await fetch(IMMICH + '/api' + target, { method: req.method, headers, body: hasBody ? Readable.toWeb(req) : undefined, duplex: hasBody ? 'half' : undefined, signal: ac.signal, redirect: 'manual' });
  } catch (e) {
    if (ac.signal.aborted) return;
    return json(res, 502, { message: `Could not reach Immich (${e.cause?.code || e.name}).` });
  }
  if (up.status === 401 && !s.apiKey) { sessions.delete(s.key); saveSessions(); } // the Immich sign-in ended (password changed, signed out there)
  const out = {};
  for (const h of PASS_RES) { const v = up.headers.get(h); if (v) out[h] = v; }
  const photo = cache === 'photos' && /^image\//.test(up.headers.get('content-type') || '');
  out['Cache-Control'] = (cache === true || photo) && up.ok ? 'private, max-age=2592000' : 'no-store';
  if (extra) Object.assign(out, extra);
  if (download) out['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(download)}`;
  secure(res);
  res.writeHead(up.status, out);
  if (!up.body || req.method === 'HEAD') return res.end();
  Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
}

// ---------- casting (AirPlay) ----------
// A TV fetches a video by itself, without this browser's cookie. So the page is given links that work on their own: each
// opens one video (the original, or Immich's lighter copy) for a few hours, and stops working when the person signs out.
const CAST_HOURS = 12;
const CAST_SECRET_FILE = path.join(DATA_DIR, 'cast-secret');
let castSecret;
try { castSecret = fs.readFileSync(CAST_SECRET_FILE, 'utf8').trim(); } catch { /* none yet */ }
if (!castSecret || castSecret.length < 64) {
  castSecret = crypto.randomBytes(32).toString('hex');
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(CAST_SECRET_FILE, castSecret, { mode: 0o600 }); } catch (e) { console.error('Could not save the cast secret:', e.message); }
}
const castSig = (kind, id, key, exp) => crypto.createHmac('sha256', castSecret).update([kind, id, key, exp].join('|')).digest('base64url').slice(0, 32);
function castLinks(s, id, name) {
  const exp = Math.floor(Date.now() / 1000) + CAST_HOURS * 3600;
  const base = String(name || '').replace(/[^\w.-]+/g, '_').slice(-80).replace(/^[._]+/, '') || 'video';
  const link = (kind, file) => `/cast/${kind}.${id}.${s.key}.${exp}.${castSig(kind, id, s.key, exp)}/${file}`;
  return { original: link('o', /\.\w{2,4}$/.test(base) ? base : base + '.mp4'), video: link('v', base.replace(/\.\w{2,4}$/, '') + '.mp4') };
}
async function cast(req, res, token) {
  const m = /^([ov])\.([\w-]+)\.([a-f0-9]{64})\.(\d{1,12})\.([\w-]{32})$/.exec(token);
  if (!m || !['GET', 'HEAD'].includes(req.method)) return send(res, 404, 'not found');
  const [, kind, id, key, exp, sig] = m;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(castSig(kind, id, key, exp)))) return send(res, 404, 'not found');
  const s = sessions.get(key);
  if (Number(exp) * 1000 < Date.now() || !s || Date.now() > s.expires) return send(res, 410, 'This link has ended');
  if (kind === 'v') return await proxy(req, res, { key, ...s }, `/assets/${id}/video/playback`);
  // a TV without HDR (or that can't decode the original) is told where Immich's SDR copy is
  return await proxy(req, res, { key, ...s }, `/assets/${id}/original`, { extra: { 'X-Cast-SDR': `/cast/v.${id}.${key}.${exp}.${castSig('v', id, key, exp)}/video.mp4` } });
}

// ---------- which videos are HDR or Dolby Vision (read once from each file's header, then remembered) ----------
const KIND_FILE = path.join(DATA_DIR, 'video-kinds.json');
let kinds = new Map();
try { kinds = new Map(Object.entries(JSON.parse(fs.readFileSync(KIND_FILE, 'utf8')))); } catch { /* none yet */ }
let kindTimer = null;
function saveKinds() {
  if (kindTimer) return;
  kindTimer = setTimeout(() => {
    kindTimer = null;
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(KIND_FILE + '.tmp', JSON.stringify(Object.fromEntries(kinds)), { mode: 0o600 }); fs.renameSync(KIND_FILE + '.tmp', KIND_FILE); } catch (e) { console.error('Could not save video kinds:', e.message); }
  }, 3000);
}
let kindBusy = 0;
const kindWaiting = [], kindJobs = new Map();
async function kindOf(s, id) {
  if (kindBusy >= 4) await new Promise((r) => kindWaiting.push(r));
  kindBusy++;
  try {
    return await videoKind(async (from, length) => {
      const r = await fetch(`${IMMICH}/api/assets/${id}/original`, { headers: { ...authHeaders(s), Range: `bytes=${from}-${from + length - 1}` }, signal: AbortSignal.timeout(20000) });
      if (r.status === 416) return Buffer.alloc(0);
      if (r.status !== 206) { await r.body?.cancel(); throw Object.assign(new Error(`Immich answered ${r.status}`), { status: r.status }); }
      return Buffer.from(await r.arrayBuffer());
    });
  } finally { kindBusy--; kindWaiting.shift()?.(); }
}
async function kind(res, s, id) {
  try {
    if (!kinds.has(id)) {
      if (!kindJobs.has(id)) kindJobs.set(id, kindOf(s, id).finally(() => kindJobs.delete(id)));
      kinds.set(id, (await kindJobs.get(id)) || '');
      saveKinds();
    }
    json(res, 200, { kind: kinds.get(id) || null }, { 'Cache-Control': 'private, max-age=86400' });
  } catch { json(res, 200, { kind: null }); }
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const p = decodeURIComponent(u.pathname);
    const s = sessionOf(req);

    if (p === '/healthz') return send(res, 200, 'ok');
    if (p === '/auth/login' && req.method === 'POST') return await login(req, res);
    if (p === '/auth/logout' && req.method === 'POST') return await logout(req, res, s);
    if (p === '/auth/me') return s ? json(res, 200, { name: s.name, email: s.email, version: VERSION }) : json(res, 401, { message: 'Not signed in' });

    if (p.startsWith('/cast/')) return await cast(req, res, p.split('/')[2] || '');

    if (p.startsWith('/_immich/')) {
      if (!s) return json(res, 401, { message: 'Not signed in' });
      if (!['GET', 'HEAD'].includes(req.method) && !fromOurPage(req)) return json(res, 403, { message: 'Forbidden' });
      const parts = p.split('/').filter(Boolean); // _immich, kind, ...
      const id = parts[2] || '';
      if (parts[1] === 'api') return await proxy(req, res, s, p.slice('/_immich/api'.length) + u.search);
      if (!/^[\w-]+$/.test(id) || !['GET', 'HEAD'].includes(req.method)) return send(res, 400, 'bad request');
      if (parts[1] === 'person') return await proxy(req, res, s, `/people/${id}/thumbnail`, { cache: true });
      if (parts[1] === 'asset') {
        if (parts[3] === 'thumb') return await proxy(req, res, s, `/assets/${id}/thumbnail?size=${encodeURIComponent(u.searchParams.get('size') || 'preview')}`, { cache: true });
        if (parts[3] === 'original') return await proxy(req, res, s, `/assets/${id}/original`, { cache: 'photos', download: u.searchParams.get('download') || '' });
        if (parts[3] === 'video') return await proxy(req, res, s, `/assets/${id}/video/playback`);
        if (parts[3] === 'kind') return await kind(res, s, id);
        if (parts[3] === 'cast') return json(res, 200, castLinks(s, id, u.searchParams.get('name')));
      }
      return send(res, 404, 'not found');
    }

    if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, 'method not allowed');
    if (p === '/login') {
      if (s) { secure(res); res.writeHead(302, { Location: '/' }); return res.end(); }
      const f = readStatic('/web/login.html');
      return send(res, 200, f.body, { 'Content-Type': f.type, 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP });
    }
    if (p === '/' || p === '/index.html') {
      if (!s) { secure(res); res.writeHead(302, { Location: '/login' }); return res.end(); }
      const f = readStatic('/index.html');
      return send(res, 200, f.body, { 'Content-Type': f.type, 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP });
    }
    const f = readStatic(p);
    if (!f) return send(res, 404, 'not found');
    if (req.headers['if-none-match'] === f.etag) { secure(res); res.writeHead(304, { ETag: f.etag }); return res.end(); }
    send(res, 200, req.method === 'HEAD' ? '' : f.body, { 'Content-Type': f.type, ETag: f.etag, 'Cache-Control': 'no-cache' });
  } catch (e) {
    console.error(req.method, req.url, e);
    if (!res.headersSent) send(res, 500, 'Something went wrong'); else res.destroy();
  }
});
server.listen(PORT, HOST, () => console.log(`Librimmich web v${VERSION} on http://${HOST}:${PORT}  ->  Immich at ${IMMICH}`));
