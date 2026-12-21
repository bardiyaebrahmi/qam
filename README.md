# Duet: a two-person watch party
Static site, no build step. PeerJS (WebRTC) carries sync, chat and voice.

## Deploy to GitHub Pages
1. Create a public repository and upload everything in this folder, with `index.html` at the root.
2. Settings → Pages → Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
3. Open `https://<username>.github.io/<repo>/`.

Local run: `python3 -m http.server`, then open http://localhost:8000.

## Rules
- The guest can pause locally (which asks the host) and resume only while the host is still playing.
- The room is bound to the first guest's browser. If the host reloads, the room stays but the video link must be loaded again.

## Limits
- Signaling uses the free public PeerJS server. It can be down or blocked on some networks.
- Strict NATs or firewalls may need your own TURN server. Never commit private TURN credentials.
- Video must be a direct https file link (not YouTube or Netflix), in a codec both browsers support.

## Test checklist (two devices)
Create and join; play, pause, seek, speed, change video; guest has no seek; guest pause, both answers;
chat; call, mute, end; reload guest; drop Wi-Fi; third browser is refused; phone layout.
