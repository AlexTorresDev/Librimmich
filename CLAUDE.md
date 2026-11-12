# Librimmich

Windows desktop viewer for an Immich photo library (Electron). Also has a Fire TV app in `firetv/` that reuses `renderer/`.

- `main.js` / `preload.js` / `updater.js`: Electron main process, IPC bridge, self-updater.
- `renderer/`: the UI (plain ES modules, no build step). `renderer/js/views/` has one file per page.
- Run: `npm install && npm start`. The app needs an Immich server URL and API key on first launch.
- Do not run `npm run ship` or `npm run dist` here: the Windows installers are built on a Windows PC.
- The remote `origin` is the Gitea server. A git hook pushes after every commit, so commit after each finished change with a clear message.
- Never commit API keys or anything under `installers/` unless asked.
