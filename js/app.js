/** Entry point: screens, routing and wiring the modules together. */
import { Link } from './peer.js';
import { Player } from './player.js';
import { HostSync, GuestSync } from './sync.js';
import { Subtitles } from './subtitles.js';
import { Chat } from './chat.js';
import { Notifier } from './notifications.js';
import { checkVideoUrl, copyText, local, makeRoomCode, parseRoomCode, randomId, session } from './utils.js';

const $ = (selector, root = document) => root.querySelector(selector);
const notifier = new Notifier();
const toast = (text, options) => notifier.toast(text, options);

const landing = $('#landing');
const ended = $('#ended');
let room = null; // the live Room, if any

const ERRORS = {
  'not-found': 'No open room has that ID. Check it, and make sure the host still has the page open.',
  full: 'That room already has two people.',
  replaced: 'This session was opened in another tab or window.',
  version: 'The two of you are on different versions of the site. Both refresh and try again.',
  'host-left': 'The host left, so the room is closed.',
  timeout: 'Connecting took too long. Check your internet connection and try again.',
  p2p: 'A direct connection could not be established. A firewall, VPN or mobile network may be blocking it \u2014 try another network.',
  signaling: 'Could not reach the connection server. Check your internet (or VPN) and try again.',
  unsupported: 'This browser does not support WebRTC. Try a recent Chrome, Edge, Firefox or Safari.',
  library: 'The connection library failed to load. Refresh the page.',
  'id-taken': 'This room is already open in another tab.',
};

const STATUS_TEXT = {
  starting: 'Setting up…',
  waiting: 'Waiting for guest',
  connecting: 'Connecting',
  connected: 'Connected',
  lost: 'Connection lost',
  reconnecting: 'Reconnecting',
};

/** Invitation links keep whatever sub-folder the site is served from. */
const inviteLink = (code) => `${location.origin}${location.pathname}?room=${code}`;
const setUrl = (code) => history.replaceState(null, '', code ? `?room=${code}` : location.pathname);

function clientId() {
  let id = session.get('clientId');
  if (!id) { id = randomId(16); session.set('clientId', id); }
  return id;
}

class Room {
  constructor({ role, code, name, restore = null }) {
    this.role = role;
    this.code = code;
    this.isHost = role === 'host';
    this.restore = restore;
    this.name = name || (this.isHost ? 'Host' : 'Guest');
    this.remoteName = '';
    this.entered = false;
    this.ac = new AbortController();

    // Fresh DOM for every session, so no stale state or listeners survive.
    this.root = $('#room-template').content.firstElementChild.cloneNode(true);
    this.root.dataset.role = role;
    for (const node of this.root.querySelectorAll(this.isHost ? '[data-guest-only]' : '[data-host-only]')) node.remove();
    this.root.hidden = true;
    document.body.append(this.root);
    this.el = (name_) => $(`[data-el="${name_}"]`, this.root);

    this.link = new Link({ role, room: code, clientId: clientId(), name: this.name, restoring: Boolean(restore) });
    this.player = new Player($('.player', this.root), { canSeek: this.isHost });
    this.player.video.load(); // inside the click: lets iOS play later
    this.sync = this.isHost ? new HostSync(this.player, this.link) : new GuestSync(this.player, this.link);
    this.subs = new Subtitles({ player: this.player, link: this.link, role, toast });
    this.chat = new Chat({
      root: $('.chat', this.root), role, name: this.name, room: code, link: this.link,
      onIncoming: (msg) => this.#notify(msg),
    });

    notifier.clearUnread();
    notifier.setBadges([this.el('badge')]);
    this.#bindLink();
    this.#bindPlayer();
    this.#bindUi();
    this.#renderPeople();
    this.#setStatus(this.isHost ? 'starting' : 'connecting');
  }

  start() {
    this.link.start();
    if (this.isHost) this.show();
  }

  show() {
    this.entered = true;
    landing.hidden = true;
    ended.hidden = true;
    this.root.hidden = false;
    setUrl(this.code);
    this.setChat(window.matchMedia('(min-width: 900px)').matches);
    session.set('room', { role: this.role, code: this.code, name: this.name });
    if (this.isHost && this.restore?.url) {
      this.el('url').value = this.restore.url;
      this.sync.load(this.restore.url, { startAt: this.restore.time, rate: this.restore.rate });
      this.subs.restore(this.restore.sub);
    }
  }

  get chatVisible() { return this.root.classList.contains('chat-open'); }

  setChat(open) {
    this.root.classList.toggle('chat-open', open);
    this.el('chat-toggle').setAttribute('aria-expanded', String(open));
    if (open) { notifier.clearUnread(); this.chat.scrollToEnd(); }
  }

  #openChat() {
    if (document.fullscreenElement || $('.pseudo-fs', this.root)) this.player.toggleFullscreen();
    this.setChat(true);
  }

  #notify(msg) {
    const fullscreen = Boolean(document.fullscreenElement || $('.pseudo-fs', this.root));
    notifier.message(msg, {
      seen: this.chatVisible && !fullscreen && !document.hidden && document.hasFocus(),
      chatClosed: !this.chatVisible || fullscreen,
      open: () => this.#openChat(),
    });
  }

  #bindLink() {
    const link = this.link;
    link.on('status', (status) => this.#setStatus(status));

    link.on('up', ({ name }) => {
      this.remoteName = name || (this.isHost ? 'Guest' : 'Host');
      if (!this.entered) this.show();
      this.#renderPeople();
      this.chat.system(`Connected with ${this.remoteName}.`);
      this.chat.flush();
      if (this.isHost) {
        this.sync.broadcast('load');
        this.subs.share();
        toast(`${this.remoteName} joined the party.`);
      } else {
        this.lastStatus = '';
        this.#reportStatus();
      }
    });

    link.on('down', ({ reason }) => {
      const who = this.remoteName || 'The other person';
      const text = reason === 'bye' ? `${who} left the room.` : `${who} disconnected.`;
      this.chat.system(text);
      toast(this.isHost && !this.player.video.paused ? `${text} Video paused.` : text, { kind: 'error' });
      if (this.isHost) this.player.pause();
      else this.sync.suspend();
      this.guestStatus = null;
      this.#renderPeople();
    });

    link.on('message', (msg) => {
      if (msg.t === 'chat' || msg.t === 'chat-ack') return this.chat.receive(msg);
      if (this.isHost) {
        if (msg.t === 'request') this.sync.onRequest(msg);
        if (msg.t === 'status') { this.guestStatus = msg; this.#renderPeople(); }
      } else {
        if (msg.t === 'state') this.sync.onState(msg);
        else if (msg.t.startsWith('sub-')) { this.subs.onMessage(msg); this.#reportStatus(); }
      }
    });

    link.on('fatal', ({ code }) => {
      // A clash on a brand-new room code: just pick another one.
      if (code === 'id-taken' && this.isHost && !this.restore) {
        queueMicrotask(() => { const name = this.name; leave(); enter({ role: 'host', code: makeRoomCode(), name }); });
        return;
      }
      const message = ERRORS[code] ?? 'The connection failed.';
      const entered = this.entered;
      queueMicrotask(() => {
        leave({ announce: false });
        if (entered) showEnded(code === 'host-left' ? 'The room is closed' : 'Disconnected', message);
        else showLanding(message);
      });
    });
  }

  #bindPlayer() {
    const player = this.player;
    player.on('toggle', () => this.sync.toggle());
    player.on('captions', () => this.subs.toggleVisible());
    player.on('denied', () => toast('Only the host can skip around.', { duration: 2500 }));
    if (this.isHost) {
      player.on('seek', (t) => this.sync.seek(t));
      player.on('rate', (r) => this.sync.setRate(r));
      player.on('unlock', () => this.sync.toggle());
      this.sync.on('guest-action', (action) =>
        toast(`${this.remoteName} pressed ${action}.`, { duration: 2000 }));
    } else {
      player.on('unlock', () => this.sync.unlock());
      player.on('change', () => this.#reportStatus());
      this.sync.on('video', () => this.#reportStatus());
      this.sync.on('offline', () => toast('Not connected to the host yet.', { kind: 'error' }));
      this.sync.on('ended', () => toast('The video has ended. The host can restart it.'));
    }
  }

  /** Guest -> host: is the video ready over here? */
  #reportStatus() {
    if (this.isHost || !this.link.connected) return;
    const p = this.player;
    const status = {
      t: 'status', ready: p.ready, buffering: p.buffering, blocked: p.blocked,
      error: Boolean(p.error), sub: this.subs.receivedId,
    };
    const key = JSON.stringify(status);
    if (key !== this.lastStatus) { this.lastStatus = key; this.link.send(status); }
  }

  #setStatus(status) {
    const pill = this.el('status');
    pill.dataset.state = status;
    const label = !this.isHost && status === 'waiting' ? 'Waiting for host' : STATUS_TEXT[status] ?? status;
    this.el('status-text').textContent = label;
    const banner = this.el('banner');
    const offline = status === 'lost' || status === 'reconnecting';
    banner.hidden = !offline;
    if (offline) {
      this.el('banner-text').textContent = this.isHost
        ? 'Connection lost. Waiting for your guest to come back…'
        : status === 'reconnecting' ? 'Connection lost. Reconnecting…' : 'Still no connection to the host. The room may be closed.';
      const retry = this.el('reconnect');
      if (retry) retry.hidden = status !== 'lost';
    }
    this.#renderPeople();
  }

  #renderPeople() {
    const connected = this.link?.connected;
    const g = this.guestStatus;
    const describe = (role) => {
      if (role === this.role) {
        if (role === 'host') return { name: `${this.name} (you)`, state: 'Room owner', online: true };
        return { name: `${this.name} (you)`, state: connected ? 'Watching' : 'Not connected', online: connected };
      }
      if (!connected) return { name: role === 'host' ? 'Host' : 'Guest', state: 'Not here yet', online: false };
      let state = 'Connected';
      if (role === 'guest' && g) {
        if (g.error) state = 'Video failed to load';
        else if (g.blocked) state = 'Needs to tap play';
        else if (g.buffering) state = 'Buffering…';
        else if (this.player.hasVideo) state = g.ready ? 'Video ready' : 'Loading video…';
        if (g.sub && g.sub === this.subs.activeId) state += ' · has subtitles';
      }
      return { name: this.remoteName, state, online: true };
    };
    for (const role of ['host', 'guest']) {
      const info = describe(role);
      const card = this.el(`person-${role}`);
      card.classList.toggle('online', Boolean(info.online));
      card.querySelector('.person-name').textContent = info.name;
      card.querySelector('.person-state').textContent = info.state;
    }
  }

  #bindUi() {
    const signal = this.ac.signal;
    const on = (name, type, fn) => this.el(name)?.addEventListener(type, fn, { signal });
    const link = inviteLink(this.code);
    this.el('code').textContent = this.code;
    this.el('invite').value = link;

    const copy = async (text, what) => {
      if (await copyText(text)) toast(`${what} copied.`, { duration: 2000 });
      else toast('Copy failed. Select the text and copy it manually.', { kind: 'error' });
    };
    on('copy-link', 'click', () => copy(link, 'Invitation link'));
    on('copy-code', 'click', () => copy(this.code, 'Room ID'));
    on('invite', 'focus', (e) => e.target.select());
    on('chat-toggle', 'click', () => this.setChat(!this.chatVisible));
    on('chat-close', 'click', () => this.setChat(false));
    on('reconnect', 'click', () => this.link.retry());
    on('leave', 'click', () => {
      const question = this.isHost ? 'Close the room for both of you?' : 'Leave the watch party?';
      if (!window.confirm(question)) return;
      leave({ announce: true });
      showLanding();
    });

    const sound = this.el('sound');
    const alerts = this.el('alerts');
    sound.checked = notifier.sound;
    alerts.checked = notifier.browserOn;
    sound.addEventListener('change', () => notifier.setSound(sound.checked), { signal });
    alerts.addEventListener('change', async () => { alerts.checked = await notifier.setBrowser(alerts.checked); }, { signal });
    document.addEventListener('pointerdown', (e) => {
      const menu = this.el('alerts-menu');
      if (menu.open && !menu.contains(e.target)) menu.open = false;
    }, { signal });

    const seen = () => {
      if (!document.hidden && this.chatVisible && !document.fullscreenElement) notifier.clearUnread();
    };
    document.addEventListener('visibilitychange', seen, { signal });
    window.addEventListener('focus', seen, { signal });

    on('url-form', 'submit', (e) => {
      e.preventDefault();
      const input = this.el('url');
      const result = checkVideoUrl(input.value);
      const error = this.el('url-error');
      error.hidden = !result.error;
      error.textContent = result.error ?? '';
      if (result.error) return;
      const changing = this.sync.url && this.sync.url !== result.url;
      if (changing && this.subs.reset()) toast('Subtitles were cleared for the new video.');
      this.sync.load(result.url);
      input.blur();
    });
  }

  /** Lets the host survive an accidental refresh. */
  saveSnapshot() {
    if (!this.isHost || !this.entered) return;
    const video = this.player.video;
    const data = {
      code: this.code, url: this.sync.url,
      time: video.readyState ? video.currentTime : this.restore?.time ?? 0,
      rate: video.playbackRate, sub: this.subs.snapshot(),
    };
    if (!session.set('hostState', data)) session.set('hostState', { ...data, sub: null });
  }

  destroy(announce) {
    this.ac.abort();
    this.sync.destroy();
    this.subs.destroy();
    this.chat.destroy();
    this.link.close(announce);
    this.player.destroy();
    this.root.remove();
    notifier.setBadges([]);
    notifier.clearUnread();
    document.body.append(notifier.stack); // it may sit inside the fullscreen player
    document.body.classList.remove('no-scroll');
  }
}

/* ---------------- screens ---------------- */

function enter({ role, code, name, restore }) {
  leave();
  if (!window.RTCPeerConnection) return showLanding(ERRORS.unsupported);
  room = new Room({ role, code, name, restore });
  if (role === 'guest') setBusy(true);
  room.start();
}

/** Tear down the current room. Forgets it, so a refresh will not rejoin. */
function leave({ announce = false } = {}) {
  if (!room) return;
  const { code, entered } = room;
  room.destroy(announce);
  if (entered) {
    setUrl(''); // a failed join keeps the link, so a refresh retries it
    landing.classList.remove('invited');
  }
  room = null;
  session.remove('room');
  session.remove('hostState');
  if (announce) session.remove(`chat:${code}:host`), session.remove(`chat:${code}:guest`);
}

function setBusy(busy) {
  $('#joining').hidden = !busy;
  for (const node of landing.querySelectorAll('.start input, .start button')) node.disabled = busy;
}

function showLanding(error = '') {
  setBusy(false);
  if (error) landing.classList.remove('invited');
  landing.hidden = false;
  ended.hidden = true;
  $('#landing-error').textContent = error;
  $('#landing-error').hidden = !error;
}

function showEnded(title, message) {
  setUrl('');
  landing.hidden = true;
  ended.hidden = false;
  $('#ended-title').textContent = title;
  $('#ended-text').textContent = message;
}

function init() {
  const nameInput = $('#name');
  const codeInput = $('#code');
  nameInput.value = local.get('name', '');
  const readName = () => {
    const name = nameInput.value.trim().slice(0, 24);
    local.set('name', name);
    return name;
  };

  $('#create').addEventListener('click', () => {
    enter({ role: 'host', code: makeRoomCode(), name: readName() });
  });
  $('#join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = parseRoomCode(codeInput.value);
    if (!code) return showLanding('Enter the 6-character Room ID or paste the invitation link.');
    showLanding();
    enter({ role: 'guest', code, name: readName() });
  });
  $('#cancel-join').addEventListener('click', () => { leave(); showLanding(); });
  $('#go-home').addEventListener('click', () => showLanding());

  // Save before the page goes away, and free the room ID quickly.
  window.addEventListener('pagehide', () => {
    if (!room) return;
    room.saveSnapshot();
    room.link.close(false);
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted && room) location.reload(); });
  setInterval(() => room?.saveSnapshot(), 3000);

  // Routing: ?room=CODE
  const raw = new URLSearchParams(location.search).get('room');
  if (raw === null) return showLanding();
  const code = parseRoomCode(raw);
  if (!code) { setUrl(''); return showLanding('That invitation link has an invalid Room ID.'); }

  const saved = session.get('room');
  if (saved?.code === code && saved.role === 'host') {
    const state = session.get('hostState');
    enter({ role: 'host', code, name: saved.name, restore: state?.code === code ? state : {} });
  } else if (saved?.code === code) {
    showLanding();
    enter({ role: 'guest', code, name: saved.name });
  } else {
    // Invited: one click to join (also satisfies browser autoplay rules).
    showLanding();
    codeInput.value = code;
    landing.classList.add('invited');
    $('#invited-code').textContent = code;
  }
}

init();
