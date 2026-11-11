// npm run ship -- "what changed" [--bump]
// Builds the Windows installer + portable exe, copies them into installers/ under fixed names,
// commits everything and pushes, so another PC only needs `git pull` and can run the installer.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
process.chdir(root);
const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
const args = process.argv.slice(2);
const bump = !args.includes('--no-bump'); // a new version number is what tells installed apps to update
const message = args.filter((a) => a !== '--bump' && a !== '--no-bump').join(' ').trim() || 'Update';

if (bump) run('npm version patch --no-git-tag-version');
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));

run('npx electron-builder --win');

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
