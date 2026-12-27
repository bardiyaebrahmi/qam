/**
 * The wire protocol between Host and Guest.
 *
 * Every message is a JSON object with a type field `t`. Incoming data is never
 * trusted: `parseMessage` rebuilds each message from validated fields, and only
 * accepts the types the SENDER's role is allowed to send. This is where the
 * permission model is really enforced - a guest running modified code still
 * cannot send `state` or `sub-*` messages that the host would act on.
 *
 *   Both   : ping, pong, bye, chat, chat-ack
 *   Host   : welcome, reject, state, sub-start, sub-chunk, sub-off, sub-offset
 *   Guest  : request (play | pause only), status
 */

export const PROTOCOL_VERSION = 1;

export const LIMITS = {
  chatText: 1000,
  name: 24,
  url: 4000,
  /** Characters per subtitle chunk. Keeps each JSON message well under 16 KB. */
  subChunk: 4000,
  subChars: 3_000_000,
};

const SHARED = ['ping', 'pong', 'bye', 'chat', 'chat-ack'];
const ALLOWED = {
  host: new Set([...SHARED, 'welcome', 'reject', 'state', 'sub-start', 'sub-chunk', 'sub-off', 'sub-offset']),
  guest: new Set([...SHARED, 'request', 'status']),
};

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
const id = (v) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '');

const PARSERS = {
  welcome: (m) => ({ name: str(m.name, LIMITS.name) }),
  reject: (m) => ({ reason: str(m.reason, 20) }),
  bye: () => ({}),
  ping: (m) => ({ t0: num(m.t0) }),
  pong: (m) => ({ t0: num(m.t0), t1: num(m.t1) }),
  state: (m) => ({
    loadId: id(m.loadId),
    url: /^https?:\/\//i.test(m.url) ? str(m.url, LIMITS.url) : '',
    paused: m.paused !== false,
    buffering: m.buffering === true,
    time: Math.max(0, num(m.time)),
    rate: Math.min(4, Math.max(0.25, num(m.rate, 1))),
    duration: Math.max(0, num(m.duration)),
    at: num(m.at),
    reason: str(m.reason, 20),
    ack: id(m.ack),
  }),
  request: (m) => (['play', 'pause'].includes(m.action) && id(m.rid) ? { action: m.action, rid: m.rid } : null),
  status: (m) => ({
    ready: m.ready === true,
    buffering: m.buffering === true,
    blocked: m.blocked === true,
    error: m.error === true,
    sub: id(m.sub),
  }),
  chat: (m) => {
    const text = str(m.text, LIMITS.chatText).trim();
    if (!id(m.id) || !text) return null;
    const replyTo = m.replyTo && id(m.replyTo.id)
      ? { id: m.replyTo.id, name: str(m.replyTo.name, LIMITS.name), text: str(m.replyTo.text, 140) }
      : null;
    return { id: m.id, text, name: str(m.name, LIMITS.name), ts: num(m.ts, Date.now()), replyTo };
  },
  'chat-ack': (m) => (id(m.id) ? { id: m.id } : null),
  'sub-start': (m) => {
    const length = int(m.length, 1, LIMITS.subChars);
    const total = int(m.total, 1, 2000);
    if (!id(m.id) || !id(m.xfer) || length === null || total === null) return null;
    return { id: m.id, xfer: m.xfer, length, total, label: str(m.label, 80), lang: str(m.lang, 12), offset: num(m.offset) };
  },
  'sub-chunk': (m) => {
    const i = int(m.i, 0, 1999);
    if (!id(m.xfer) || i === null || typeof m.data !== 'string' || m.data.length > LIMITS.subChunk) return null;
    return { xfer: m.xfer, i, data: m.data };
  },
  'sub-off': () => ({}),
  'sub-offset': (m) => (id(m.id) ? { id: m.id, offset: Math.min(600, Math.max(-600, num(m.offset))) } : null),
};

/**
 * @param {unknown} raw   data received from the other peer
 * @param {'host'|'guest'} senderRole
 * @returns a clean message object, or null if it must be ignored
 */
export function parseMessage(raw, senderRole) {
  if (!raw || typeof raw !== 'object' || !ALLOWED[senderRole]?.has(raw.t)) return null;
  const body = PARSERS[raw.t](raw);
  return body ? { t: raw.t, ...body } : null;
}
