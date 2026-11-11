// Self-update from the GitHub repo: `npm run ship` commits installers/VERSION.txt + the installer,
// and this checks that file, downloads the new installer and runs it.
const { app, dialog, shell, BrowserWindow } = require('electron');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const RAW = 'https://raw.githubusercontent.com/enthu2005/Librimmich/main/installers/';
const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;

function get(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Librimmich-updater', 'Cache-Control': 'no-cache' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) { res.resume(); return resolve(get(res.headers.location, dest, redirects - 1)); }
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
// manual = user clicked "Check for updates" (always report the result); otherwise stay quiet unless there's an update.
async function checkForUpdates(manual = false) {
  if (busy) return { status: 'busy' };
  if (!app.isPackaged && !manual) return { status: 'dev' };
  busy = true;
  try {
    const latest = (await get(`${RAW}VERSION.txt?t=${Date.now()}`)).trim();
    const current = app.getVersion();
    if (!/^\d+\.\d+\.\d+$/.test(latest) || !newer(latest, current)) {
      if (manual) await dialog.showMessageBox({ type: 'info', message: 'Librimmich is up to date', detail: `You have v${current}.` });
      return { status: 'current', current };
    }
    const win = BrowserWindow.getAllWindows()[0];
    const { response } = await dialog.showMessageBox(win, { type: 'info', buttons: ['Update now', 'Later'], defaultId: 0, cancelId: 1, message: `Librimmich v${latest} is available`, detail: `You have v${current}. The app will download the update, then restart.` });
    if (response !== 0) return { status: 'declined', latest };
    const file = path.join(portable ? app.getPath('downloads') : os.tmpdir(), portable ? `Librimmich-${latest}-portable.exe` : 'Librimmich-Update.exe');
    await get(`${RAW}${portable ? 'Librimmich-portable.exe' : 'Librimmich-Setup.exe'}`, file);
    setProgress(1);
    if (portable) { shell.showItemInFolder(file); await dialog.showMessageBox({ message: 'Update downloaded', detail: 'The new portable version is in your Downloads folder. Close this one and run it.' }); return { status: 'downloaded', latest }; }
    spawn(file, [], { detached: true, stdio: 'ignore' }).unref();
    app.quit();
    return { status: 'installing', latest };
  } catch (e) {
    setProgress(1);
    if (manual) dialog.showErrorBox('Update check failed', e.message);
    return { status: 'error', error: e.message };
  } finally { busy = false; }
}

function startAutoUpdate() {
  setTimeout(() => checkForUpdates(false), 8000);
  setInterval(() => checkForUpdates(false), 6 * 60 * 60 * 1000);
}
module.exports = { checkForUpdates, startAutoUpdate };
