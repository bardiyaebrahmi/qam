/** Small shared helpers. No app state lives here. */

export class Emitter {
  #handlers = new Map();

  on(type, fn) {
    if (!this.#handlers.has(type)) this.#handlers.set(type, new Set());
    this.#handlers.get(type).add(fn);
    return () => this.#handlers.get(type)?.delete(fn);
  }

  emit(type, payload) {
    for (const fn of [...(this.#handlers.get(type) ?? [])]) {
      try { fn(payload); } catch (err) { console.error(`[watch-party] "${type}" handler failed`, err); }
    }
  }

  removeAll() { this.#handlers.clear(); }
}

/** Monotonic clock in milliseconds. */
export const now = () => performance.now();

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export function randomId(length = 12, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789') {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

/** Room codes avoid look-alike characters (0/O, 1/I). 32^6 combinations. */
export const makeRoomCode = () => randomId(6, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789');

/** Accepts a bare code or a whole invitation link. Returns '' if invalid. */
export function parseRoomCode(input) {
  let value = String(input ?? '').trim();
  const match = value.match(/[?&]room=([^&#\s]+)/i);
  if (match) value = match[1];
  value = value.toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z0-9]{6}$/.test(value) ? value : '';
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Storage wrappers: private modes and quotas can make storage throw. */
function wrap(getArea) {
  return {
    get(key, fallback = null) {
      try {
        const raw = getArea().getItem(`wp:${key}`);
        return raw === null ? fallback : JSON.parse(raw);
      } catch { return fallback; }
    },
    set(key, value) {
      try { getArea().setItem(`wp:${key}`, JSON.stringify(value)); return true; } catch { return false; }
    },
    remove(key) {
      try { getArea().removeItem(`wp:${key}`); } catch { /* ignore */ }
    },
  };
}
export const local = wrap(() => window.localStorage);
export const session = wrap(() => window.sessionStorage);

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

/**
 * Checks a pasted video link before handing it to <video>.
 * @returns {{url: string} | {error: string}}
 */
export function checkVideoUrl(input, pageProtocol = location.protocol) {
  const raw = String(input ?? '').trim();
  if (!raw) return { error: 'Paste a direct link to a video file first.' };
  let url;
  try { url = new URL(raw); } catch { return { error: 'That is not a valid URL. It should start with https://' }; }
  if (!['http:', 'https:'].includes(url.protocol)) return { error: 'Only http(s) links are supported.' };
  if (pageProtocol === 'https:' && url.protocol === 'http:') {
    return { error: 'This site is on HTTPS, so browsers block http:// videos. Use an https:// link.' };
  }
  const host = url.hostname.replace(/^www\./, '');
  const ext = url.pathname.toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1];
  // Direct files on these sites' CDNs are fine; their watch pages are not.
  const isFile = ['mp4', 'webm', 'ogg', 'ogv', 'm4v'].includes(ext);
  if (!isFile && /(^|\.)(youtube\.com|youtu\.be|netflix\.com|drive\.google\.com|vimeo\.com|primevideo\.com|disneyplus\.com|aparat\.com)$/.test(host)) {
    return { error: `${host} links are web pages, not video files. Use a direct .mp4, .webm or .ogg file link.` };
  }
  if (['mkv', 'avi', 'wmv', 'flv', 'm3u8', 'mpd', 'ts', 'html'].includes(ext)) {
    return { error: `.${ext} is not supported by the HTML5 player here. Use MP4 (H.264/AAC), WebM or OGG.` };
  }
  return { url: url.href };
}
