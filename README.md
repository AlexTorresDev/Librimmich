# Librimmich

A Windows desktop app for your [Immich](https://immich.app) photo library, styled after Photos on macOS.
Browse by year, month and day, search, relive memories, run slideshows, edit photos, make videos and clean up
your library by swiping. There is also a Fire TV version and a web app for phones.

## Download

| | |
|---|---|
| **Windows installer** (recommended) | [Librimmich-Setup.exe](https://development.enthujan.com/enthu-a2005/librimmich-release/raw/branch/main/Librimmich-Setup.exe) |
| Windows portable (no install) | [Librimmich-portable.exe](https://development.enthujan.com/enthu-a2005/librimmich-release/raw/branch/main/Librimmich-portable.exe) |
| Fire TV (sideload) | [Librimmich-FireTV.apk](https://development.enthujan.com/enthu-a2005/librimmich-release/raw/branch/main/Librimmich-FireTV.apk) |

1. Download and run `Librimmich-Setup.exe`. It installs for your user and adds a Start menu shortcut.
2. Windows may say **"Windows protected your PC"** because the app isn't code-signed: click **More info → Run anyway**.
3. On first launch enter your Immich server address and an API key (Immich → Account Settings → API Keys).
   Use a key with **all permissions**; *Settings → Check API key permissions* shows what a key can reach.
   The key is stored encrypted on that PC only.

Librimmich updates itself: it checks for a new version at start and every 6 hours and offers to install it.
You need your own Immich server; Librimmich doesn't store or send your photos anywhere else.

## Features
- **Library** with Years / Months / Days / All Photos levels and a timeline scrubber; Favorites, Videos, Recently Added
- **Search** – text + people + place + date range + camera + photo/video + favorites, with saved searches
- **Memories** – Immich "on this day" plus generated trips; **Export video** (1080p MP4 with music)
- **Albums**, **People**, **Places** – each opens with a **Shuffle Slideshow** hero
- **Places map** – Immich's own vector map, photo clusters, heat map, year filter, drag-to-select-an-area
- **Viewer** – zoom/pan, clickable faces, location map, **download original**
- **Slideshow** – transitions, captions, include/skip videos, generated ambient music or your own folder
- **Clean Up** – pick a month and swipe through it (left = delete, right = keep, arrow keys or drag), review what you marked, confirm, and it goes to Immich's trash (or is deleted permanently if you tick that). Needs an API key with the `asset.delete` permission. Press `F` for a full-screen view with a much bigger photo; scroll or double-click to zoom, drag to pan. Videos autoplay on the card (muted by default, with a sound toggle and Space to pause). The review shows how much space the deletion frees, and the Clean Up page keeps an all-time total of what you have cleared. A day timeline across the top shows what you have kept (green) and marked (red) and lets you click a day to jump to it (`[` and `]` step between days). Every card shows its file size (and length for videos), and video cards have a scrub bar (drag it, or use `,` and `.` to jump 5 seconds). Progress is remembered per month
- **Studio** – a **Photo Editor** (crop with aspect ratios, rotate/flip/straighten, brightness/contrast/saturation/warmth/fade/vignette, 10 filters, text, undo/redo, hold-to-compare) and a **Video Creator** (photos + clips on a timeline, trim, captions, title card, crossfade/dip/slide transitions, looks, generated or your own music, 16:9 / 9:16 / 1:1 / 4:5, real-time MP4 export). Work from Immich or files on your PC; save to your PC or upload as a *new* item to Immich (needs an API key with `asset.upload`). Originals are never changed. Open a photo in the viewer and press the pencil to edit it
- **Live Photos** – the hidden motion clips never show up as separate videos; open a Live Photo and use the LIVE button (or `L`) to play or hide the motion
- **Fast starts** – recent lists are shown from saved copies instantly and refreshed in the background (about 5 min); press **F5 / Ctrl+R** to force fresh data
- **Offline cache** – thumbnails and recent lists are saved on disk; an "Offline" badge shows if the server is unreachable

## Develop
```
npm install
npm start          # run from source (F12 opens DevTools)
npm run dist       # build into release/
npm run icon       # regenerate build/icon.ico + icon.png
npm run ship -- "what changed" --bump   # build, publish the installers to librimmich-release, commit and push
```

### Translations
Language packs live in `renderer/lang/`. To add a language, add its code, display name and locale to
`index.json`, then create a matching `<code>.json` file. Use the existing English UI text as each key;
untranslated text falls back to English. Dynamic messages can use `{name}` placeholders in both the
English key and translated value.
The selected language is saved locally and also applies to Electron's update dialogs and custom file-dialog labels.

## Code signing
Builds are unsigned. Signing needs a purchased certificate; set `CSC_LINK` and `CSC_KEY_PASSWORD` before building and electron-builder signs automatically.

## Fire TV version (no Clean Up)
`firetv/` is an Android app that shows the same pages in a full-screen WebView, with **Clean Up left out**, a remote-control focus ring (arrows move, OK opens, Back goes up/closes, Menu = info / settings, Play/Pause works in videos and slideshows) and the same API-key sign-in. Pictures and video go through a small proxy inside the app that adds the key, keeps thumbnails on the TV, and supports seeking in videos. Not on the TV: exporting videos, downloading originals, and choosing a music folder (the generated soundtrack plays).
```
powershell -ExecutionPolicy Bypass -File firetv\build-and-install.ps1            # builds and installs on the Fire TV (add -Ip x.x.x.x, or -NoInstall)
```
Or sideload the [prebuilt APK](https://development.enthujan.com/enthu-a2005/librimmich-release/raw/branch/main/Librimmich-FireTV.apk). First sign-in: type the server and API key in the app, or without typing on the remote:
`adb shell am start -n com.enthu.librimmich/.MainActivity --es server http://host:2283 --es key API_KEY`.
The build copies `renderer/` and patches it (`firetv/prepare-www.ps1`), so desktop changes show up in the TV app on the next build. `firetv/tools/MockImmich.java` is a fake server for trying the app without a library.

## Web app (phones and tablets)
`web/` serves the same pages to a browser, with a sign-in using each person's own Immich account. Open it on an iPhone, iPad or Android phone and add it to the home screen. See [web/README.md](web/README.md) for setup:
```
docker compose -f web/docker-compose.yml up -d --build      # or: IMMICH_URL=http://server:2283 node web/server.js
```
It reads `renderer/` directly and swaps the Electron pieces for browser ones when serving (`web/server.js`, `web/public/bridge-web.js`), so desktop changes show up in the web app after a restart.

## License

[MIT](LICENSE). Original code: [Enthujan/Librimmich](https://development.enthujan.com/enthu-a2005/Librimmich). Not affiliated with the Immich project.
