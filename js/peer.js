/**
 * Link: owns the PeerJS lifecycle and exactly one data connection.
 *
 * Events
 *   status  one of 'starting' | 'waiting' | 'connecting' | 'connected' | 'lost' | 'reconnecting'
 *   ready   (host) the room is registered and can be joined
 *   up      {name} handshake finished with the other person
 *   down    {reason: 'bye' | 'lost'}
 *   message validated application message
 *   fatal   {code} - the link cannot continue
 */
import { CONFIG } from './config.js';
import { PROTOCOL_VERSION, parseMessage } from './protocol.js';
import { Emitter, now, sleep } from './utils.js';

const HEARTBEAT_MS = 2000;
const DEAD_AFTER_MS = 12000;
const STALE_AFTER_MS = 6000;
const DIAL_TIMEOUT_MS = 15000;
const RETRY_MS = 2500;
const GIVE_UP_AFTER_MS = 75000; // then stop and offer a "Try again" button
const MAX_ID_RETRIES = 30;

export class Link extends Emitter {
  constructor({ role, room, clientId, name, restoring = false }) {
    super();
    this.role = role;
    this.remoteRole = role === 'host' ? 'guest' : 'host';
    this.hostPeerId = CONFIG.peerIdPrefix + room;
    this.clientId = clientId;
    this.name = name;
    this.restoring = restoring;

    this.peer = null;
    this.conn = null;
    this.dialing = null;
    this.remoteName = '';
    this.remoteClientId = '';
    this.status = '';
    this.closed = false;
    this.everConnected = false;
    this.registered = false; // host: the room ID has been ours at least once
    this.retryingSince = null;
    this.idRetries = 0;
    this.openFailures = 0;
    this.signalRetries = 0;
    this.lastSeen = 0;
    this.clockSamples = [];
    this.timers = {};

    this.ac = new AbortController();
    const signal = this.ac.signal;
    document.addEventListener('visibilitychange', () => this.#wake(), { signal });
    window.addEventListener('online', () => this.#wake(), { signal });
  }

  get connected() { return Boolean(this.conn?.open); }

  /** Converts our clock to the other side's clock, or null before the first pong. */
  remoteNow() {
    if (!this.clockSamples.length) return null;
    const best = this.clockSamples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    return now() + best.offset;
  }

  start() {
    this.#setStatus(this.role === 'host' ? 'starting' : 'connecting');
    if (this.role === 'guest') {
      this.timers.join = setTimeout(() => this.#fatal('timeout'), DIAL_TIMEOUT_MS + 10000);
    }
    this.#createPeer();
  }

  send(msg) {
    if (!this.conn?.open) return false;
    try { this.conn.send(msg); return true; } catch (err) { console.warn('[watch-party] send failed', err); return false; }
  }

  /** Like send(), but waits while the channel's buffer is full. For bulk data. */
  async sendBuffered(msg) {
    const conn = this.conn;
    while (conn?.open && conn === this.conn && (conn.dataChannel?.bufferedAmount ?? 0) > 256 * 1024) {
      await sleep(40);
    }
    return conn === this.conn && this.send(msg);
  }

  /** Manual "try again" after automatic reconnection gave up. */
  retry() {
    if (this.closed || this.connected || this.role !== 'guest') return;
    this.retryingSince = null;
    this.#clear('retry');
    this.#setStatus('reconnecting');
    this.#attempt();
  }

  /** @param {boolean} announce tell the other side we are leaving on purpose */
  close(announce = false) {
    if (this.closed) return;
    if (announce) this.send({ t: 'bye' });
    this.closed = true;
    this.ac.abort();
    Object.keys(this.timers).forEach((k) => this.#clear(k));
    this.removeAll();
    const peer = this.peer;
    const destroy = () => peer?.destroy();
    // Give the goodbye a moment to leave the buffer.
    if (announce && this.conn?.open) setTimeout(destroy, 300); else destroy();
    this.peer = this.conn = this.dialing = null;
  }

  /* ---------------- signaling ---------------- */

  #createPeer() {
    if (this.closed) return;
    if (!window.Peer) return this.#fatal('library');
    this.peer?.destroy();
    let peer;
    try {
      peer = new window.Peer(this.role === 'host' ? this.hostPeerId : undefined, { ...CONFIG.peer });
    } catch (err) {
      console.error(err);
      return this.#fatal('unsupported');
    }
    this.peer = peer;
    let opened = false;
    const current = () => !this.closed && peer === this.peer;

    peer.on('open', () => {
      if (!current()) return;
      opened = true;
      this.openFailures = this.idRetries = this.signalRetries = 0;
      if (this.role === 'host') {
        this.registered = true;
        if (!this.conn) this.#setStatus(this.everConnected && this.status === 'lost' ? 'lost' : 'waiting');
        this.emit('ready');
      } else if (!this.conn) {
        this.#dial();
      }
    });

    peer.on('connection', (conn) => {
      if (current() && this.role === 'host') this.#accept(conn);
      else conn.close();
    });

    // Lost the signaling server. The existing P2P connection keeps working.
    peer.on('disconnected', () => {
      if (!current() || peer.destroyed || !opened) return;
      const delay = Math.min(1000 * 2 ** this.signalRetries++, 10000);
      this.#clear('signal');
      this.timers.signal = setTimeout(() => {
        if (current() && peer.disconnected && !peer.destroyed) peer.reconnect();
      }, delay);
    });

    peer.on('error', (err) => {
      if (!current()) return;
      console.warn('[watch-party] peer error:', err.type, err.message);
      switch (err.type) {
        case 'unavailable-id':
          // After a refresh the server may still hold our old ID for a while.
          // While re-registering an open room, keep the P2P link alive: the
          // 'disconnected' handler will try again.
          if (this.registered) break;
          if (this.restoring && this.idRetries++ < MAX_ID_RETRIES) {
            this.#later('create', 2500, () => this.#createPeer());
          } else {
            this.#fatal('id-taken');
          }
          break;
        case 'peer-unavailable':
          this.#abandonDial();
          if (this.everConnected) this.#scheduleRetry(); else this.#fatal('not-found');
          break;
        case 'browser-incompatible':
          this.#fatal('unsupported');
          break;
        case 'invalid-id':
        case 'invalid-key':
        case 'ssl-unavailable':
          this.#fatal('signaling');
          break;
        case 'webrtc':
          if (this.role === 'guest' && !this.conn) this.#dialFailed();
          break;
        default: // network, server-error, socket-error, socket-closed
          if (this.role === 'guest' && this.everConnected && !this.conn) {
            this.#scheduleRetry();
          } else if (!opened) {
            if (++this.openFailures >= 4) this.#fatal('signaling');
            else this.#later('create', 2000, () => this.#createPeer());
          }
      }
    });
  }

  /* ---------------- guest side ---------------- */

  #dial() {
    if (this.closed || !this.peer?.open) return;
    this.#abandonDial();
    const conn = this.peer.connect(this.hostPeerId, {
      reliable: true,
      serialization: 'json',
      metadata: { v: PROTOCOL_VERSION, clientId: this.clientId, name: this.name },
    });
    if (!conn) return this.#dialFailed();
    this.dialing = conn;
    this.#bind(conn);
    this.#later('dial', DIAL_TIMEOUT_MS, () => this.#dialFailed());
  }

  #abandonDial() {
    this.#clear('dial');
    const conn = this.dialing;
    this.dialing = null;
    conn?.close();
  }

  #dialFailed() {
    this.#abandonDial();
    if (this.everConnected) this.#scheduleRetry(); else this.#fatal('p2p');
  }

  #scheduleRetry() {
    if (this.closed || this.timers.retry) return;
    this.retryingSince ??= now();
    if (now() - this.retryingSince > GIVE_UP_AFTER_MS) return this.#setStatus('lost');
    this.#setStatus('reconnecting');
    this.#later('retry', RETRY_MS, () => this.#attempt());
  }

  #attempt() {
    if (this.closed || this.conn) return;
    if (!this.peer || this.peer.destroyed) this.#createPeer();
    else if (this.peer.disconnected) this.peer.reconnect(); // 'open' will dial
    else this.#dial();
    // Keep the loop alive even if nothing calls back.
    this.#later('watchdog', DIAL_TIMEOUT_MS + 1000, () => { if (!this.conn) this.#scheduleRetry(); });
  }

  /* ---------------- host side ---------------- */

  #accept(conn) {
    const meta = conn.metadata || {};
    if (!this.conn) this.#setStatus('connecting');
    const giveUp = setTimeout(() => {
      if (conn !== this.conn) { conn.close(); if (!this.conn) this.#setStatus('waiting'); }
    }, DIAL_TIMEOUT_MS);

    conn.on('open', () => {
      clearTimeout(giveUp);
      if (this.closed) return conn.close();
      if (meta.v !== PROTOCOL_VERSION) return this.#reject(conn, 'version');
      if (this.conn) {
        const samePerson = meta.clientId === this.remoteClientId;
        const stale = now() - this.lastSeen > STALE_AFTER_MS;
        if (!samePerson && !stale) return this.#reject(conn, 'full'); // exactly two people
        const old = this.conn;
        this.conn = null;
        this.#reject(old, 'replaced');
      }
      this.#bind(conn);
      this.remoteClientId = String(meta.clientId ?? '');
      try { conn.send({ t: 'welcome', name: this.name }); } catch (err) { console.warn(err); }
      this.#adopt(conn, String(meta.name ?? '').slice(0, 24));
    });
    conn.on('error', () => clearTimeout(giveUp));
  }

  #reject(conn, reason) {
    try { conn.send({ t: 'reject', reason }); } catch { /* already closed */ }
    setTimeout(() => conn.close(), 600);
  }

  /* ---------------- shared connection handling ---------------- */

  #bind(conn) {
    conn.on('data', (data) => this.#onData(conn, data));
    conn.on('close', () => this.#onConnGone(conn));
    conn.on('error', (err) => { console.warn('[watch-party] connection error', err); });
    conn.on('iceStateChanged', (state) => {
      if (state === 'failed' || state === 'closed') this.#onConnGone(conn);
    });
  }

  #adopt(conn, name) {
    this.conn = conn;
    this.dialing = null;
    ['dial', 'join', 'retry', 'watchdog'].forEach((k) => this.#clear(k));
    this.everConnected = true;
    this.retryingSince = null;
    this.remoteName = name;
    this.clockSamples = [];
    this.lastSeen = now();
    this.#startHeartbeat();
    this.#setStatus('connected');
    this.emit('up', { name });
  }

  #onData(conn, raw) {
    if (this.closed) return;
    const msg = parseMessage(raw, this.remoteRole);
    if (!msg) return;

    if (conn === this.dialing) {
      if (msg.t === 'welcome') this.#adopt(conn, msg.name);
      else if (msg.t === 'reject') this.#fatal(msg.reason);
      return;
    }
    if (conn !== this.conn) return;
    this.lastSeen = now();

    switch (msg.t) {
      case 'ping':
        this.send({ t: 'pong', t0: msg.t0, t1: now() });
        break;
      case 'pong': {
        const t2 = now();
        this.clockSamples.push({ rtt: t2 - msg.t0, offset: msg.t1 - (msg.t0 + t2) / 2 });
        if (this.clockSamples.length > 8) this.clockSamples.shift();
        break;
      }
      case 'bye':
        if (this.role === 'guest') this.#fatal('host-left');
        else this.#drop('bye');
        break;
      case 'reject':
        this.#fatal(msg.reason);
        break;
      default:
        this.emit('message', msg);
    }
  }

  #onConnGone(conn) {
    if (this.closed) return;
    if (conn === this.conn) this.#drop('lost');
    else if (conn === this.dialing) this.#dialFailed();
  }

  #drop(reason) {
    const conn = this.conn;
    if (!conn) return;
    this.conn = null;
    this.#clear('heartbeat');
    conn.close();
    this.#setStatus(reason === 'bye' ? 'waiting' : 'lost');
    this.emit('down', { reason });
    if (this.role === 'guest') this.#scheduleRetry();
  }

  #startHeartbeat() {
    this.#clear('heartbeat');
    let lastTick = now();
    const beat = () => {
      const t = now();
      // If our own timers were frozen (sleeping phone), don't blame the peer.
      if (t - lastTick > 6000) this.lastSeen = t;
      lastTick = t;
      if (t - this.lastSeen > DEAD_AFTER_MS) return this.#drop('lost');
      this.send({ t: 'ping', t0: t });
    };
    this.timers.heartbeat = setInterval(beat, HEARTBEAT_MS);
    beat();
  }

  #wake() {
    if (this.closed || document.visibilityState !== 'visible') return;
    this.lastSeen = now();
    if (this.peer && !this.peer.destroyed && this.peer.disconnected) this.peer.reconnect();
    if (this.role === 'guest' && this.everConnected && !this.conn && this.status === 'lost') this.retry();
  }

  #setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.emit('status', status);
  }

  #fatal(code) {
    if (this.closed) return;
    this.emit('fatal', { code });
    this.close(false);
  }

  #later(key, ms, fn) {
    this.#clear(key);
    this.timers[key] = setTimeout(() => { delete this.timers[key]; fn(); }, ms);
  }

  #clear(key) {
    clearTimeout(this.timers[key]); // also clears intervals
    delete this.timers[key];
  }
}
