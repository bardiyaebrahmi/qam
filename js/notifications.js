/**
 * Notifications: toasts, unread badge, soft sound, and browser notifications.
 * Everything is local; nothing needs a server.
 */
import { local } from './utils.js';

const TITLE = 'WATCH PARTY';

export class Notifier {
  constructor() {
    this.unread = 0;
    this.sound = local.get('sound', false);
    this.browser = local.get('browserAlerts', false);
    this.audio = null;
    this.badges = [];
    this.registration = null;
    this.stack = document.getElementById('toasts');

    // Audio may only start after a user gesture.
    const unlock = () => { if (this.sound) this.#audioContext()?.resume(); };
    document.addEventListener('pointerdown', unlock);
    // Toasts must live inside the fullscreen element to be visible.
    document.addEventListener('fullscreenchange', () => {
      const host = document.fullscreenElement ?? document.querySelector('.pseudo-fs') ?? document.body;
      host.append(this.stack);
    });
    if (this.browser) this.#registerWorker();
  }

  get permission() { return 'Notification' in window ? Notification.permission : 'unsupported'; }
  get browserOn() { return this.browser && this.permission === 'granted'; }

  setSound(on) {
    this.sound = on;
    local.set('sound', on);
    if (on) this.beep();
  }

  /** Must be called from a click so the permission prompt is allowed. */
  async setBrowser(on) {
    if (on) {
      if (this.permission === 'unsupported') {
        this.toast('This browser does not support notifications.', { kind: 'error' });
        return false;
      }
      const result = this.permission === 'default' ? await Notification.requestPermission() : this.permission;
      if (result !== 'granted') {
        this.toast('Notifications are blocked. Allow them in your browser\u2019s site settings.', { kind: 'error' });
        on = false;
      }
    }
    this.browser = on;
    local.set('browserAlerts', on);
    if (on) await this.#registerWorker();
    return on;
  }

  toast(text, { title = '', kind = 'info', onClick = null, duration = 4500 } = {}) {
    const node = document.createElement(onClick ? 'button' : 'div');
    node.className = `toast toast-${kind}`;
    if (title) {
      const strong = document.createElement('strong');
      strong.dir = 'auto';
      strong.textContent = title;
      node.append(strong);
    }
    const span = document.createElement('span');
    span.dir = 'auto';
    span.textContent = text;
    node.append(span);
    if (onClick) node.addEventListener('click', () => { node.remove(); onClick(); });
    this.stack.append(node);
    while (this.stack.children.length > 3) this.stack.firstChild.remove();
    setTimeout(() => node.remove(), kind === 'error' ? Math.max(duration, 7000) : duration);
  }

  /**
   * Call only for messages from the OTHER person.
   * @param {boolean} seen true if the message is on screen right now
   */
  message({ name, text }, { seen, chatClosed, open }) {
    if (seen) return;
    this.unread += 1;
    this.#renderUnread();
    const preview = text.length > 90 ? `${text.slice(0, 90)}…` : text;
    if (this.sound) this.beep();
    if (chatClosed || document.fullscreenElement) {
      this.toast(preview, { title: name, kind: 'message', onClick: open, duration: 7000 });
    }
    if (document.hidden && this.browserOn) this.#system(name, preview, open);
  }

  clearUnread() {
    this.unread = 0;
    this.#renderUnread();
  }

  /** Elements that show the unread count. */
  setBadges(nodes) {
    this.badges = nodes;
    this.#renderUnread();
  }

  beep() {
    const ctx = this.#audioContext();
    if (!ctx) return;
    ctx.resume?.();
    const t = ctx.currentTime;
    [[660, 0], [880, 0.11]].forEach(([freq, delay]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t + delay);
      gain.gain.exponentialRampToValueAtTime(0.08, t + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + delay + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t + delay);
      osc.stop(t + delay + 0.25);
    });
  }

  #audioContext() {
    const Ctx = window.AudioContext ?? window.webkitAudioContext;
    if (!this.audio && Ctx) this.audio = new Ctx();
    return this.audio;
  }

  #renderUnread() {
    for (const badge of this.badges) {
      badge.hidden = this.unread === 0;
      badge.textContent = this.unread > 99 ? '99+' : String(this.unread);
      badge.parentElement.classList.toggle('has-unread', this.unread > 0);
    }
    document.title = this.unread ? `(${this.unread}) ${TITLE}` : TITLE;
  }

  /** Android Chrome only allows notifications through a service worker. */
  async #registerWorker() {
    if (!('serviceWorker' in navigator)) return;
    try { this.registration = await navigator.serviceWorker.register('sw.js'); } catch { this.registration = null; }
  }

  #system(title, body, open) {
    const options = { body, tag: 'watch-party-chat', renotify: true, icon: 'assets/icons/icon.svg' };
    try {
      const n = new Notification(title || TITLE, options);
      n.onclick = () => { window.focus(); n.close(); open?.(); };
    } catch {
      this.registration?.showNotification(title || TITLE, options).catch(() => {});
    }
  }
}
