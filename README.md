# Watch Party

Two people, one movie, synchronized playback and chat. Static files only.

## How it works
- WebRTC data channel between the two browsers. The movie is streamed by each browser from the link, never through the peer.
- WebRTC still needs **signaling**. By default this uses the public PeerJS server (0.peerjs.com), a third party that may be slow or blocked. Change it in `js/config.js` (self-host with `npx peer --port 9000` behind HTTPS), or use **code exchange**, which needs no signaling server.
- **STUN** (Cloudflare by default) finds a direct route. Some mobile and NAT setups have none; then you need your own **TURN** server (e.g. coturn), set in `js/config.js`. No ISP is guaranteed.

## Deploy on GitHub Pages
1. Create a repository and upload the contents of this folder (index.html at the root).
2. Settings → Pages → Deploy from a branch → main, / (root).
3. Open the https address it gives you.

Local testing needs a web server: `python -m http.server`, then two tabs on http://localhost:8000.

## Use
Host: Create a room → Copy invite link → paste the movie link → Load movie.
Guest: open the invite link, or type the room code. If playback doesn't start, press "Tap to start playback".
Code exchange: host sends a code, guest replies with a code. Repeat it after any disconnect.

The guest can pause and resume, not seek or change speed. These limits are enforced by the app's interface and protocol, so use it with someone you trust.

## MKV and codecs
There is no WebAssembly decoder here: playback uses the browser's own. Chromium plays many MKV files with H.264/VP8/VP9/AV1 video and AAC/Opus/MP3 audio. AC3/DTS audio is usually silent, and HEVC depends on the device. Converting without re-encoding video:

    ffmpeg -i in.mkv -map 0:v:0 -map 0:a:0 -c:v copy -c:a aac -movflags +faststart out.mp4

Links must be https, direct, and support seeking (range requests).

## Test checklist
Join, load, play together, host seeks both ways, guest seek disabled, guest pause/resume, chat, reply, unread badge with chat hidden, reload the guest and confirm position is restored.
