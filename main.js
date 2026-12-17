const { app, BrowserWindow, ipcMain, protocol, safeStorage, shell, dialog, net, nativeTheme, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { checkForUpdates, startAutoUpdate, setLanguage: setUpdaterLanguage } = require('./updater');

protocol.registerSchemesAsPrivileged([
  { scheme: 'immich', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true } },
  { scheme: 'music', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true } },
]);

app.setAppUserModelId('app.librimmich');

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const cacheDir = (sub) => path.join(app.getPath('userData'), 'cache', sub);
const languageIndex = JSON.parse(fs.readFileSync(path.join(__dirname, 'renderer', 'lang', 'index.json'), 'utf8'));
const supportedLanguage = (code) => languageIndex.languages.some((language) => language.code === code);
const deviceLanguage = languageIndex.languages.find(({ code }) => app.getLocale().toLowerCase().startsWith(code))?.code || languageIndex.default;
let nativeTranslations = {};
const setNativeLanguage = (code) => {
  if (!supportedLanguage(code)) throw new Error(`Unsupported language: ${code}`);
  nativeTranslations = JSON.parse(fs.readFileSync(path.join(__dirname, 'renderer', 'lang', `${code}.json`), 'utf8'));
  setUpdaterLanguage(code);
};
const nativeText = (text) => nativeTranslations[text] || text;

function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8').replace(/^﻿/, ''));
    let apiKey = '';
    if (raw.apiKeyEnc && safeStorage.isEncryptionAvailable()) {
      apiKey = safeStorage.decryptString(Buffer.from(raw.apiKeyEnc, 'base64'));
    } else if (raw.apiKey) apiKey = raw.apiKey;
    // saved accounts: every Immich login this PC has used, so you can switch between them
    const accounts = (raw.accounts || []).map((a) => ({ id: a.id, name: a.name || '', email: a.email || '', serverUrl: a.serverUrl || '',
      apiKey: a.keyEnc && safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(a.keyEnc, 'base64')) : a.key || '' })).filter((a) => a.apiKey);
    return { serverUrl: raw.serverUrl || '', apiKey, musicFolder: raw.musicFolder || '', prefs: raw.prefs || {}, accounts, language: supportedLanguage(raw.language) ? raw.language : deviceLanguage };
  } catch {
    return { serverUrl: '', apiKey: '', musicFolder: '', prefs: {}, accounts: [], language: deviceLanguage };
  }
}

function saveSettings(s) {
  const enc = safeStorage.isEncryptionAvailable();
  const out = { serverUrl: s.serverUrl, musicFolder: s.musicFolder, prefs: s.prefs || {}, language: s.language || deviceLanguage };
  if (enc) out.apiKeyEnc = safeStorage.encryptString(s.apiKey).toString('base64');
  else out.apiKey = s.apiKey;
  out.accounts = (s.accounts || []).map(({ apiKey, ...a }) => ({ ...a, ...(enc ? { keyEnc: safeStorage.encryptString(apiKey).toString('base64') } : { key: apiKey }) }));
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(out, null, 2));
}

let settings;
let mainWin = null;
const base = () => settings.serverUrl.replace(/\/+$/, '');

// ---------- disk cache (thumbnails + API responses) ----------

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex');
// Cache is partitioned per server and per account, so switching never shows the wrong library.
// (The first account on a server keeps the old server-only name, so its saved thumbnails stay valid.)
const scope = () => { const a = currentAccount(); return hash(base() + (a && !a.first ? `|${a.id}` : '')).slice(0, 8); };
const currentAccount = () => (settings?.accounts || []).find((a) => a.serverUrl === settings.serverUrl && a.apiKey === settings.apiKey) || null;
const norm = (u) => String(u || '').trim().replace(/\/+$/, '');
/** Who an API key belongs to, from Immich itself. */
async function whoIs(serverUrl, apiKey) {
  const res = await net.fetch(norm(serverUrl) + '/api/users/me', { headers: { 'x-api-key': apiKey, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(res.status === 401 ? 'The API key was rejected.' : `Server answered ${res.status}.`);
  return res.json();
}
/** Adds (or refreshes) the account behind the current server and key. */
async function rememberCurrent() {
  if (!settings.serverUrl || !settings.apiKey) return;
  let me = null; try { me = await whoIs(settings.serverUrl, settings.apiKey); } catch { /* offline: keep what we have */ }
  const list = settings.accounts || (settings.accounts = []);
  let a = currentAccount() || (me && list.find((x) => norm(x.serverUrl) === norm(settings.serverUrl) && x.userId === me.id));
  if (!a) { a = { id: hash(`${settings.serverUrl}|${me?.id || settings.apiKey}`).slice(0, 12), first: !list.some((x) => norm(x.serverUrl) === norm(settings.serverUrl)) }; list.push(a); }
  Object.assign(a, { serverUrl: settings.serverUrl, apiKey: settings.apiKey, ...(me ? { userId: me.id, name: me.name || '', email: me.email || '' } : {}) });
  saveSettings(settings);
}

// API responses: <key> (data) + <key>.meta (timestamp). Written data-first, so a reader that finds .meta can trust the data.
function cacheRead(sub, key) {
  try {
    const f = path.join(cacheDir(sub), scope() + key);
    const meta = JSON.parse(fs.readFileSync(f + '.meta', 'utf8'));
    return { data: fs.readFileSync(f), meta };
  } catch { return null; }
}
const madeDirs = new Set();
function cacheWrite(sub, key, data, meta) {
  const dir = cacheDir(sub);
  const f = path.join(dir, scope() + key);
  (async () => {
    await fs.promises.mkdir(dir, { recursive: true }); // cheap, and survives the folder being deleted while running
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

// Thumbnails: ONE file per image, and the extension says what it is - no sidecar to read, half the disk work.
const THUMB_TYPES = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };
const THUMB_EXT = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };
async function thumbRead(key) {
  const f = path.join(cacheDir('thumbs'), scope() + key);
  const tries = await Promise.all(Object.entries(THUMB_TYPES).map(([ext, type]) =>
    fs.promises.readFile(`${f}.${ext}`).then((data) => ({ data, type }), () => null)));
  return tries.find((t) => t && t.data.length > 0) || null;
}
function thumbWrite(key, data, type) {
  const dir = cacheDir('thumbs');
  const f = path.join(dir, scope() + key) + '.' + (THUMB_EXT[type] || 'webp');
  (async () => {
    await fs.promises.mkdir(dir, { recursive: true }); // cheap, and survives the folder being deleted while running
    const tmp = f + '.tmp' + process.pid;
    await fs.promises.writeFile(tmp, data);
    await fs.promises.rename(tmp, f);
  })().catch(() => { /* best-effort */ });
}

// Everything below is async and works in small batches: a cache with tens of thousands of thumbnails must
// never freeze the app (the old synchronous clean-up could block every request for seconds).
const tick = () => new Promise((r) => setImmediate(r));
async function listSizes(dir) {
  let names;
  try { names = await fs.promises.readdir(dir); } catch { return []; }
  const out = [];
  for (let i = 0; i < names.length; i += 150) {
    await Promise.all(names.slice(i, i + 150).filter((n) => !n.endsWith('.meta') && !n.includes('.tmp')).map(async (n) => {
      try { const st = await fs.promises.stat(path.join(dir, n)); out.push({ n, size: st.size, t: st.atimeMs }); } catch { /* gone */ }
    }));
    await tick();
  }
  return out;
}
async function dirSize(dir) { return (await listSizes(dir)).reduce((a, f) => a + f.size, 0); }
async function evict(sub, limit) {
  const dir = cacheDir(sub);
  const files = await listSizes(dir);
  let total = files.reduce((a, f) => a + f.size, 0);
  if (total <= limit) return;
  files.sort((a, b) => a.t - b.t);
  let n = 0;
  for (const f of files) {
    if (total <= limit * 0.8) break;
    await fs.promises.unlink(path.join(dir, f.n)).catch(() => {});
    await fs.promises.unlink(path.join(dir, f.n + '.meta')).catch(() => {});
    total -= f.size;
    if (++n % 100 === 0) await tick();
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

// Cap how many API calls hit the server at once. A slot is only held while a request is actually in flight
// (never while waiting to retry), so one stuck request can't block everything behind it.
let apiActive = 0;
const apiWait = [];
const apiAcquire = () => new Promise((res) => { if (apiActive < 6) { apiActive++; res(); } else apiWait.push(res); });
const apiRelease = () => { const n = apiWait.shift(); if (n) n(); else apiActive--; };

async function netJson(p, opts, key) {
  const method = opts.method || 'GET';
  const readOnly = method === 'GET' || p.startsWith('/search/');
  let lastErr;
  // Only reads are retried automatically; a delete must never be sent twice by accident.
  for (let attempt = 0; attempt < (readOnly ? 2 : 1); attempt++) {
    await apiAcquire();
    try {
      const res = await net.fetch(base() + '/api' + p, {
        method,
        headers: { 'x-api-key': settings.apiKey, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) {
        let msg = '';
        try { msg = (await res.json()).message || ''; } catch { /* no body */ }
        const err = new Error(`${res.status} ${msg || res.statusText} - ${p.split('?')[0]}`);
        err.status = res.status;
        if (res.status >= 502 && res.status <= 504) err.status = 0; // proxy hiccup: treat like a network error
        throw err;
      }
      const text = await res.text();
      failures = 0;
      setOffline(false);
      if (readOnly) cacheWrite('api', key, text, { t: Date.now() });
      else bustAt = Date.now(); // something changed on the server: every saved list is now out of date
      return text ? JSON.parse(text) : null;
    } catch (e) {
      lastErr = e;
      if (!isNetworkError(e)) throw e;   // a real answer from the server (401, 404, ...): don't retry
    } finally { apiRelease(); }
    if (attempt === 0) await sleep(500);
  }
  throw lastErr;
}

// Reads are answered from the saved copy straight away when it's recent (so the app opens instantly and a slow
// server can't stall it), and quietly refreshed in the background. F5 / Ctrl+R forces fresh data.
const API_TTL = 5 * 60 * 1000;
let bustAt = 0;
const refreshing = new Set();
async function immichFetch(p, opts = {}) {
  const method = opts.method || 'GET';
  const key = hash(method + p + (opts.body ? JSON.stringify(opts.body) : ''));
  const cacheable = method === 'GET' || p.startsWith('/search/');
  if (cacheable) {
    const hit = await cacheReadAsync('api', key);
    if (hit && hit.meta.t >= bustAt) {
      const age = Date.now() - hit.meta.t;
      if (age < API_TTL) {
        if (age > 45000 && !refreshing.has(key)) {
          refreshing.add(key);
          netJson(p, opts, key).catch(() => {}).finally(() => refreshing.delete(key));
        }
        return JSON.parse(hit.data.toString('utf8'));
      }
    }
  }
  try {
    return await netJson(p, opts, key);
  } catch (e) {
    if (isNetworkError(e)) {
      // The server isn't answering: serve whatever we saved (any age), and only call the app offline after repeated failures.
      failures++;
      const hit = cacheable ? await cacheReadAsync('api', key) : null;
      if (hit) {
        if (failures >= 2) setOffline(true);
        return JSON.parse(hit.data.toString('utf8'));
      }
    }
    throw e;
  }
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
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type === 'keyDown' && i.key === 'F11') { win.setFullScreen(!win.isFullScreen()); return; }
    if (i.type === 'keyDown' && (i.key === 'F5' || (i.control && !i.shift && i.key.toLowerCase() === 'r'))) { e.preventDefault(); bustAt = Date.now(); win.webContents.reload(); return; } // refresh = ignore saved copies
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
  setNativeLanguage(settings.language);
  rememberCurrent().catch(() => {}); // the login from before accounts existed becomes the first saved account
  // OpenStreetMap's tile policy requires an identifying User-Agent.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://tile.openstreetmap.org/*', 'https://*.tile.openstreetmap.org/*'] }, (d, cb) => {
    d.requestHeaders['User-Agent'] = `Librimmich/${app.getVersion()} (Immich desktop viewer)`;
    cb({ requestHeaders: d.requestHeaders });
  });
  // Clean the cache a minute after start, in the background, in small async steps.
  setTimeout(() => { evict('thumbs', 1.5 * 1024 ** 3).then(() => evict('api', 400 * 1024 ** 2)).catch(() => {}); }, 60000);

  // immich://asset/<id>/<kind>?size=...  and  immich://person/<id>, proxied with the API key.
  // Thumbnails are cached on disk so they appear instantly and work offline.
  // Thumbnails: a grid can ask for hundreds at once. Run a few at a time, newest request first (the tiles on screen
  // matter more than ones already scrolled past), skip requests the page has cancelled, and cap the backlog.
  const THUMB_PARALLEL = 8, THUMB_BACKLOG = 800;
  const thumbQueue = [];
  let thumbActive = 0;
  const thumbPending = new Map(); // key -> in-flight download shared by identical requests
  function thumbPump() {
    while (thumbActive < THUMB_PARALLEL && thumbQueue.length) {
      const t = thumbQueue.pop();
      if (t.signal?.aborted) { t.resolve(new Response('cancelled', { status: 499 })); continue; }
      thumbActive++;
      t.job().then(t.resolve, (e) => t.resolve(new Response(String(e), { status: 502 }))).finally(() => { thumbActive--; thumbPump(); });
    }
  }
  const thumbRun = (job, signal) => new Promise((resolve) => {
    if (thumbQueue.length >= THUMB_BACKLOG) thumbQueue.shift().resolve(new Response('busy', { status: 503 }));
    thumbQueue.push({ job, signal, resolve });
    thumbPump();
  });

  async function downloadThumb(target, key) {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await net.fetch(base() + '/api' + target, { headers: { 'x-api-key': settings.apiKey }, signal: AbortSignal.timeout(15000) });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          const type = res.headers.get('content-type') || 'image/webp';
          if (buf.length > 0 && type.startsWith('image/')) thumbWrite(key, buf, type);
          return { buf, type };
        }
        if (res.status >= 400 && res.status < 500) return { status: res.status }; // definite "no such thumbnail"
        lastErr = new Error('Server answered ' + res.status);
      } catch (e) { lastErr = e; }
      if (attempt === 0) await sleep(400);
    }
    throw lastErr;
  }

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
    try {
      if (!cacheable) {
        // video / original: stream straight through (no queueing, these are long-lived)
        const headers = { 'x-api-key': settings.apiKey };
        const range = req.headers.get('range');
        if (range) headers.Range = range;
        // When the page lets go of the video (element removed, src cleared, user closed the viewer) the upstream
        // download MUST be cancelled too. If it isn't, the server keeps streaming into a connection nobody reads, and
        // after a handful of those Chromium's per-server connection limit is used up: thumbnails and lists then wait forever.
        const ac = new AbortController();
        if (req.signal) { if (req.signal.aborted) ac.abort(); else req.signal.addEventListener('abort', () => ac.abort(), { once: true }); }
        const res = await net.fetch(base() + '/api' + target, { headers, signal: ac.signal });
        const h = new Headers(res.headers);
        h.set('Access-Control-Allow-Origin', '*');
        let body = null;
        if (res.body) {
          const reader = res.body.getReader();
          body = new ReadableStream({
            async pull(controller) {
              try {
                const { done, value } = await reader.read();
                if (done) controller.close(); else controller.enqueue(value);
              } catch (e) { try { controller.error(e); } catch { /* already closed */ } }
            },
            cancel() { ac.abort(); },                       // the consumer hung up: close the upstream connection
          });
        }
        return new Response(body, { status: res.status, statusText: res.statusText, headers: h });
      }
      const key = hash(target);
      const hit = await thumbRead(key);
      if (hit) return new Response(hit.data, { headers: { 'Content-Type': hit.type, ...cors } });
      return await thumbRun(async () => {
        let p = thumbPending.get(key);
        if (!p) { p = downloadThumb(target, key).finally(() => thumbPending.delete(key)); thumbPending.set(key, p); }
        const r = await p;
        if (r.buf) return new Response(r.buf, { headers: { 'Content-Type': r.type, ...cors } });
        return new Response('no thumbnail', { status: r.status || 404, headers: cors });
      }, req.signal);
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
    const r = await net.fetch(pathToFileURL(f).href, { headers: req.headers.get('range') ? { Range: req.headers.get('range') } : {} });
    const hd = new Headers(r.headers); hd.set('Access-Control-Allow-Origin', '*'); // so the beat detector may read the audio
    return new Response(r.body, { status: r.status, headers: hd });
  });

  const accountList = () => (settings.accounts || []).map((a) => ({ id: a.id, name: a.name, email: a.email, serverUrl: a.serverUrl, current: a === currentAccount() }));
  ipcMain.handle('language:index', () => JSON.parse(fs.readFileSync(path.join(__dirname, 'renderer', 'lang', 'index.json'), 'utf8')));
  ipcMain.handle('language:set', (_e, code) => {
    if (!supportedLanguage(code)) throw new Error(`Unsupported language: ${code}`);
    if (settings.language !== code) {
      settings.language = code;
      saveSettings(settings);
    }
    setNativeLanguage(code);
    return true;
  });
  ipcMain.handle('language:load', (_e, code) => {
    const langDir = path.join(__dirname, 'renderer', 'lang');
    const index = JSON.parse(fs.readFileSync(path.join(langDir, 'index.json'), 'utf8'));
    if (!index.languages.some((language) => language.code === code)) throw new Error(`Unsupported language: ${code}`);
    return JSON.parse(fs.readFileSync(path.join(langDir, `${code}.json`), 'utf8'));
  });
  ipcMain.handle('settings:get', () => ({ serverUrl: settings.serverUrl, hasKey: !!settings.apiKey, musicFolder: settings.musicFolder, prefs: settings.prefs, accounts: accountList() }));
  ipcMain.handle('settings:save', async (_e, s) => {
    const before = `${settings.serverUrl}|${settings.apiKey}`;
    settings = { ...settings, ...s, accounts: settings.accounts || [], apiKey: s.apiKey || settings.apiKey, prefs: { ...settings.prefs, ...(s.prefs || {}) } };
    saveSettings(settings);
    if (`${settings.serverUrl}|${settings.apiKey}` !== before) { bustAt = Date.now(); await rememberCurrent(); } // a new login: remember it as an account
    return true;
  });
  ipcMain.handle('accounts:list', () => accountList());
  ipcMain.handle('accounts:switch', (_e, id) => {
    const a = (settings.accounts || []).find((x) => x.id === id);
    if (!a) throw new Error('That account is no longer saved.');
    settings.serverUrl = a.serverUrl; settings.apiKey = a.apiKey;
    saveSettings(settings); bustAt = Date.now(); failures = 0; setOffline(false);
    return true;
  });
  ipcMain.handle('accounts:remove', (_e, id) => {
    const a = (settings.accounts || []).find((x) => x.id === id);
    if (!a) return true;
    if (a === currentAccount()) throw new Error('Switch to another account before removing this one.');
    settings.accounts = settings.accounts.filter((x) => x !== a); saveSettings(settings);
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
  ipcMain.handle('cache:stats', async () => ({ thumbs: await dirSize(cacheDir('thumbs')), api: await dirSize(cacheDir('api')) }));
  ipcMain.handle('cache:clear', () => {
    madeDirs.clear(); for (const s of ['thumbs', 'api']) fs.rmSync(cacheDir(s), { recursive: true, force: true }); return true; });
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
        filters: ext ? [{ name: `${ext.toUpperCase()} ${nativeText('file')}`, extensions: [ext] }, { name: nativeText('All files'), extensions: ['*'] }] : undefined,
      });
      if (r.canceled || !r.filePath) return null;
      dest = r.filePath;
    }
    await fetchOriginalTo(id, dest, e.sender);
    return dest;
  });

  // Download many originals into one folder the user picks (progress goes back as 'bulk:progress').
  ipcMain.handle('asset:downloadMany', async (e, { items }) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    let dir = process.env.LIBRIMMICH_SAVE_DIR; // automated tests: skip the dialog
    if (!dir) {
      const r = await dialog.showOpenDialog(win, { title: nativeText('Choose a folder for the downloads'), defaultPath: app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      dir = r.filePaths[0];
    }
    const used = new Set();
    let done = 0, failed = 0;
    for (const it of items) {
      let fname = path.basename(String(it.name || it.id)).replace(/[<>:"/\|?*]+/g, '_') || it.id;
      const ext = path.extname(fname), stem = fname.slice(0, fname.length - ext.length);
      for (let n = 1; used.has(fname.toLowerCase()) || fs.existsSync(path.join(dir, fname)); n++) fname = stem + ' (' + n + ')' + ext;
      used.add(fname.toLowerCase());
      try { await fetchOriginalTo(it.id, path.join(dir, fname), e.sender); done++; } catch { failed++; }
      e.sender.send('bulk:progress', { done: done + failed, total: items.length });
    }
    return { dir, done, failed };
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
  // Upload an edited photo / finished video to Immich as a new asset (the original is never touched).
  ipcMain.handle('asset:upload', async (_e, { name, data, mime, createdAt }) => {
    const form = new FormData();
    form.append('deviceAssetId', `librimmich-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    form.append('deviceId', 'librimmich');
    form.append('fileCreatedAt', new Date(createdAt || Date.now()).toISOString());
    form.append('fileModifiedAt', new Date().toISOString());
    form.append('assetData', new Blob([Buffer.from(data)], { type: mime || 'application/octet-stream' }), name);
    const res = await net.fetch(base() + '/api/assets', { method: 'POST', headers: { 'x-api-key': settings.apiKey, Accept: 'application/json' }, body: form });
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.json()).message || ''; } catch { /* no body */ }
      throw new Error(`${res.status} ${msg || res.statusText}`);
    }
    bustAt = Date.now(); // the library changed: saved lists are out of date
    return res.json();
  });
  // Full screen for the whole window; pass true/false to force it, nothing to toggle.
  ipcMain.handle('window:fullscreen', (e, want) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return false;
    win.setFullScreen(typeof want === 'boolean' ? want : !win.isFullScreen());
    return win.isFullScreen();
  });
  ipcMain.handle('shell:reveal', (_e, p) => shell.showItemInFolder(p));

  createWindow();
  ipcMain.handle('app:checkUpdate', () => checkForUpdates(true));
  startAutoUpdate();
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
