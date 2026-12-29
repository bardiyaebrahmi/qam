import { SIGNAL, ICE } from './config.js';
// Both transports call on.open(link), on.data(msg), on.close() and on.status(text).
export function auto(host, code, on) {
  let peer, conn, seen = 0, dead = false, guestId, ready = () => false;
  const me = Math.random().toString(36).slice(2);
  const attach = c => {
    conn = c;
    seen = Date.now(); // a new connection gets its own full timeout
    let opened = false;
    ready = () => opened;
    const link = { send: m => c.open && c.send(m), close };
    c.on('open', () => { if (c !== conn) return; opened = true; seen = Date.now(); on.open(link); });
    c.on('data', m => { if (c !== conn) return; seen = Date.now(); on.data(m); });
    c.on('close', () => drop(c));
    c.on('error', () => drop(c));
  };
  const drop = c => { if (c !== conn) return; conn = null; c.close(); if (!dead) { on.close(); on.status('Reconnecting…'); } };
  const dial = () => { seen = Date.now(); on.status('Connecting…'); attach(peer.connect('wp-' + code, { reliable: true, serialization: 'json', metadata: { id: me } })); };
  function start() {
    const opts = { ...SIGNAL, config: ICE };
    peer = host ? new Peer('wp-' + code, opts) : new Peer(opts);
    peer.on('open', () => { if (host) on.status(conn ? 'Connected' : 'Waiting for guest…'); else if (!conn) dial(); });
    peer.on('connection', c => {
      // One guest only; the same guest may replace a stale connection.
      if (!host || (conn && c.metadata?.id !== guestId)) return c.on('open', () => { c.send({ t: 'full' }); setTimeout(() => c.close(), 500); });
      guestId = c.metadata?.id; conn?.close(); attach(c);
    });
    peer.on('error', e => on.status(e.type === 'peer-unavailable' ? 'Host not found, retrying…' : 'Signaling problem (' + e.type + '). Retrying…'));
  }
  const timer = setInterval(() => {
    if (conn && Date.now() - seen > (ready() ? 12000 : 30000)) drop(conn);
    if (peer.destroyed) start();
    else if (peer.disconnected) peer.reconnect();
    else if (!host && !conn && peer.open) dial();
  }, 4000);
  function close() { dead = true; clearInterval(timer); peer.destroy(); }
  start();
  return { close };
}

// Manual WebRTC: the two users carry the offer and answer themselves.
export function manual(host, on) {
  const pc = new RTCPeerConnection(ICE);
  const wire = ch => {
    const link = { send: m => ch.readyState === 'open' && ch.send(JSON.stringify(m)), close: () => pc.close() };
    ch.onopen = () => on.open(link);
    ch.onmessage = e => on.data(JSON.parse(e.data));
    ch.onclose = () => { on.close(); on.status('Disconnected'); };
  };
  if (host) wire(pc.createDataChannel('wp')); else pc.ondatachannel = e => wire(e.channel);
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') { on.close(); on.status('Disconnected: no direct route. A TURN server is needed.'); } };
  async function local(desc) {
    await pc.setLocalDescription(desc);
    await new Promise(r => { if (pc.iceGatheringState === 'complete') return r(); pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r(); setTimeout(r, 5000); });
    return btoa(JSON.stringify(pc.localDescription));
  }
  return {
    close: () => pc.close(),
    offer: async () => local(await pc.createOffer()),
    async accept(code) {
      await pc.setRemoteDescription(JSON.parse(atob(code.trim())));
      return host ? '' : local(await pc.createAnswer());
    }
  };
}
