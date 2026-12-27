/**
 * Playback synchronization.
 *
 * The HOST is the single source of truth. It publishes `state` snapshots on
 * every change and on a heartbeat. The GUEST only mirrors them, and may send
 * `request: play|pause`. Nothing the guest's <video> does is ever sent back as
 * state, so there is no feedback path and therefore no synchronization loop.
 */
import { Emitter, clamp, now, randomId } from './utils.js';

const HEARTBEAT_MS = 1500;
const CORRECT_MS = 500;
const REQUEST_TIMEOUT_MS = 3000;
const HARD_SEEK_S = 1.0;      // larger drift while playing: jump
const SOFT_START_S = 0.15;    // smaller drift: nudge the speed
const SOFT_STOP_S = 0.05;
const SEEK_COOLDOWN_MS = 2500;

export class HostSync extends Emitter {
  constructor(player, link) {
    super();
    this.player = player;
    this.link = link;
    this.url = '';
    this.loadId = '';
    this.ack = '';
    this.ac = new AbortController();
    const video = player.video;
    const signal = this.ac.signal;

    const events = {
      play: 'play', pause: 'pause', seeking: 'seek', seeked: 'seek', ratechange: 'rate',
      loadedmetadata: 'load', waiting: 'buffer', playing: 'play', ended: 'pause',
    };
    for (const [event, reason] of Object.entries(events)) {
      video.addEventListener(event, () => this.broadcast(reason), { signal });
    }
    this.timer = setInterval(() => this.broadcast('beat'), HEARTBEAT_MS);
  }

  load(url, { startAt = 0, rate = 1 } = {}) {
    this.url = url;
    this.loadId = randomId(8);
    const video = this.player.video;
    this.player.load(url);
    video.defaultPlaybackRate = video.playbackRate = rate;
    if (startAt > 0) {
      video.addEventListener('loadedmetadata', () => { video.currentTime = startAt; },
        { once: true, signal: this.ac.signal });
    }
    this.broadcast('load');
  }

  async toggle() {
    const video = this.player.video;
    if (!this.player.hasVideo) return;
    if (video.paused || video.ended) await this.#play(); else video.pause();
  }

  seek(time) {
    if (this.player.hasVideo && Number.isFinite(time)) this.player.video.currentTime = time;
  }

  setRate(rate) {
    const video = this.player.video;
    video.defaultPlaybackRate = video.playbackRate = clamp(rate, 0.25, 4);
  }

  /** A guest asked to play or pause. Nothing else is possible by design. */
  async onRequest({ action, rid }) {
    this.ack = rid;
    const video = this.player.video;
    if (this.player.hasVideo) {
      if (action === 'pause') video.pause();
      // Playing a finished video would rewind it, which is a seek: host only.
      else if (!video.ended) await this.#play('Your guest pressed play.');
      this.emit('guest-action', action);
    }
    this.broadcast('request');
  }

  async #play(context) {
    const result = await this.player.play();
    if (result === 'blocked') {
      this.player.showGate(`${context ?? 'Your browser blocked playback.'} Tap to start.`, 'Start playback');
    }
    this.broadcast('play');
  }

  broadcast(reason) {
    if (!this.link.connected) return;
    const video = this.player.video;
    this.link.send({
      t: 'state',
      loadId: this.loadId,
      url: this.url,
      paused: !this.url || video.paused || video.ended,
      buffering: this.player.buffering,
      time: video.currentTime || 0,
      rate: video.playbackRate,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      at: now(),
      reason,
      ack: this.ack,
    });
  }

  destroy() {
    this.ac.abort();
    clearInterval(this.timer);
    this.removeAll();
  }
}

export class GuestSync extends Emitter {
  constructor(player, link) {
    super();
    this.player = player;
    this.link = link;
    this.state = null;
    this.receivedAt = 0;
    this.pending = null;
    this.loadId = '';
    this.lastSeekAt = 0;
    this.seekStartedAt = 0;
    this.seekCost = 0;
    this.nudge = 0;
    this.playing = false;
    this.ac = new AbortController();
    const video = player.video;
    const signal = this.ac.signal;
    const on = (type, fn) => video.addEventListener(type, fn, { signal });

    on('loadedmetadata', () => this.apply('load'));
    on('canplay', () => this.apply('beat'));
    on('seeked', () => {
      if (this.seekStartedAt) this.seekCost = clamp((now() - this.seekStartedAt) / 1000, 0, 1.5);
      this.seekStartedAt = 0;
    });
    // Undo any change made outside our UI (dev tools, browser extensions...).
    on('ratechange', () => this.#setRate());
    on('seeking', () => {
      if (!this.seekStartedAt && this.state && Math.abs(video.currentTime - this.expected()) > HARD_SEEK_S) {
        queueMicrotask(() => this.apply('seek'));
      }
    });
    this.timer = setInterval(() => this.apply('beat'), CORRECT_MS);
  }

  onState(state) {
    this.state = state;
    this.receivedAt = now();
    if (this.pending && state.ack === this.pending.rid) this.pending = null;
    if (state.loadId !== this.loadId) {
      this.loadId = state.loadId;
      this.seekCost = 0;
      this.seekStartedAt = 0;
      if (state.url) this.player.load(state.url); else this.player.unload();
      this.emit('video');
      return;
    }
    this.apply(state.reason);
  }

  /** Where the host's playhead is right now. */
  expected() {
    const s = this.state;
    if (!s) return 0;
    if (s.paused || s.buffering) return s.time;
    const hostNow = this.link.remoteNow();
    const elapsed = hostNow === null ? now() - this.receivedAt : hostNow - s.at;
    const t = s.time + (Math.max(0, elapsed) / 1000) * s.rate;
    return s.duration ? Math.min(t, s.duration) : t;
  }

  /** Guest pressed play/pause. Act at once (keeps the user gesture), then tell the host. */
  toggle() {
    const video = this.player.video;
    if (!this.state?.url || !this.player.hasVideo) return;
    if (!this.link.connected) return this.emit('offline');
    // Decide from the shared intent: our video may be paused only because the host is buffering.
    const intentPaused = this.pending ? this.pending.paused : this.state.paused;
    const action = intentPaused || (video.paused && !this.state.buffering) ? 'play' : 'pause';
    if (action === 'play') {
      if (this.state.duration && this.expected() >= this.state.duration - 0.25) return this.emit('ended');
      this.#startPlayback();
    } else {
      video.pause();
    }
    const rid = randomId(8);
    this.pending = { rid, paused: action === 'pause', until: now() + REQUEST_TIMEOUT_MS };
    this.link.send({ t: 'request', action, rid });
  }

  /** The user tapped the "start watching" button after an autoplay block. */
  unlock() {
    this.player.blocked = false;
    this.player.video.muted = false;
    // Once playing, line up immediately instead of catching up slowly.
    if (this.state && !this.state.paused) this.#startPlayback().then(() => this.apply('play'));
    else this.player.play().then(() => { if (this.state?.paused) this.player.pause(); });
  }

  /** Connection dropped: freeze until the host talks to us again. */
  suspend() {
    this.state = null;
    this.pending = null;
    this.player.pause();
  }

  apply(reason) {
    const s = this.state;
    const video = this.player.video;
    if (!s?.url || video.readyState < 1 || this.player.error) return;
    if (this.pending && now() > this.pending.until) this.pending = null;

    const paused = this.pending ? this.pending.paused : s.paused;
    const target = this.expected();
    const drift = video.currentTime - target;
    const explicit = ['seek', 'load', 'request', 'pause', 'play'].includes(reason);
    this.playing = !paused && !s.buffering;

    if (!this.playing) {
      this.nudge = 0;
      this.#setRate();
      if (!video.paused) video.pause();
      // While our own "play" is pending, the old paused position is stale.
      if (!this.pending && Math.abs(drift) > (s.paused ? 0.08 : 0.4)) this.#seek(target);
      return;
    }

    // Our own "play" has not been confirmed yet, so there is nothing to compare with.
    if (this.pending) {
      if (video.paused && !this.player.blocked) this.#startPlayback();
      return;
    }

    const jumpAt = explicit ? 0.3 : HARD_SEEK_S;
    const settled = !video.seeking && video.readyState >= 3;
    const cooled = now() - this.lastSeekAt > SEEK_COOLDOWN_MS;
    if (Math.abs(drift) > jumpAt && (reason === 'seek' || (settled && (explicit || cooled)))) {
      // Aim slightly ahead by however long our last seek took to complete.
      this.nudge = 0;
      this.#seek(target + (video.paused ? 0 : this.seekCost));
    } else if (Math.abs(drift) > SOFT_START_S) {
      this.nudge = drift > 0 ? -1 : 1;
    } else if (Math.abs(drift) < SOFT_STOP_S) {
      this.nudge = 0;
    }
    this.#setRate();

    const atEnd = s.duration && target >= s.duration - 0.25;
    if (video.paused && !atEnd && !this.player.blocked) this.#startPlayback();
  }

  async #startPlayback() {
    if (this.starting) return;
    this.starting = true;
    const result = await this.player.play({ allowMuted: true });
    this.starting = false;
    if (result === 'blocked') {
      this.player.showGate('Your browser needs a tap before it can play video.', 'Start watching');
    }
    // A pause may have arrived while play() was still resolving.
    const paused = this.pending ? this.pending.paused : this.state?.paused;
    if (paused && !this.player.video.paused) this.player.pause();
  }

  #seek(time) {
    const video = this.player.video;
    if (Math.abs(video.currentTime - time) < 0.01) return;
    this.lastSeekAt = this.seekStartedAt = now();
    video.currentTime = time;
  }

  #setRate() {
    if (!this.state) return;
    const want = this.state.rate * (1 + this.nudge * 0.06);
    const video = this.player.video;
    if (Math.abs(video.playbackRate - want) > 0.001) video.playbackRate = want;
    if (Math.abs(video.defaultPlaybackRate - this.state.rate) > 0.001) video.defaultPlaybackRate = this.state.rate;
  }

  destroy() {
    this.ac.abort();
    clearInterval(this.timer);
    this.removeAll();
  }
}
