// Self-update, like Reel: `npm run ship` force-pushes VERSION.txt + the installers to the public
// librimmich-release repo (the update feed), and this checks that file, downloads the new installer and runs it.
// The feed's address is baked in at build time (package.json "updateFeed", from update-feed.local, which is not
// in git); a build made without it doesn't update itself.
const { app, dialog, shell, BrowserWindow } = require('electron');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const RAW = (() => { try { const f = String(require('./package.json').updateFeed || '').trim(); return f && !f.endsWith('/') ? `${f}/` : f; } catch { return ''; } })();
const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;

function get(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    (url.startsWith('https:') ? https : http).get(url, { headers: { 'User-Agent': 'Librimmich-updater', 'Cache-Control': 'no-cache' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) { res.resume(); return resolve(get(new URL(res.headers.location, url).href, dest, redirects - 1)); }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      if (!dest) { let s = ''; res.setEncoding('utf8'); res.on('data', (d) => { s += d; }); res.on('end', () => resolve(s)); return; }
      const total = Number(res.headers['content-length']) || 0; let got = 0;
      const out = fs.createWriteStream(dest);
      res.on('data', (d) => { got += d.length; if (total) setProgress(got / total); });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(dest)));
      out.on('error', reject);
    }).on('error', reject);
  });
}
function setProgress(p) { const w = BrowserWindow.getAllWindows()[0]; if (w) w.setProgressBar(p >= 1 ? -1 : p); }
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };

let busy = false;
let getPrefs = () => ({}), setPrefs = () => {};
let ready = null; // { file, version }: an update that is downloaded and installs when the app closes
const firstWindow = () => BrowserWindow.getAllWindows()[0];
const installerPath = (latest) => path.join(portable ? app.getPath('downloads') : os.tmpdir(), portable ? `Librimmich-${latest}-portable.exe` : 'Librimmich-Update.exe');
// silent = no installer window; relaunch = open the new version when it is done
function runInstaller(file, { silent = false, relaunch = false } = {}) {
  spawn(file, [...(silent ? ['/S'] : []), ...(relaunch ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' }).unref();
}
// manual = user clicked "Check for updates" (always report the result); otherwise stay quiet unless there's an update.
async function checkForUpdates(manual = false) {
  if (busy) return { status: 'busy' };
  if (!app.isPackaged && !manual) return { status: 'dev' };
  if (!RAW) return { status: 'off' };
  busy = true;
  try {
    const latest = (await get(`${RAW}VERSION.txt?t=${Date.now()}`)).trim();
    const current = app.getVersion();
    if (!/^\d+\.\d+\.\d+$/.test(latest) || !newer(latest, current)) {
      if (manual) await dialog.showMessageBox({ type: 'info', message: 'Librimmich is up to date', detail: `You have v${current}.` });
      return { status: 'current', current };
    }
    const win = firstWindow();
    const auto = !portable && getPrefs().autoUpdate === true;
    const file = installerPath(latest);
    // already downloaded by the automatic updater: it installs on close, or right now if they ask
    if (ready && ready.version === latest) {
      if (!manual) return { status: 'ready', latest };
      const { response } = await dialog.showMessageBox(win, { type: 'info', buttons: ['Restart and install now', 'When I close the app'], defaultId: 0, cancelId: 1, message: `Librimmich v${latest} is ready to install`, detail: `You have v${current}. The update is already downloaded.` });
      if (response === 0) { const f = ready.file; ready = null; runInstaller(f, { silent: true, relaunch: true }); app.quit(); return { status: 'installing', latest }; }
      return { status: 'ready', latest };
    }
    // automatic updates: download quietly in the background, install when the app is closed
    if (auto && !manual) {
      await get(`${RAW}Librimmich-Setup.exe`, file);
      setProgress(1);
      ready = { file, version: latest };
      firstWindow()?.webContents.send('update:ready', latest);
      return { status: 'ready', latest };
    }
    const { response, checkboxChecked } = await dialog.showMessageBox(win, { type: 'info', buttons: ['Update now', 'Later'], defaultId: 0, cancelId: 1, message: `Librimmich v${latest} is available`, detail: `You have v${current}. The app will download the update, then restart.`, ...(portable ? {} : { checkboxLabel: 'Install future updates automatically', checkboxChecked: auto }) });
    if (!portable && checkboxChecked !== auto) setPrefs({ autoUpdate: checkboxChecked });
    if (response !== 0) return { status: 'declined', latest };
    await get(`${RAW}${portable ? 'Librimmich-portable.exe' : 'Librimmich-Setup.exe'}`, file);
    setProgress(1);
    if (portable) { shell.showItemInFolder(file); await dialog.showMessageBox({ message: 'Update downloaded', detail: 'The new portable version is in your Downloads folder. Close this one and run it.' }); return { status: 'downloaded', latest }; }
    runInstaller(file);
    app.quit();
    return { status: 'installing', latest };
  } catch (e) {
    setProgress(1);
    if (manual) dialog.showErrorBox('Update check failed', e.message);
    return { status: 'error', error: e.message };
  } finally { busy = false; }
}

// prefs: { get, set } so the updater can read and remember the "install automatically" choice
function startAutoUpdate(prefs) {
  if (prefs) { getPrefs = prefs.get; setPrefs = prefs.set; }
  app.on('will-quit', () => { if (ready) { try { runInstaller(ready.file, { silent: true }); } catch { /* it will be offered again next time */ } ready = null; } });
  if (!RAW) return;
  setTimeout(() => checkForUpdates(false), 8000);
  setInterval(() => checkForUpdates(false), 6 * 60 * 60 * 1000);
}
module.exports = { checkForUpdates, startAutoUpdate };
