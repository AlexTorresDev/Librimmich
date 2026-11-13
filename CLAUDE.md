# Librimmich

Windows desktop viewer for an Immich photo library (Electron). Also has a Fire TV app in `firetv/` and a web app in `web/`, which both reuse `renderer/`.

- `main.js` / `preload.js` / `updater.js`: Electron main process, IPC bridge, self-updater.
- `renderer/`: the UI (plain ES modules, no build step). `renderer/js/views/` has one file per page.
- `web/`: the same pages as a web app with sign-in (`web/server.js`, no dependencies). It patches a few lines of `renderer/` when serving and refuses to start if a patch no longer matches, so run it after changing `renderer/index.html`, `js/api.js` or `js/app.js`.
- Run: `npm install && npm start`. The app needs an Immich server URL and API key on first launch.
- Do not run `npm run ship` or `npm run dist` here: the Windows installers are built on a Windows PC.
- The remote `origin` is the Gitea server. A git hook pushes after every commit, so commit after each finished change with a clear message.
- Never commit API keys. `installers/` is git-ignored: installers go only to the release repo.

## Updating itself (Windows)
- `updater.js`: 8 s after start and every 6 h it reads `VERSION.txt` from the public `librimmich-release` repo at
  https://development.enthujan.com (only that host, only HTTPS, redirects included). Kept deliberately gentle so
  antivirus doesn't read it as a dropper: it asks before downloading, saves to Downloads, refuses a file whose
  SHA-256 isn't the one in `SHA256SUMS.txt`, asks again, then opens the installer normally (never `/S`) and quits.
  No silent or install-on-close mode.
- `npm run ship` builds, then force-pushes VERSION.txt, SHA256SUMS.txt, both exes and `installers/Librimmich-FireTV.apk` as one commit
  to that repo (git address overridable in `releases-remote.local`, not in git). Only installers go there.
- The Fire TV app (`firetv/`) has no updater: new APKs are installed by hand.
- Until 0.3.29 the updater read github.com/enthu2005/Librimmich, which never existed, so those installs can't update
  themselves: the first version with the Gitea feed has to be installed by hand.
