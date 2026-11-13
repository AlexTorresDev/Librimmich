// npm run ship -- "what changed" [--bump]
// Builds the Windows installer + portable exe, copies them into installers/ under fixed names,
// commits everything and pushes, so another PC only needs `git pull` and can run the installer.
// Then, like Reel's publish.sh, it force-pushes VERSION.txt + both exes as one commit to the public
// librimmich-release repo (the update feed), where installed copies find them within a few hours.
// Needs update-feed.local (the feed's raw address, baked into the build) and releases-remote.local
// (the release repo's git address), both kept out of git.
const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
process.chdir(root);
const run = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', ...opts });
const local = (f) => { if (!fs.existsSync(f)) throw new Error(`${f} is missing (see the top of scripts/ship.js)`); return fs.readFileSync(f, 'utf8').split(/\r?\n/)[0].trim(); };
const feed = local('update-feed.local');
const releases = local('releases-remote.local');
const args = process.argv.slice(2);
const bump = !args.includes('--no-bump'); // a new version number is what tells installed apps to update
const message = args.filter((a) => a !== '--bump' && a !== '--no-bump').join(' ').trim() || 'Update';

if (bump) run('npm version patch --no-git-tag-version');
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));

run(`npx electron-builder --win --publish never -c.extraMetadata.updateFeed=${feed}`);

fs.mkdirSync('installers', { recursive: true });
const copies = [
  [`release/Librimmich Setup ${version}.exe`, 'installers/Librimmich-Setup.exe'],
  [`release/Librimmich-${version}-portable.exe`, 'installers/Librimmich-portable.exe'],
];
for (const [from, to] of copies) {
  if (!fs.existsSync(from)) throw new Error(`Build output missing: ${from}`);
  fs.copyFileSync(from, to);
}
fs.writeFileSync('installers/VERSION.txt', `${version}\n`);

// publish to the update feed: one commit, replaced each time, so the release repo never grows
const rel = fs.mkdtempSync(path.join(os.tmpdir(), 'librimmich-release-'));
for (const f of ['VERSION.txt', 'Librimmich-Setup.exe', 'Librimmich-portable.exe']) fs.copyFileSync(path.join('installers', f), path.join(rel, f));
fs.writeFileSync(path.join(rel, 'README.md'), '# Librimmich releases\n\nInstallers for Librimmich for Windows. Installed copies read `VERSION.txt` here to update themselves.\n');
const inRel = { cwd: rel };
run('git init -q -b main', inRel);
run('git add -A', inRel);
run(`git -c user.name=Librimmich -c user.email=librimmich@localhost commit -q -m "Librimmich v${version}: ${message.replace(/"/g, "'")}"`, inRel);
run(`git push -q -f ${releases} main`, inRel);
fs.rmSync(rel, { recursive: true, force: true });
console.log(`Published v${version} to the update feed.`);

run('git add -A');
let changed = true;
try { execSync('git diff --cached --quiet'); changed = false; } catch { /* there are staged changes */ }
if (changed) {
  run(`git commit -m "${message.replace(/"/g, "'")} (v${version})"`);
  run(`git tag -f v${version}`);
  run('git push');
  run(`git push -f origin v${version}`); // the tag names the version this commit's installers are
  console.log(`\nPushed v${version}. On the other PC: git pull, then run installers\\Librimmich-Setup.exe`);
} else {
  console.log('\nNothing changed since the last commit — nothing to push.');
}
