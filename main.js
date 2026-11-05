const { app, BrowserWindow, ipcMain, protocol, safeStorage, shell, dialog, net, nativeTheme, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

protocol.registerSchemesAsPrivileged([
  { scheme: 'immich', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true } },
  { scheme: 'music', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true } },
]);

app.setAppUserModelId('app.librimmich');

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const cacheDir = (sub) => path.join(app.getPath('userData'), 'cache', sub);

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8').replace(/^﻿/, ''));
    let apiKey = '';
    if (raw.apiKeyEnc && safeStorage.isEncryptionAvailable()) {
      apiKey = safeStorage.decryptString(Buffer.from(raw.apiKeyEnc, 'base64'));
    } else if (raw.apiKey) apiKey = raw.apiKey;
    return { serverUrl: raw.serverUrl || '', apiKey, musicFolder: raw.musicFolder || '', prefs: raw.prefs || {} };
  } catch {
    return { serverUrl: '', apiKey: '', musicFolder: '', prefs: {} };
  }
}

function saveSettings(s) {
  const out = { serverUrl: s.serverUrl, musicFolder: s.musicFolder, prefs: s.prefs || {} };
  if (safeStorage.isEncryptionAvailable()) out.apiKeyEnc = safeStorage.encryptString(s.apiKey).toString('base64');
  else out.apiKey = s.apiKey;
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(out, null, 2));
}

let settings;
let mainWin = null;
const base = () => settings.serverUrl.replace(/\/+$/, '');

// ---------- disk cache (thumbnails + API responses) ----------

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex');
// Cache is partitioned per server so switching servers never shows the wrong library.
const scope = () => hash(base()).slice(0, 8);

function cacheRead(sub, key) {
  try {
    const f = path.join(cacheDir(sub), scope() + key);
    const meta = JSON.parse(fs.readFileSync(f + '.meta', 'utf8'));
    return { data: fs.readFileSync(f), meta };
  } catch { return null; }
}
// Writes are fire-and-forget so a cache miss never blocks the UI; data lands before its .meta file,
// so a reader that finds the .meta can always trust the data.
const madeDirs = new Set();
function cacheWrite(sub, key, data, meta) {
  const dir = cacheDir(sub);
  const f = path.join(dir, scope() + key);
  (async () => {
    if (!madeDirs.has(dir)) { await fs.promises.mkdir(dir, { recursive: true }); madeDirs.add(dir); }
    const tmp = f + '.tmp' + process.pid;
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, f);
    await fs.promises.writeFile(f + '.meta', JSON.stringify(meta));
  })().catch(() => { /* cache is best-effort */ });
}

async function cacheReadAsync(sub, key) {
  try {
    const f = path.join(cacheDir(sub), scope() + key);
    const [meta, data] = await Promise.all([fs.promises.readFile(f + '.meta', 'utf8'), fs.promises.readFile(f)]);
    return { data, meta: JSON.parse(meta) };
  } catch { return null; }
}

function dirSize(dir) {
  let total = 0;
  try { for (const n of fs.readdirSync(dir)) { try { total += fs.statSync(path.join(dir, n)).size; } catch { /* gone */ } } } catch { /* none */ }
  return total;
}

function evict(sub, limit) {
  const dir = cacheDir(sub);
  let files;
  try { files = fs.readdirSync(dir).filter((n) => !n.endsWith('.meta')).map((n) => ({ n, ...fs.statSync(path.join(dir, n)) })); } catch { return; }
  let total = files.reduce((a, f) => a + f.size, 0);
  if (total <= limit) return;
  files.sort((a, b) => a.atimeMs - b.atimeMs);
  for (const f of files) {
    if (total <= limit * 0.8) break;
    try { fs.unlinkSync(path.join(dir, f.n)); fs.unlinkSync(path.join(dir, f.n + '.meta')); total -= f.size; } catch { /* ignore */ }
  }
}

let offline = false;
let pingTimer = null;
function setOffline(v) {
  if (offline === v) return;
  offline = v;
  mainWin?.webContents.send('offline', v);
  clearInterval(pingTimer);
  if (v) {
    // While "offline", quietly check the server so the badge clears as soon as it's reachable again.
    pingTimer = setInterval(async () => {
      try {
        const r = await net.fetch(base() + '/api/server/ping', { signal: AbortSignal.timeout(8000) });
        if (r.ok) { failures = 0; setOffline(false); }
      } catch { /* still unreachable */ }
    }, 8000);
  }
}

const isNetworkError = (e) => !e.status;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0; // consecutive network failures; one slow request must not flip the whole app "offline"

// Cap how many API calls hit the server at once; a flood of parallel requests is what makes it time out.
let apiActive = 0;
const apiWait = [];
const apiAcquire = () => new Promise((res) => { if (apiActive < 6) { apiActive++; res(); } else apiWait.push(res); });
const apiRelease = () => { const n = apiWait.shift(); if (n) n(); else apiActive--; };

async function immichFetch(p, opts = {}) {
  const method = opts.method || 'GET';
  const key = hash(method + p + (opts.body ? JSON.stringify(opts.body) : ''));
  let lastErr;
  await apiAcquire();
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await net.fetch(base() + '/api' + p, {
          method,
          headers: { 'x-api-key': settings.apiKey, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
          body: opts.body ? JSON.stringify(opts.body) : undefined,
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) {
          let msg = '';
          try { msg = (await res.json()).message || ''; } catch { /* no body */ }
          const err = new Error(`${res.status} ${msg || res.statusText} — ${p.split('?')[0]}`);
          err.status = res.status;
          if (res.status >= 502 && res.status <= 504) err.status = 0; // proxy hiccup: treat like a network error
          throw err;
        }
        const text = await res.text();
        failures = 0;
        setOffline(false);
        if (method === 'GET' || p.startsWith('/search/')) cacheWrite('api', key, text, { t: Date.now() });
        return text ? JSON.parse(text) : null;
      } catch (e) {
        lastErr = e;
        if (!isNetworkError(e)) throw e;     // a real answer from the server (401, 404, …): don't retry
        if (attempt < 2) await sleep(500 * (attempt + 1));
      }
    }
  } finally { apiRelease(); }
  // Still failing after retries: serve what we saved, and only call the app offline after repeated failures.
  failures++;
  const hit = cacheRead('api', key);
  if (hit) {
    if (failures >= 2) setOffline(true);
    return JSON.parse(hit.data.toString('utf8'));
  }
  throw lastErr;
}

// ---------- window ----------

// Streams an asset's original file to `dest`, reporting progress to the renderer.
async function fetchOriginalTo(id, dest, sender) {
  const res = await net.fetch(base() + '/api/assets/' + id + '/original', { headers: { 'x-api-key': settings.apiKey } });
  if (!res.ok) throw new Error('Server answered ' + res.status + ' ' + res.statusText);
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0, last = 0;
  const counter = new Transform({ transform(chunk, _enc, cb) {
    got += chunk.length;
    const now = Date.now();
    if (now - last > 150) { last = now; sender.send('download:progress', { id, got, total }); }
    cb(null, chunk);
  } });
  try {
    await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(dest));
  } catch (err) { try { fs.unlinkSync(dest); } catch { /* partial file already gone */ } throw err; }
  sender.send('download:progress', { id, got: total || got, total: total || got });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1480, height: 920, minWidth: 980, minHeight: 640,
    backgroundColor: '#111113',
    title: 'Librimmich',
    icon: path.join(__dirname, 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#e8e8ea', height: 52 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  mainWin = win;
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => { mainWin = null; });
  win.on('enter-full-screen', () => win.webContents.send('fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('fullscreen', false));
  // F12 / Ctrl+Shift+I open DevTools (handy for reporting problems)
  win.webContents.on('before-input-event', (_e, i) => {
    if (i.type === 'keyDown' && i.key === 'F11') { win.setFullScreen(!win.isFullScreen()); return; }
    if (i.type === 'keyDown' && (i.key === 'F12' || (i.control && i.shift && i.key.toLowerCase() === 'i'))) win.webContents.toggleDevTools();
  });
  return win;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else app.on('second-instance', () => { if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); } });

app.whenReady().then(() => {
  if (!gotLock) return;
  settings = loadSettings();
  // OpenStreetMap's tile policy requires an identifying User-Agent.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://tile.openstreetmap.org/*', 'https://*.tile.openstreetmap.org/*'] }, (d, cb) => {
    d.requestHeaders['User-Agent'] = `Librimmich/${app.getVersion()} (Immich desktop viewer)`;
    cb({ requestHeaders: d.requestHeaders });
  });
  setTimeout(() => { evict('thumbs', 1.5 * 1024 ** 3); evict('api', 400 * 1024 ** 2); }, 8000);

  // immich://asset/<id>/<kind>?size=...  and  immich://person/<id>, proxied with the API key.
  // Thumbnails are cached on disk so they appear instantly and work offline.
  // Thumbnails are fetched a few at a time (a grid can ask for hundreds at once) and retried on failures.
  let thumbActive = 0;
  const thumbWait = [];
  const thumbAcquire = () => new Promise((res) => { if (thumbActive < 6) { thumbActive++; res(); } else thumbWait.push(res); });
  const thumbRelease = () => { const n = thumbWait.shift(); if (n) n(); else thumbActive--; };

  protocol.handle('immich', async (req) => {
    if (!settings.serverUrl) return new Response('not configured', { status: 503 });
    const u = new URL(req.url);
    const parts = u.pathname.split('/').filter(Boolean);
    let target, cacheable = false;
    if (u.hostname === 'asset') {
      const [id, kind] = parts;
      if (kind === 'thumb') { target = `/assets/${id}/thumbnail?size=${u.searchParams.get('size') || 'preview'}`; cacheable = true; }
      else if (kind === 'original') target = `/assets/${id}/original`;
      else if (kind === 'video') target = `/assets/${id}/video/playback`;
    } else if (u.hostname === 'person') { target = `/people/${parts[0]}/thumbnail`; cacheable = true; }
    if (!target) return new Response('bad request', { status: 400 });

    const cors = { 'Access-Control-Allow-Origin': '*' };
    const key = hash(target);
    if (cacheable) {
      const hit = await cacheReadAsync('thumbs', key);
      if (hit && hit.data.length > 0 && String(hit.meta.type).startsWith('image/')) return new Response(hit.data, { headers: { 'Content-Type': hit.meta.type, ...cors } });
    }
    const headers = { 'x-api-key': settings.apiKey };
    const range = req.headers.get('range');
    if (range) headers.Range = range;
    try {
      if (!cacheable) {
        // video / original: stream straight through (no queueing, these are long-lived)
        const res = await net.fetch(base() + '/api' + target, { headers });
        const h = new Headers(res.headers);
        h.set('Access-Control-Allow-Origin', '*');
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
      }
      await thumbAcquire();
      try {
        let res, lastErr;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            res = await net.fetch(base() + '/api' + target, { headers, signal: AbortSignal.timeout(30000) });
            if (res.ok || (res.status >= 400 && res.status < 500)) break; // success, or a definite "no such thumbnail"
            lastErr = new Error('Server answered ' + res.status);
          } catch (e) { lastErr = e; res = null; }
          await sleep(400 * (attempt + 1));
        }
        if (!res || !res.ok) {
          if (res) return new Response(await res.text(), { status: res.status, headers: cors });
          return new Response(String(lastErr), { status: 502, headers: cors });
        }
        const buf = Buffer.from(await res.arrayBuffer());
        const type = res.headers.get('content-type') || 'image/webp';
        if (buf.length > 0 && type.startsWith('image/')) cacheWrite('thumbs', key, buf, { type });
        return new Response(buf, { headers: { 'Content-Type': type, ...cors } });
      } finally { thumbRelease(); }
    } catch (e) {
      return new Response(String(e), { status: 502, headers: cors });
    }
  });

  // music://track/<index> -> files from the chosen music folder
  protocol.handle('music', async (req) => {
    const u = new URL(req.url);
    const files = listMusic();
    const f = files[Number(u.pathname.replace('/', ''))];
    if (!f) return new Response('not found', { status: 404 });
    return net.fetch('file:///' + f.replace(/\\/g, '/'), { headers: req.headers.get('range') ? { Range: req.headers.get('range') } : {} });
  });

  ipcMain.handle('settings:get', () => ({ serverUrl: settings.serverUrl, hasKey: !!settings.apiKey, musicFolder: settings.musicFolder, prefs: settings.prefs }));
  ipcMain.handle('settings:save', (_e, s) => {
    settings = { ...settings, ...s, apiKey: s.apiKey || settings.apiKey, prefs: { ...settings.prefs, ...(s.prefs || {}) } };
    saveSettings(settings);
    return true;
  });
  ipcMain.handle('theme:set', (e, t) => {
    nativeTheme.themeSource = t;
    const win = BrowserWindow.fromWebContents(e.sender);
    win?.setTitleBarOverlay({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#e8e8ea' : '#222222', height: 52 });
  });
  ipcMain.handle('api', (_e, p, opts) => immichFetch(p, opts));
  ipcMain.handle('api:test', async (_e, serverUrl, apiKey) => {
    const res = await net.fetch(serverUrl.replace(/\/+$/, '') + '/api/users/me', { headers: { 'x-api-key': apiKey, Accept: 'application/json' } });
    if (!res.ok) throw new Error(res.status === 401 ? 'The API key was rejected.' : `Server answered ${res.status}.`);
    return res.json();
  });
  // Which of the endpoints this app uses does the API key actually have access to?
  ipcMain.handle('api:permissions', async () => {
    const checks = [['Library & search', '/search/metadata', { method: 'POST', body: { size: 1 } }], ['Albums', '/albums'], ['People', '/people?size=1'], ['Memories', '/memories'], ['Map', '/map/markers'], ['Timeline', '/timeline/buckets?size=MONTH']];
    const out = [];
    for (const [name, p, o] of checks) {
      try {
        const res = await net.fetch(base() + '/api' + p, { method: o?.method || 'GET', headers: { 'x-api-key': settings.apiKey, 'Content-Type': 'application/json' }, body: o?.body ? JSON.stringify(o.body) : undefined });
        let msg = '';
        if (!res.ok) { try { msg = (await res.json()).message || ''; } catch { /* none */ } }
        out.push({ name, ok: res.ok, status: res.status, msg });
      } catch (e) { out.push({ name, ok: false, status: 0, msg: String(e.message || e) }); }
    }
    return out;
  });
  ipcMain.handle('music:pick', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (r.canceled) return null;
    settings.musicFolder = r.filePaths[0];
    saveSettings(settings);
    return listMusic().length;
  });
  ipcMain.handle('music:list', () => listMusic().map((f, i) => ({ url: `music://track/${i}`, name: path.basename(f).replace(/\.[^.]+$/, '') })));
  ipcMain.handle('cache:stats', () => ({ thumbs: dirSize(cacheDir('thumbs')), api: dirSize(cacheDir('api')) }));
  ipcMain.handle('cache:clear', () => { for (const s of ['thumbs', 'api']) fs.rmSync(cacheDir(s), { recursive: true, force: true }); return true; });
  ipcMain.handle('file:save', async (e, { name, data, filters }) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (process.env.LIBRIMMICH_SAVE_DIR) { // automated tests: skip the dialog
      const p = path.join(process.env.LIBRIMMICH_SAVE_DIR, name);
      fs.writeFileSync(p, Buffer.from(data));
      return p;
    }
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('videos'), name), filters });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, Buffer.from(data));
    return r.filePath;
  });
  // Download the untouched original (photo or video) straight to disk, with progress.
  ipcMain.handle('asset:download', async (e, { id, name }) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const fname = path.basename(String(name || id)).replace(/[<>:"/\|?*]+/g, '_') || id;
    let dest;
    if (process.env.LIBRIMMICH_SAVE_DIR) dest = path.join(process.env.LIBRIMMICH_SAVE_DIR, fname); // automated tests
    else {
      const ext = path.extname(fname).slice(1);
      const r = await dialog.showSaveDialog(win, {
        defaultPath: path.join(app.getPath('downloads'), fname),
        filters: ext ? [{ name: ext.toUpperCase() + ' file', extensions: [ext] }, { name: 'All files', extensions: ['*'] }] : undefined,
      });
      if (r.canceled || !r.filePath) return null;
      dest = r.filePath;
    }
    await fetchOriginalTo(id, dest, e.sender);
    return dest;
  });

  // Save the original into a temp folder and open it with whatever app Windows uses for that file type
  // (the built-in player can't decode every format, e.g. HEVC from iPhones).
  ipcMain.handle('asset:open', async (e, { id, name }) => {
    const dir = path.join(app.getPath('temp'), 'Librimmich-open');
    fs.mkdirSync(dir, { recursive: true });
    const fname = path.basename(String(name || id)).replace(/[<>:"/\|?*]+/g, '_') || id;
    const dest = path.join(dir, id.slice(0, 8) + '-' + fname);
    if (!fs.existsSync(dest)) await fetchOriginalTo(id, dest, e.sender);
    const err = await shell.openPath(dest);
    if (err) throw new Error(err);
    return dest;
  });
  ipcMain.handle('app:version', () => app.getVersion());
  // Full screen for the whole window; pass true/false to force it, nothing to toggle.
  ipcMain.handle('window:fullscreen', (e, want) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return false;
    win.setFullScreen(typeof want === 'boolean' ? want : !win.isFullScreen());
    return win.isFullScreen();
  });
  ipcMain.handle('shell:reveal', (_e, p) => shell.showItemInFolder(p));

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

function listMusic() {
  if (!settings.musicFolder) return [];
  const out = [];
  const walk = (d, depth) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (/\.(mp3|m4a|flac|ogg|wav|opus)$/i.test(e.name)) out.push(p);
    }
  };
  walk(settings.musicFolder, 0);
  return out;
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
