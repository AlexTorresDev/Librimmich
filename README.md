# Librimmich

A Windows desktop viewer for your [Immich](https://immich.app) library, styled after Photos on macOS.

```
npm install
npm start          # run it
npm run dist       # build a Windows installer (electron-builder)
```

On first launch enter your server URL and an API key (Immich → Account Settings → API Keys). The key is encrypted with Windows DPAPI via Electron `safeStorage`.

## What's inside
- **Library / Favorites** – month-grouped, justified, infinite-scrolling grid
- **Memories** – Immich "on this day" memories plus trips synthesised from where/when you shot; mosaic tiles with a where-and-what summary
- **Albums**, **People**, **Places** (clustered photo-thumbnail map) – each detail page opens with a **Shuffle Slideshow** hero
- **Slideshow** – shuffled, Ken Burns, crossfades, videos play through; Space / ← → / M / Esc; double-click for fullscreen
- **Music** – a generated ambient soundtrack by default, or point Settings at a music folder to shuffle your own tracks
- **Smart search** via the search box (needs Immich's machine-learning search enabled)

Images/video are streamed through an `immich://` protocol in the main process so the API key never reaches page code.
