/**
 * Pure subtitle functions: bytes -> text -> clean WebVTT. No DOM access.
 */

export const MAX_FILE_BYTES = 2 * 1024 * 1024;

const TIMING = /^\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/;

/**
 * Many subtitle files (Persian and Arabic especially) are not UTF-8.
 * @param {ArrayBuffer} buffer
 * @param {string} encoding 'auto' or a TextDecoder label
 * @param {string} lang language code, used as a hint in auto mode
 */
export function decodeSubtitle(buffer, encoding = 'auto', lang = '') {
  const bytes = new Uint8Array(buffer);
  if (encoding !== 'auto') return { text: new TextDecoder(encoding).decode(bytes), encoding };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'utf-16le' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'utf-16be' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' };
  } catch { /* not UTF-8 */ }

  let guess = { fa: 'windows-1256', ar: 'windows-1256', ru: 'windows-1251', tr: 'windows-1254' }[lang];
  if (!guess) {
    // In Arabic-script files most non-ASCII-range letters dominate; in Western
    // European files accented letters are a small share of all letters.
    let high = 0;
    let latin = 0;
    for (const b of bytes) {
      if (b >= 0xc0) high++;
      else if ((b | 32) >= 97 && (b | 32) <= 122) latin++;
    }
    guess = high > latin ? 'windows-1256' : 'windows-1252';
  }
  return { text: new TextDecoder(guess).decode(bytes), encoding: guess };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f', quot: '"', apos: "'" };

/** Keeps <i>, <b>, <u>; removes other markup; escapes everything else. */
function cleanText(line) {
  return line
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
    .replace(/\{\\[^}]*\}/g, '')                       // ASS overrides such as {\an8}
    .split(/(<[^<>]*>)/)
    .map((part) => {
      const tag = part.match(/^<\s*(\/?)\s*([ibu])(?:\.[\w.-]*)?\s*>$/i);
      if (tag) return `<${tag[1]}${tag[2].toLowerCase()}>`;
      if (/^<\/?[a-z\d][^<>]*>$/i.test(part)) return '';  // font, c, v, timestamps...
      return part
        .replace(/&(amp|lt|gt|nbsp|lrm|rlm|quot|apos);/g, (_, n) => ENTITIES[n])
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    })
    .join('');
}

const seconds = (h, m, s, ms) => (Number(h || 0) * 3600) + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;

export function vttTime(t) {
  const total = Math.round(t * 1000);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(total / 3600000))}:${pad(Math.floor(total / 60000) % 60)}:${pad(Math.floor(total / 1000) % 60)}.${pad(total % 1000, 3)}`;
}

/**
 * Parses SRT or WebVTT and writes a clean WebVTT document.
 * @returns {{vtt: string, count: number}}
 * @throws {Error} with a user-readable message
 */
export function toVtt(source) {
  const lines = String(source).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').split('\n');
  const cues = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(TIMING);
    if (!m) continue;
    const start = seconds(m[1], m[2], m[3], m[4]);
    const end = seconds(m[5], m[6], m[7], m[8]);
    const text = [];
    while (i + 1 < lines.length && lines[i + 1].trim() !== '' && !TIMING.test(lines[i + 1])) {
      const cleaned = cleanText(lines[++i]).trim();
      if (cleaned) text.push(cleaned);
    }
    if (end > start && text.length) cues.push({ start, end, text: text.join('\n') });
  }
  if (!cues.length) throw new Error('No subtitle lines were found. Is this a valid .srt or .vtt file?');
  if (cues.length > 20000) throw new Error('This subtitle file has too many entries.');
  cues.sort((a, b) => a.start - b.start);
  const body = cues.map((c) => `${vttTime(c.start)} --> ${vttTime(c.end)}\n${c.text}`).join('\n\n');
  return { vtt: `WEBVTT\n\n${body}\n`, count: cues.length };
}

/** Splits without cutting a surrogate pair (emoji) in half. */
export function chunkString(text, size) {
  const chunks = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + size, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    chunks.push(text.slice(i, end));
    i = end;
  }
  return chunks;
}

/** Short stable ID so the same file is never listed twice. */
export function contentId(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return `s${(h >>> 0).toString(36)}-${text.length.toString(36)}`;
}
