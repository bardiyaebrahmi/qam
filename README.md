# WATCH PARTY

**Two screens. One movie. Together.**

A two-person watch party that runs entirely in the browser. No backend, no
database, no accounts, no build step. Upload the folder to GitHub Pages and use it.

## Features

- Private room for exactly two people: a **Host** and a **Guest**
- Synchronized play, pause, seek and speed, with automatic drift correction
- Host controls the timeline; the Guest can only play and pause
- Soft subtitles (SRT and WebVTT), sent from Host to Guest over the P2P link
- Chat with replies, unread badge, sound and browser notifications
- Automatic reconnection, and the Host survives an accidental page refresh
- Responsive layout for desktop and phones

## Deploy to GitHub Pages

### With the website (no tools needed)

1. Sign in to GitHub and create a **new public repository**, for example `watch-party`.
2. Click **uploading an existing file**.
3. Unzip the project and drag **the contents** of the `watch-party` folder
   (`index.html`, `css/`, `js/`, `assets/`, `sw.js`, …) into the page.
   `index.html` must end up at the top level of the repository.
4. Click **Commit changes**.
5. Open **Settings → Pages**.
6. Under **Build and deployment**, set **Source** to *Deploy from a branch*,
   branch `main`, folder `/ (root)`, then **Save**.
7. After a minute or two the site is at `https://USERNAME.github.io/watch-party/`.

`.nojekyll` is a hidden file that your file manager may not show. The site works
without it.

### With git

```bash
cd watch-party
git init
git add .
git commit -m "Watch Party"
git branch -M main
git remote add origin https://github.com/USERNAME/watch-party.git
git push -u origin main
```

Then follow steps 5–7.

## Run it locally

The code uses ES modules, so opening `index.html` as a file will not work.

```bash
python -m http.server 8000
# open http://localhost:8000
```

Use two different browsers (or a normal and a private window) to play both roles.
You still need internet access for the signaling server.

## How to use it

1. Enter a name, press **Create Room**, and send the invitation link to one person.
2. They open it and press **Join Room**.
3. Paste a **direct** video link and press **Load**.
4. Optional: press **CC** to add subtitles.

| Action | Host | Guest |
|---|---|---|
| Play / pause (affects both) | ✅ | ✅ |
| Seek, drag timeline, change speed | ✅ | ❌ |
| Change video | ✅ | ❌ |
| Choose the subtitle file and its timing | ✅ | ❌ |
| Show/hide and style subtitles (own screen only) | ✅ | ✅ |
| Volume, fullscreen, chat | ✅ | ✅ |

Keyboard: `Space`/`K` play-pause, `F` fullscreen, `M` mute, `C` subtitles,
`←`/`→` seek 5 s (Host).

## Limitations

**Video links**

- Only direct files that an HTML5 `<video>` can play: MP4 (H.264/AAC), WebM, OGG.
- YouTube, Netflix, Google Drive share pages and other streaming sites do not
  work. MKV, AVI and HLS (`.m3u8`) are not supported.
- The page is HTTPS, so the video link must be HTTPS too.
- The video host must allow other sites to play its files. Some block this.
- Each person downloads the video themselves; it is not streamed between you.
  The link must therefore be reachable by **both** of you, and both need enough bandwidth.
- Only use videos you have the right to watch and share.

**Subtitles from a URL** need the server to allow cross-origin requests (CORS).
If it does not, download the file and upload it instead. Maximum size 2 MB.

**Room persistence** — there is no server holding the room. It exists only while
the Host's tab is open.

- *Host presses Leave:* the room closes and the Guest is told.
- *Host refreshes:* the room, video, position and active subtitle are restored,
  and the Guest reconnects by itself.
- *Host closes the tab or loses internet:* the Guest sees "Reconnecting" for
  about 75 seconds, then "Still no connection" with a **Try again** button.
- *Room IDs* are random and not reserved. Anyone who has the ID can join while
  the second seat is free, so share it privately.

**Connections**

- The free public [PeerJS](https://peerjs.com/) server is used only to introduce
  the two browsers. If it is down, new connections cannot start.
- Video position, chat and subtitles then travel over an encrypted WebRTC data
  channel. On restrictive networks it may be relayed through a TURN server.
- Some mobile carriers, office firewalls and VPNs block direct connections.
  PeerJS includes public TURN relays, but they are not guaranteed. You can add
  your own in `js/config.js`.
- Peer-to-peer connections can reveal each participant's IP address to the other.

**Browsers**

- Browsers may refuse to autoplay with sound. The app then plays muted with a
  **Tap to unmute** button, or asks for one tap.
- iPhone: fullscreen enlarges the page's own player (so the Guest does not get
  native seek controls), and volume is set with the hardware buttons.
- Browser notifications on iPhone/iPad are only available to installed web apps,
  so there you get the in-page badge, toast and sound.
- Phones suspend background tabs. The app reconnects when you come back.

**Permissions** are enforced by the Host's browser: it accepts only play and pause
requests from the Guest. A Guest who edits their own copy of the page can change
what *they* see, but cannot control the Host's player.

## Troubleshooting

| Problem | Try |
|---|---|
| "Could not reach the connection server" | Check internet; switch a VPN on or off |
| "A direct connection could not be established" | Use another network (e.g. Wi-Fi instead of mobile data), or add a TURN server |
| Video does not load | Open the link directly in a browser tab. It should play the file itself |
| Persian/Arabic subtitles look garbled | Set **File encoding** to *Arabic / Persian (1256)* and upload again |
| Subtitles are early or late | Use **Earlier / Later** in the subtitle panel |
| An old version appears after updating | Hard refresh; GitHub Pages caches files for about 10 minutes |

## How it works

```
index.html          landing page and room template
css/style.css       theme and responsive layout
js/app.js           screens, routing, wiring
js/peer.js          PeerJS lifecycle: join, heartbeat, reconnect, two-person limit
js/protocol.js      message types and validation (permission enforcement)
js/sync.js          HostSync (authority) and GuestSync (follower)
js/player.js        video element and custom controls
js/subtitles.js     subtitle track, sharing and appearance
js/subtitle-parser.js  SRT/VTT parsing, encoding detection, chunking
js/chat.js          messages, replies, delivery
js/notifications.js toasts, badge, sound, browser notifications
js/config.js        signaling / TURN settings
js/vendor/          PeerJS 1.5.5 (MIT), bundled so no CDN is needed
sw.js               lets Android show notifications (no caching)
```

**Synchronization.** The Host is the only source of truth. It sends a `state`
message (video, paused, position, speed, timestamp) on every change and every
1.5 s. The two clocks are aligned with ping/pong messages, so the Guest can work
out where the Host is *now*. Drift of more than 1 s is fixed with a jump; smaller
drift by playing about 6% faster or slower until it closes. The Guest never sends
state back, so the two players cannot chase each other in a loop.

**Protocol** (JSON over one reliable, ordered data channel):

| Message | Direction | Purpose |
|---|---|---|
| `welcome`, `reject` | Host → Guest | Accept, or refuse (room full, opened elsewhere) |
| `state` | Host → Guest | Playback truth |
| `request` | Guest → Host | `play` or `pause` only |
| `status` | Guest → Host | Ready, buffering, blocked, failed |
| `sub-start`, `sub-chunk`, `sub-off`, `sub-offset` | Host → Guest | Subtitles, in pieces under 16 KB |
| `chat`, `chat-ack` | Both | Messages with IDs, reply references, delivery receipts |
| `ping`, `pong`, `bye` | Both | Liveness, clock offset, leaving |
