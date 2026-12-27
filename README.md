# Watch Party
Two people, one video, in sync. No backend.

## Deploy on GitHub Pages
1. Create a public repository and upload `index.html` to its root.
2. Settings → Pages → Deploy from a branch → `main`, `/ (root)`.
3. Open `https://USERNAME.github.io/REPO/`.

## Limits
- The room exists only while the host's tab is open. After a host refresh, use "Reopen your room".
- Video: direct HTTPS MP4/WebM/OGG links only, not YouTube, Netflix or Drive pages.
- PeerJS's public server handles signaling. Some networks block peer-to-peer and need a TURN server.
- Guest restrictions are enforced by the app, but someone using developer tools can bypass them locally.
- Some mobile browsers ignore subtitle styling, especially in native fullscreen.
