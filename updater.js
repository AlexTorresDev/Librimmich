// Self-update. `npm run ship` force-pushes VERSION.txt, SHA256SUMS.txt and the installers to the public
// librimmich-release repo on Gitea. This checks VERSION.txt quietly (8 s after start, every 6 h) and from
// Settings › Check for updates, and nothing happens without the user saying so:
//   1. it asks before downloading anything;
//   2. the installer is saved to the Downloads folder (not a hidden temp folder) and its SHA-256 must match the
//      line for it in SHA256SUMS.txt, or it is deleted and nothing runs;
//   3. it asks again, then opens the installer normally (its own window, never silent) and closes Librimmich.
// Only ever over HTTPS from development.enthujan.com (redirects included): anything else is refused.
const { app, dialog, shell, BrowserWindow } = require('electron');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const APP = 'Librimmich';
const HOST = 'development.enthujan.com';
const RAW = `https://${HOST}/enthu-a2005/librimmich-release/raw/branch/main/`;
const SETUP = 'Librimmich-Setup.exe';
const PORTABLE = 'Librimmich-portable.exe';
const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
let translations = {};

function setLanguage(code) {
  const dir = path.join(__dirname, 'renderer', 'lang');
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  if (!index.languages.some((language) => language.code === code)) throw new Error(`Unsupported language: ${code}`);
  translations = JSON.parse(fs.readFileSync(path.join(dir, `${code}.json`), 'utf8'));
}

function translate(text) {
  if (Object.hasOwn(translations, text)) return translations[text];
  for (const [template, value] of Object.entries(translations)
    .sort((a, b) => b[0].replace(/\{\w+\}/g, '').length - a[0].replace(/\{\w+\}/g, '').length)) {
    const parameters = [];
    const pattern = template.split(/(\{\w+\})/).map((part) => {
      if (/^\{\w+\}$/.test(part)) { parameters.push(part.slice(1, -1)); return '(.+?)'; }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('');
    const matches = text.match(new RegExp(`^${pattern}$`));
    if (matches) return parameters.reduce((result, name, i) => result.replaceAll(`{${name}}`, matches[i + 1]), value);
  }
  return text;
}

const format = (template, values = {}) => Object.entries(values).reduce(
  (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
  translations[template] || template,
);

// Text (no dest) or a file (dest); a file resolves to its SHA-256 in hex, worked out while it downloads.
function get(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch { return reject(new Error('bad update address')); }
    if (u.protocol !== 'https:' || u.hostname !== HOST) return reject(new Error(`refused to download from ${u.protocol}//${u.hostname}`));
    https.get(u, { headers: { 'User-Agent': `${APP}-updater`, 'Cache-Control': 'no-cache' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) { res.resume(); return resolve(get(new URL(res.headers.location, url).href, dest, redirects - 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      if (!dest) { let s = ''; res.setEncoding('utf8'); res.on('data', (d) => { s += d; }); res.on('end', () => resolve(s)); return; }
      const total = Number(res.headers['content-length']) || 0; let got = 0;
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(dest);
      res.on('data', (d) => { got += d.length; hash.update(d); if (total) setProgress(got / total); });
      res.on('error', reject);
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(hash.digest('hex'))));
      out.on('error', reject);
    }).on('error', reject);
  });
}
function setProgress(p) { const w = BrowserWindow.getAllWindows()[0]; if (w) w.setProgressBar(p >= 1 ? -1 : p); }
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };

// SHA256SUMS.txt: "<64 hex>  <file name>" per line, as sha256sum writes it
function expectedHash(sums, name) {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
}

// Downloads `name` to `file` and checks it. Throws (and leaves nothing behind) unless the hash matches.
async function downloadVerified(name, file) {
  const expected = expectedHash(await get(`${RAW}SHA256SUMS.txt?t=${Date.now()}`), name);
  if (!expected) throw new Error(`The update server has no SHA-256 hash for ${name}, so it wasn't downloaded.`);
  const part = `${file}.part`;
  try {
    const actual = await get(`${RAW}${name}`, part);
    if (actual !== expected) throw new Error(`The downloaded ${name} didn't match its published SHA-256 hash, so it was deleted. Nothing was installed.`);
    fs.rmSync(file, { force: true });
    fs.renameSync(part, file);
    return actual;
  } catch (e) { fs.rmSync(part, { force: true }); throw e; } finally { setProgress(1); }
}

let busy = false;
let declined = null; // a version the user said "Later" to: the automatic check doesn't ask about it again this run
// manual = the user asked (always report the result); otherwise stay quiet unless there's an update.
async function checkForUpdates(manual = false) {
  if (busy) return { status: 'busy' };
  if (!app.isPackaged && !manual) return { status: 'dev' };
  busy = true;
  try {
    const latest = (await get(`${RAW}VERSION.txt?t=${Date.now()}`)).trim();
    const current = app.getVersion();
    if (!/^\d+\.\d+\.\d+$/.test(latest) || !newer(latest, current)) {
      if (manual) await dialog.showMessageBox({ type: 'info', message: format('Librimmich is up to date'), detail: format('You have v{version}.', { version: current }) });
      return { status: 'current', current };
    }
    if (!manual && declined === latest) return { status: 'declined', latest };
    const win = BrowserWindow.getAllWindows()[0];
    const ask = await dialog.showMessageBox(win, { type: 'info', buttons: [format('Download'), format('Later')], defaultId: 0, cancelId: 1, message: format('Librimmich v{version} is available', { version: latest }), detail: `${format('You have v{version}.', { version: current })} ${format('The {package} will be saved to your Downloads folder and checked before anything runs.', { package: format(portable ? 'new portable version' : 'installer') })}` });
    if (ask.response !== 0) { declined = latest; return { status: 'declined', latest }; }
    const name = portable ? PORTABLE : SETUP;
    const file = path.join(app.getPath('downloads'), portable ? `${APP}-${latest}-portable.exe` : `${APP}-Setup-${latest}.exe`);
    const hash = await downloadVerified(name, file);
    if (portable) {
      shell.showItemInFolder(file);
      await dialog.showMessageBox(win, { type: 'info', message: format('Librimmich v{version} is downloaded', { version: latest }), detail: format("It's in your Downloads folder and its SHA-256 matches ({hash}…). Close this copy and run the new one.", { hash: hash.slice(0, 16) }) });
      return { status: 'downloaded', latest };
    }
    const go = await dialog.showMessageBox(win, { type: 'info', buttons: [format('Install now'), format('Later')], defaultId: 0, cancelId: 1, message: format('Librimmich v{version} is downloaded and checked', { version: latest }), detail: `${format('Its SHA-256 matches the published one ({hash}…).', { hash: hash.slice(0, 16) })}\n\n${format('Install now closes Librimmich and opens the installer. Later leaves it in your Downloads folder to run whenever you like.')}` });
    if (go.response !== 0) { shell.showItemInFolder(file); return { status: 'downloaded', latest }; }
    const err = await shell.openPath(file); // opened the way a double-click would, in its own window
    if (err) throw new Error(format("Couldn't open the installer: {error}", { error: err }));
    app.quit();
    return { status: 'installing', latest };
  } catch (e) {
    setProgress(1);
    if (manual) dialog.showErrorBox(format('Update failed'), translate(e.message));
    return { status: 'error', error: e.message };
  } finally { busy = false; }
}

function startAutoUpdate() {
  setTimeout(() => checkForUpdates(false), 8000);
  setInterval(() => checkForUpdates(false), 6 * 60 * 60 * 1000);
}
module.exports = { checkForUpdates, startAutoUpdate, expectedHash, setLanguage };
