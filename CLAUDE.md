# Librimmich

Windows desktop viewer for an Immich photo library (Electron). Also has a Fire TV app in `firetv/` and a web app in `web/`, which both reuse `renderer/`.

- `main.js` / `preload.js` / `updater.js`: Electron main process, IPC bridge, self-updater.
- `renderer/`: the UI (plain ES modules, no build step). `renderer/js/views/` has one file per page.
- `web/`: the same pages as a web app with sign-in (`web/server.js`, no dependencies). It patches a few lines of `renderer/` when serving and refuses to start if a patch no longer matches, so run it after changing `renderer/index.html`, `js/api.js` or `js/app.js`.
- Run: `npm install && npm start`. The app needs an Immich server URL and API key on first launch.
- Do not run `npm run ship` or `npm run dist` here: the Windows installers are built on a Windows PC.
- The remote `origin` is the Gitea server. A git hook pushes after every commit, so commit after each finished change with a clear message.
- Never commit API keys or anything under `installers/` unless asked.

## Updating itself (Windows)
- `updater.js`: 8 s after start and every 6 h it reads `VERSION.txt` from the update feed; a newer version is offered
  (Update now / Later) or, with "Install updates automatically", downloaded quietly and installed on close.
- The feed is the public `librimmich-release` repo on Gitea, like Reel's `reel-release`. Its raw address is in
  `update-feed.local` and its git address in `releases-remote.local` (both not in git; never write the address in
  the code). `npm run ship` bakes the feed into the build (`extraMetadata.updateFeed`) and force-pushes VERSION.txt +
  both exes as one commit to the release repo. A build without the feed (`npm start`, `npm run dist`) never updates.
