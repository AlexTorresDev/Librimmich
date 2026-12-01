# Librimmich web app

The same pages as the desktop app, served to a browser, with a sign-in. Made for phones and tablets
(iPhone, iPad, Android): open it in the browser and add it to the home screen.

## Run it

With Docker, from the repository root (edit `IMMICH_URL` in `web/docker-compose.yml` first):

    docker compose -f web/docker-compose.yml up -d --build

Without Docker (Node 18.17 or newer):

    npm ci --omit=dev
    IMMICH_URL=http://192.168.1.10:2283 node web/server.js

Then open `http://<server>:2284`.

| Setting | Default | What it is |
| --- | --- | --- |
| `IMMICH_URL` | (required) | Where the web app can reach Immich |
| `PORT` | `2284` | Port to listen on |
| `DATA_DIR` | `web/data` (`/data` in Docker) | Where sign-ins are kept so a restart doesn't sign everyone out |
| `SESSION_DAYS` | `30` | How long a sign-in lasts |

## Signing in

People sign in with their own Immich email and password, so each person sees their own library. If your
Immich only allows signing in through OAuth, use "Use an API key instead" on the sign-in page.

The password is sent to Immich once and never stored. The server keeps the Immich session token (or API key)
in `DATA_DIR/sessions.json` and gives the browser only a random cookie. Signing out removes it, and ends the
session on Immich too.

## Put it on an iPhone or iPad

1. Open the address in Safari and sign in.
2. Tap Share, then "Add to Home Screen".

Use an `https://` address (for example through Tailscale Serve or your reverse proxy). Without HTTPS the
sign-in cookie travels unprotected, and iOS won't treat the page as an installed app.

## AirPlay

On an iPhone, iPad or Mac a video can go to a TV (the AirPlay button, or Screen Mirroring and then playing the video). The TV
fetches it from this server by itself, so it has to be able to reach the same address as the phone. When the phone sees
something to AirPlay to, it plays the original, so what the TV gets is as it was shot, HDR and Dolby Vision included; otherwise
it plays Immich's lighter copy. A receiver without HDR is told where Immich's SDR copy is (the `X-Cast-SDR` header, which the
Airwave receiver understands). The links open one video each, for 12 hours or until the person signs out.

## What is different from the desktop app

- No music folder: pick a song file each time, or use the generated ambient music.
- Saving a video or photo uses the Share sheet on phones, and a normal download elsewhere.
- No saved offline copy: it needs to reach the server.
- No app updates to install: restart the server with the new code and everyone has the new version.
