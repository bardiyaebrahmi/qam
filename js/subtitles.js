/**
 * Subtitles.
 *
 * SubtitleView   - one <track kind="subtitles"> on the video. The browser does
 *                  the parsing and timing; we draw the active cues in our own
 *                  layer so size, colour, position and font work the same in
 *                  every browser and in our fullscreen mode.
 * Subtitles      - the panel: host library + P2P transfer, guest receive,
 *                  and per-device appearance.
 */
import { LIMITS } from './protocol.js';
import { MAX_FILE_BYTES, chunkString, contentId, decodeSubtitle, toVtt } from './subtitle-parser.js';
import { local, randomId } from './utils.js';

const DEFAULT_STYLE = { size: 'medium', color: '#ffffff', bg: 0.6, position: 'bottom', font: 'sans' };
const FONTS = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, Consolas, monospace',
  tahoma: 'Tahoma, "Vazirmatn", "Segoe UI", sans-serif',
};
const LANG_NAMES = { en: 'English', fa: 'Persian', ar: 'Arabic', fr: 'French', de: 'German', es: 'Spanish', tr: 'Turkish', ru: 'Russian', und: 'Other' };

class SubtitleView {
  constructor(video, layer) {
    this.video = video;
    this.layer = layer;
    this.enabled = true;
    this.current = null;
    this.ac = new AbortController();
    for (const type of ['timeupdate', 'seeked', 'emptied', 'loadedmetadata']) {
      video.addEventListener(type, () => this.render(), { signal: this.ac.signal });
    }
  }

  /** @param {{id,label,lang,vtt,offset}} sub */
  show(sub) {
    if (this.current?.id === sub.id) return this.setOffset(sub.offset);
    this.clear();
    const el = document.createElement('track');
    el.kind = 'subtitles';
    el.label = sub.label;
    el.srclang = sub.lang || 'und';
    const url = URL.createObjectURL(new Blob([sub.vtt], { type: 'text/vtt' }));
    el.src = url;
    this.current = { id: sub.id, el, url, offset: 0, wanted: sub.offset || 0 };
    el.addEventListener('load', () => {
      if (this.current?.el !== el) return;
      el.track.oncuechange = () => this.render();
      this.setOffset(this.current.wanted);
    });
    this.video.append(el);
    el.track.mode = 'hidden'; // load and time the cues, but we draw them
  }

  setOffset(offset = 0) {
    const c = this.current;
    if (!c) return;
    c.wanted = offset;
    const cues = c.el.track.cues;
    if (!cues?.length) return; // applied when the track finishes loading
    const delta = offset - c.offset;
    if (delta) {
      // Remember originals so repeated shifts never accumulate clamping errors.
      for (const cue of Array.from(cues)) {
        cue.orig ??= [cue.startTime, cue.endTime];
        cue.startTime = Math.max(0, cue.orig[0] + offset);
        cue.endTime = Math.max(0, cue.orig[1] + offset);
      }
      c.offset = offset;
    }
    this.render();
  }

  render() {
    const track = this.current?.el.track;
    const t = this.video.currentTime;
    const active = this.enabled && track?.cues
      ? Array.from(track.activeCues ?? []).filter((c) => t >= c.startTime && t < c.endTime)
      : [];
    const key = active.map((c) => `${c.startTime}|${c.text}`).join('§');
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.layer.replaceChildren(...active.map((cue) => {
      const line = document.createElement('p');
      line.dir = 'auto';
      const span = document.createElement('span');
      span.append(cue.getCueAsHTML()); // safe: the browser only creates VTT nodes
      line.append(span);
      return line;
    }));
  }

  setEnabled(on) { this.enabled = on; this.lastKey = null; this.render(); }

  setStyle(style) {
    const s = this.layer.style;
    s.setProperty('--sub-scale', { small: 0.75, medium: 1, large: 1.4 }[style.size] ?? 1);
    s.setProperty('--sub-color', style.color);
    s.setProperty('--sub-bg', `rgba(0, 0, 0, ${style.bg})`);
    s.setProperty('--sub-font', FONTS[style.font] ?? FONTS.sans);
    this.layer.dataset.position = style.position;
  }

  clear() {
    if (this.current) {
      this.current.el.track.oncuechange = null;
      this.current.el.track.mode = 'disabled';
      this.current.el.remove();
      URL.revokeObjectURL(this.current.url);
      this.current = null;
    }
    this.lastKey = null;
    this.layer.replaceChildren();
  }

  destroy() { this.ac.abort(); this.clear(); }
}

export class Subtitles {
  constructor({ player, link, role, toast }) {
    this.role = role;
    this.link = link;
    this.toast = toast;
    this.player = player;
    this.el = player.el;
    this.view = new SubtitleView(player.video, player.el('sub-layer'));
    this.library = [];   // host: tracks added for this video
    this.activeId = '';
    this.incoming = null; // guest: transfer in progress
    this.receivedId = '';
    this.generation = 0;
    this.ac = new AbortController();

    this.style = { ...DEFAULT_STYLE, ...local.get('subStyle', {}) };
    this.view.enabled = local.get('subShow', true);
    this.view.setStyle(this.style);
    this.#bindUi();
    this.#renderUi();
  }

  toggleVisible() {
    this.view.setEnabled(!this.view.enabled);
    local.set('subShow', this.view.enabled);
    this.#renderUi();
  }

  /* ----- host ----- */

  /** Adds a decoded file to the library and shares it. */
  async addFromBuffer(buffer, name) {
    if (buffer.byteLength > MAX_FILE_BYTES) throw new Error('Subtitle files must be smaller than 2 MB.');
    const lang = this.el('sub-lang').value;
    const { text, encoding } = decodeSubtitle(buffer, this.el('sub-encoding').value, lang);
    const { vtt, count } = toVtt(text);
    const label = `${LANG_NAMES[lang] ?? lang} · ${name.replace(/\.(srt|vtt)$/i, '').slice(0, 50)}`;
    const sub = { id: contentId(lang + vtt), label, lang, vtt, offset: 0 };
    this.library = this.library.filter((s) => s.id !== sub.id);
    this.library.push(sub);
    this.select(sub.id);
    this.toast(`Subtitles added: ${count} lines (${encoding}).`);
  }

  select(id) {
    const sub = this.library.find((s) => s.id === id);
    this.activeId = sub?.id ?? '';
    if (sub) {
      this.view.show(sub);
      if (!this.view.enabled) this.toggleVisible();
    } else {
      this.view.clear();
    }
    this.share();
    this.#renderUi();
  }

  /** Sends the active track (or "none") to the guest. */
  async share() {
    if (this.role !== 'host' || !this.link.connected) return;
    const generation = ++this.generation;
    const sub = this.library.find((s) => s.id === this.activeId);
    if (!sub) return void this.link.send({ t: 'sub-off' });
    const chunks = chunkString(sub.vtt, LIMITS.subChunk);
    const xfer = randomId(8);
    this.link.send({ t: 'sub-start', id: sub.id, xfer, label: sub.label, lang: sub.lang, offset: sub.offset, length: sub.vtt.length, total: chunks.length });
    for (let i = 0; i < chunks.length; i++) {
      const ok = await this.link.sendBuffered({ t: 'sub-chunk', xfer, i, data: chunks[i] });
      if (!ok || generation !== this.generation) return; // superseded or disconnected
    }
  }

  /** A different video was loaded: old subtitles no longer apply. */
  reset() {
    const had = this.library.length > 0;
    this.library = [];
    this.activeId = '';
    this.view.clear();
    this.share();
    this.#renderUi();
    return had;
  }

  /** For restoring after a page refresh. */
  snapshot() { return this.library.find((s) => s.id === this.activeId) ?? null; }

  restore(sub) {
    if (!sub?.vtt) return;
    this.library = [sub];
    this.select(sub.id);
  }

  /* ----- guest ----- */

  /** Handles sub-* messages. Returns the ID once a track is fully received. */
  onMessage(msg) {
    if (msg.t === 'sub-off') {
      this.incoming = null;
      this.receivedId = '';
      this.view.clear();
    } else if (msg.t === 'sub-start') {
      this.incoming = { ...msg, parts: new Array(msg.total), got: 0 };
    } else if (msg.t === 'sub-offset') {
      if (this.view.current?.id === msg.id) this.view.setOffset(msg.offset);
      if (this.incoming?.id === msg.id) this.incoming.offset = msg.offset;
    } else if (msg.t === 'sub-chunk') {
      const inc = this.incoming;
      if (!inc || msg.xfer !== inc.xfer || msg.i >= inc.total || inc.parts[msg.i] !== undefined) return;
      inc.parts[msg.i] = msg.data;
      if (++inc.got < inc.total) return;
      this.incoming = null;
      const vtt = inc.parts.join('');
      if (vtt.length !== inc.length || !vtt.startsWith('WEBVTT')) {
        this.toast('The subtitle file arrived damaged.', { kind: 'error' });
        return;
      }
      this.view.show({ id: inc.id, label: inc.label, lang: inc.lang, vtt, offset: inc.offset });
      this.receivedId = inc.id;
      this.receivedLabel = inc.label;
      this.toast(`Subtitles received: ${inc.label}`);
    }
    this.#renderUi();
    return this.receivedId;
  }

  /* ----- UI ----- */

  #bindUi() {
    const signal = this.ac.signal;
    const on = (name, type, fn) => this.el(name)?.addEventListener(type, fn, { signal });
    const panel = this.el('sub-panel');
    const toggle = (open) => {
      panel.hidden = !open;
      this.el('cc').setAttribute('aria-expanded', String(open));
    };
    on('cc', 'click', () => toggle(panel.hidden));
    on('sub-close', 'click', () => toggle(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); }, { signal });
    document.addEventListener('pointerdown', (e) => {
      if (!panel.hidden && !panel.contains(e.target) && !this.el('cc').contains(e.target)) toggle(false);
    }, { signal });

    on('sub-show', 'change', () => this.toggleVisible());

    for (const [name, key] of [['sub-size', 'size'], ['sub-color', 'color'], ['sub-bg', 'bg'], ['sub-position', 'position'], ['sub-font', 'font']]) {
      const input = this.el(name);
      input.value = String(this.style[key]);
      input.addEventListener('input', () => {
        this.style[key] = key === 'bg' ? Number(input.value) : input.value;
        this.view.setStyle(this.style);
        local.set('subStyle', this.style);
      }, { signal });
    }

    if (this.role !== 'host') return;

    on('sub-track', 'change', (e) => this.select(e.target.value));
    on('sub-pick', 'click', () => this.el('sub-file').click());
    on('sub-file', 'change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        if (!/\.(srt|vtt)$/i.test(file.name)) throw new Error('Choose an .srt or .vtt file.');
        if (file.size > MAX_FILE_BYTES) throw new Error('Subtitle files must be smaller than 2 MB.');
        await this.addFromBuffer(await file.arrayBuffer(), file.name);
      } catch (err) {
        this.toast(err.message, { kind: 'error' });
      }
    });
    on('sub-url-form', 'submit', async (e) => {
      e.preventDefault();
      const input = this.el('sub-url');
      const button = e.target.querySelector('button');
      button.disabled = true;
      try {
        const url = new URL(input.value.trim());
        if (!/^https?:$/.test(url.protocol)) throw new Error('Only http(s) links are supported.');
        const abort = new AbortController();
        const timeout = setTimeout(() => abort.abort(), 15000);
        let buffer;
        try {
          const res = await fetch(url, { signal: abort.signal });
          if (!res.ok) throw new Error(`The server answered ${res.status}.`);
          buffer = await res.arrayBuffer();
        } finally { clearTimeout(timeout); }
        await this.addFromBuffer(buffer, decodeURIComponent(url.pathname.split('/').pop() || 'subtitles'));
        input.value = '';
      } catch (err) {
        const blocked = err.name === 'TypeError' || err.name === 'AbortError';
        this.toast(blocked
          ? 'Could not download it. The server may not allow other sites (CORS). Download the file and upload it instead.'
          : err.message, { kind: 'error' });
      } finally {
        button.disabled = false;
      }
    });

    for (const [name, step] of [['sub-earlier', -0.5], ['sub-later', 0.5], ['sub-reset', 0]]) {
      on(name, 'click', () => {
        const sub = this.library.find((s) => s.id === this.activeId);
        if (!sub) return;
        sub.offset = step ? Math.round((sub.offset + step) * 10) / 10 : 0;
        this.view.setOffset(sub.offset);
        this.link.send({ t: 'sub-offset', id: sub.id, offset: sub.offset });
        this.#renderUi();
      });
    }
  }

  #renderUi() {
    this.el('sub-show').checked = this.view.enabled;
    this.el('cc').classList.toggle('active', this.view.enabled && Boolean(this.view.current));
    if (this.role === 'host') {
      const select = this.el('sub-track');
      select.replaceChildren(new Option('None', ''), ...this.library.map((s) => new Option(s.label, s.id)));
      select.value = this.activeId;
      const sub = this.library.find((s) => s.id === this.activeId);
      this.el('sub-offset').textContent = sub ? `${sub.offset > 0 ? '+' : ''}${sub.offset.toFixed(1)} s` : '0.0 s';
    } else {
      this.el('sub-from-host').textContent = this.incoming
        ? 'Receiving subtitles…'
        : this.view.current ? this.receivedLabel : 'The host has not shared any subtitles.';
    }
  }

  destroy() {
    this.generation++;
    this.ac.abort();
    this.view.destroy();
  }
}
