/**
 * Player: the <video> element plus our custom controls. Knows nothing about
 * networking. User intent is reported as events and the app decides what to do:
 *
 *   toggle      the user asked to play/pause
 *   seek        time in seconds (only emitted when canSeek is true)
 *   rate        playback speed (only emitted for the host)
 *   unlock      the user tapped to get past an autoplay block
 *   change      something about readiness/buffering/error changed
 */
import { Emitter, clamp, formatTime, local } from './utils.js';

const LOAD_TIMEOUT_MS = 25000;

export class Player extends Emitter {
  constructor(root, { canSeek }) {
    super();
    this.root = root;
    this.canSeek = canSeek;
    this.video = root.querySelector('video');
    this.url = '';
    this.error = '';
    this.blocked = false;
    this.dragging = false;
    this.ac = new AbortController();
    this.el = (name) => root.querySelector(`[data-el="${name}"]`);

    this.#bindVideo();
    this.#bindControls();
    this.#setupMediaSession();
    this.#render();
  }

  get hasVideo() { return Boolean(this.url); }
  get ready() { return this.hasVideo && !this.error && this.video.readyState >= 2; }
  get buffering() {
    const v = this.video;
    return this.hasVideo && !this.error && !v.ended && !v.paused && (v.seeking || v.readyState < 3);
  }

  load(url) {
    this.url = url;
    this.error = '';
    this.blocked = false;
    this.hideGate();
    this.video.src = url;
    this.video.load();
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => {
      if (this.url === url && this.video.readyState === 0 && !this.error) {
        this.#fail('The video is taking too long to load. Check the link and your connection.');
      }
    }, LOAD_TIMEOUT_MS);
    this.#render();
  }

  unload() {
    clearTimeout(this.loadTimer);
    this.url = '';
    this.error = '';
    this.video.removeAttribute('src');
    this.video.load();
    this.hideGate();
    this.#render();
  }

  /**
   * @returns {Promise<'ok'|'muted'|'blocked'|'aborted'|'failed'>}
   * With allowMuted, falls back to muted playback when sound autoplay is blocked.
   */
  async play({ allowMuted = false } = {}) {
    if (!this.hasVideo || this.error) return 'failed';
    try {
      await this.video.play();
      this.blocked = false;
      return 'ok';
    } catch (err) {
      if (err.name === 'AbortError') return 'aborted'; // a pause or load interrupted it
      if (err.name !== 'NotAllowedError') return 'failed';
      if (allowMuted) {
        const wasMuted = this.video.muted;
        this.video.muted = true;
        try {
          await this.video.play();
          this.el('unmute').hidden = false;
          return 'muted';
        } catch { this.video.muted = wasMuted; }
      }
      this.blocked = true;
      this.emit('change');
      return 'blocked';
    }
  }

  pause() { this.video.pause(); }

  /** Full-screen message with a button - used for autoplay restrictions. */
  showGate(message, label) {
    this.el('gate-text').textContent = message;
    this.el('gate-button').textContent = label;
    this.el('gate').hidden = false;
  }

  hideGate() {
    this.el('gate').hidden = true;
    this.el('unmute').hidden = true;
  }

  toggleFullscreen() {
    const root = this.root;
    const active = document.fullscreenElement || document.webkitFullscreenElement;
    if (active) return void (document.exitFullscreen ?? document.webkitExitFullscreen).call(document);
    if (root.classList.contains('pseudo-fs')) return this.#setPseudoFullscreen(false);

    const request = root.requestFullscreen ?? root.webkitRequestFullscreen;
    // iPhone Safari has no element fullscreen. The native video fullscreen would
    // expose a seek bar, so we enlarge our own player instead.
    if (!request) return this.#setPseudoFullscreen(true);
    Promise.resolve(request.call(root))
      .then(() => screen.orientation?.lock?.('landscape').catch(() => {}))
      .catch(() => this.#setPseudoFullscreen(true));
  }

  destroy() {
    this.ac.abort();
    clearTimeout(this.loadTimer);
    clearTimeout(this.hideTimer);
    this.#setPseudoFullscreen(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if ('mediaSession' in navigator) {
      for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'stop']) {
        try { navigator.mediaSession.setActionHandler(a, null); } catch { /* unsupported */ }
      }
    }
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    this.removeAll();
  }

  #setPseudoFullscreen(on) {
    this.root.classList.toggle('pseudo-fs', on);
    document.body.classList.toggle('no-scroll', on);
    document.dispatchEvent(new Event('fullscreenchange'));
  }

  #fail(message) {
    this.error = message;
    clearTimeout(this.loadTimer);
    this.#render();
    this.emit('change');
  }

  #bindVideo() {
    const v = this.video;
    const signal = this.ac.signal;
    const on = (type, fn) => v.addEventListener(type, fn, { signal });

    for (const type of ['play', 'pause', 'waiting', 'playing', 'canplay', 'seeking', 'seeked',
      'loadedmetadata', 'durationchange', 'ended', 'emptied', 'ratechange', 'volumechange']) {
      on(type, () => this.#render());
    }
    for (const type of ['waiting', 'playing', 'canplay', 'pause']) on(type, () => this.emit('change'));
    on('timeupdate', () => this.#renderTime());
    on('progress', () => this.#renderTime());
    on('loadedmetadata', () => { clearTimeout(this.loadTimer); this.error = ''; this.#render(); });
    on('playing', () => { this.blocked = false; if (!v.muted) this.el('unmute').hidden = true; this.#poke(); });
    on('error', () => {
      if (!this.url) return; // caused by unload()
      const messages = {
        2: 'Network error while loading the video.',
        3: 'This video could not be decoded. Try an MP4 (H.264/AAC) or WebM file.',
        4: 'This link cannot be played. It may not be a direct video file, the format is unsupported, or the host blocks it.',
      };
      this.#fail(messages[v.error?.code] ?? 'The video failed to load.');
    });
  }

  #bindControls() {
    const signal = this.ac.signal;
    const on = (node, type, fn) => node?.addEventListener(type, fn, { signal });
    const v = this.video;

    on(this.el('play'), 'click', () => this.emit('toggle'));
    on(this.el('center-play'), 'click', () => this.emit('toggle'));
    on(this.el('gate-button'), 'click', () => { this.hideGate(); this.emit('unlock'); });
    on(this.el('unmute'), 'click', () => { v.muted = false; this.el('unmute').hidden = true; });
    on(this.el('retry'), 'click', () => this.url && (this.load(this.url), this.emit('change')));
    on(this.el('fullscreen'), 'click', () => this.toggleFullscreen());

    // Volume is a local preference. iOS ignores programmatic volume, so hide the slider there.
    const volume = this.el('volume');
    v.volume = clamp(local.get('volume', 1), 0, 1);
    const probe = document.createElement('video');
    probe.volume = 0.5;
    if (probe.volume !== 0.5) volume.hidden = true;
    on(volume, 'input', () => { v.volume = Number(volume.value); v.muted = v.volume === 0; local.set('volume', v.volume); });
    on(this.el('mute'), 'click', () => { v.muted = !v.muted; if (!v.muted && v.volume === 0) v.volume = 0.5; });

    const timeline = this.el('timeline');
    if (this.canSeek) {
      let last = 0;
      on(timeline, 'input', () => {
        this.dragging = true;
        this.#renderTime();
        if (performance.now() - last > 200) { last = performance.now(); this.emit('seek', Number(timeline.value)); }
      });
      on(timeline, 'change', () => { this.dragging = false; this.emit('seek', Number(timeline.value)); });
      on(this.el('rate'), 'change', (e) => this.emit('rate', Number(e.target.value)));
    } else {
      on(this.el('progress'), 'click', () => this.emit('denied'));
    }

    // Click/tap on the picture: mouse toggles playback, touch shows/hides controls.
    let touch = false;
    on(v, 'pointerdown', (e) => { touch = e.pointerType !== 'mouse'; });
    on(v, 'click', () => {
      if (!touch) return this.emit('toggle');
      if (this.root.classList.contains('idle')) this.#poke();
      else if (!v.paused) this.root.classList.add('idle');
    });
    on(v, 'dblclick', () => { if (!touch) this.toggleFullscreen(); });
    on(v, 'contextmenu', (e) => e.preventDefault()); // no "show native controls"
    on(this.root, 'pointermove', () => this.#poke());
    on(this.el('controls'), 'pointerdown', () => this.#poke());
    on(this.root, 'focusin', () => this.#poke());

    on(document, 'keydown', (e) => this.#onKey(e));
    on(document, 'fullscreenchange', () => this.#render());
  }

  #onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (e.key === ' ' && e.target.closest?.('button, summary, a')) return; // let the button handle it
    const key = e.key.toLowerCase();
    if (key === ' ' || key === 'k') { e.preventDefault(); this.emit('toggle'); }
    else if (key === 'f') this.toggleFullscreen();
    else if (key === 'm') this.video.muted = !this.video.muted;
    else if (key === 'c') this.emit('captions');
    else if (key === 'escape' && this.root.classList.contains('pseudo-fs')) this.#setPseudoFullscreen(false);
    else if (key === 'arrowleft' || key === 'arrowright') {
      if (!this.hasVideo) return;
      e.preventDefault();
      if (!this.canSeek) return this.emit('denied');
      this.emit('seek', clamp(this.video.currentTime + (key === 'arrowleft' ? -5 : 5), 0, this.video.duration || 0));
    }
    this.#poke();
  }

  /** Lock-screen and hardware media keys go through the same permission rules. */
  #setupMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* unsupported */ } };
    set('play', () => { if (this.video.paused) this.emit('toggle'); });
    set('pause', () => { if (!this.video.paused) this.emit('toggle'); });
    set('stop', () => { if (!this.video.paused) this.emit('toggle'); });
    // Registering a handler (even an empty one) replaces the browser's default seek.
    const seek = (t) => { if (this.canSeek && this.hasVideo) this.emit('seek', clamp(t, 0, this.video.duration || 0)); };
    set('seekbackward', () => seek(this.video.currentTime - 10));
    set('seekforward', () => seek(this.video.currentTime + 10));
    set('seekto', (d) => seek(d.seekTime));
  }

  #poke() {
    this.root.classList.remove('idle');
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => {
      const busy = this.root.querySelector('.controls:focus-within, .controls:hover, .sub-panel:not([hidden])');
      if (!this.video.paused && !busy) this.root.classList.add('idle');
    }, 2800);
  }

  #render() {
    const v = this.video;
    const playing = !v.paused && !v.ended;
    this.root.classList.toggle('playing', playing);
    this.root.classList.toggle('has-video', this.hasVideo);
    if (!playing) this.root.classList.remove('idle');

    this.el('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    this.el('play').disabled = !this.hasVideo;
    this.el('empty').hidden = this.hasVideo;
    this.el('error').hidden = !this.error;
    this.el('error-text').textContent = this.error;
    const loading = this.hasVideo && !this.error && (v.readyState < 1 || v.seeking || (playing && v.readyState < 3));
    this.el('spinner').hidden = !loading;
    this.el('center-play').hidden = !this.hasVideo || playing || loading || Boolean(this.error) || !this.el('gate').hidden;

    const silent = v.muted || v.volume === 0;
    this.root.classList.toggle('muted', silent);
    this.el('volume').value = silent ? 0 : v.volume;
    if (this.canSeek && this.el('rate')) this.el('rate').value = String(v.playbackRate);
    this.#renderTime();
  }

  #renderTime() {
    const v = this.video;
    const duration = Number.isFinite(v.duration) ? v.duration : 0;
    const timeline = this.el('timeline');
    const position = this.dragging && timeline ? Number(timeline.value) : v.currentTime;
    this.el('time').textContent = `${formatTime(position)} / ${formatTime(duration)}`;
    let buffered = 0;
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= v.currentTime + 0.5) buffered = Math.max(buffered, v.buffered.end(i));
    }
    const progress = this.el('progress');
    progress.style.setProperty('--played', duration ? `${(position / duration) * 100}%` : '0%');
    progress.style.setProperty('--buffered', duration ? `${(buffered / duration) * 100}%` : '0%');
    if (timeline) {
      timeline.max = duration || 0;
      timeline.disabled = !duration;
      if (!this.dragging) timeline.value = v.currentTime;
      timeline.setAttribute('aria-valuetext', formatTime(position));
    }
  }
}
