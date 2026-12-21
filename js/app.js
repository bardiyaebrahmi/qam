import { $, notice } from './ui.js';
import { initSync, onSync, sendState, guestOffline } from './sync.js';
import { initChat, addMessage } from './chat.js';
import { initCall, onIncoming, endCall } from './call.js';
const valid = id => /^[a-z0-9]{12}$/.test(id);
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
const peerId = id => 'duet-' + id;
let peer, conn, room, isHost, token, heard = 0, delay = 0, full = false;
const send = m => conn?.open ? (conn.send(m), true) : false;
const status = t => $('status').textContent = t;

function drop(c) {
  if (c !== conn) return;
  conn = null; c.close(); endCall(false); guestOffline(); notice();
  if (!full) status(isHost ? 'Disconnected. Waiting for guest' : 'Reconnecting');
}
function attach(c) {
  conn = c; heard = Date.now();
  c.on('open', () => { if (c !== conn) return; heard = Date.now(); status('Connected'); sendState(); });
  c.on('data', m => {
    if (c !== conn || !m || typeof m.type !== 'string') return;
    heard = Date.now();
    if (m.type === 'ping') send({type:'pong', n:m.n});
    else if (m.type === 'pong') delay = (performance.now() - m.n) / 2;
    else if (m.type === 'chat') addMessage(isHost ? 'Guest' : 'Host', m.text);
    else if (m.type === 'hangup') endCall(false);
    else if (m.type === 'bye') drop(c);
    else if (m.type === 'full') { full = true; status('Room is full'); drop(c); }
    else onSync(m, delay);
  });
  c.on('close', () => drop(c)); c.on('error', () => drop(c));
}
const connect = () => attach(peer.connect(peerId(room), {reliable:true, metadata:{token}}));
function start() {
  peer = isHost ? new Peer(peerId(room)) : new Peer();
  status('Connecting');
  peer.on('open', () => { if (conn?.open) return; if (isHost) status('Waiting for guest'); else if (!conn) connect(); });
  peer.on('connection', c => {
    const t = c.metadata?.token, bound = sessionStorage.getItem('duet-guest-' + room);
    if (!isHost || !t || (bound && bound !== t)) return c.on('open', () => { c.send({type:'full'}); setTimeout(() => c.close(), 500); });
    sessionStorage.setItem('duet-guest-' + room, t);
    if (conn) drop(conn);
    attach(c);
  });
  peer.on('call', onIncoming);
  peer.on('disconnected', () => setTimeout(() => !peer.destroyed && peer.reconnect(), 2000));
  peer.on('error', e => {
    if (e.type === 'peer-unavailable') { conn = null; status('Host not found. Retrying'); return; }
    status('Connection problem. Retrying');
    if (peer.destroyed) setTimeout(start, 4000);
  });
}
function enter(id, host) {
  if (!window.Peer) return $('lobbyError').textContent = 'The connection library did not load. Check your network and reload.';
  room = id; isHost = host; history.replaceState(null, '', '#room=' + id);
  if (host) sessionStorage.setItem('duet-host', id);
  token = localStorage.getItem('duet-token') || random(); localStorage.setItem('duet-token', token);
  $('lobby').hidden = true; $('room').hidden = false;
  $('role').textContent = host ? 'Host' : 'Guest'; $('copy').hidden = !host;
  const link = location.href;
  $('copy').onclick = () => navigator.clipboard.writeText(link).then(() => $('copy').textContent = 'Link copied', () => prompt('Copy this link', link));
  initSync(host, send); initChat(send);
  initCall({send, isHost:host, peer:() => peer, remote:() => conn?.open ? conn.peer : null});
  start();
  setInterval(() => {
    if (full || peer.destroyed) return;
    if (conn && Date.now() - heard > 12000) drop(conn);
    send({type:'ping', n:performance.now()});
    if (!isHost && !conn && peer.open) connect();
  }, 3000);
  addEventListener('pagehide', () => { endCall(); send({type:'bye'}); });
}
const parse = s => s.trim().split('room=').pop();
$('create').onclick = () => enter(random(), true);
$('join').onclick = () => { const id = parse($('roomInput').value); valid(id) ? enter(id, false) : $('lobbyError').textContent = 'That room ID is not valid.'; };
const invited = new URLSearchParams(location.hash.slice(1)).get('room');
if (invited && valid(invited)) enter(invited, sessionStorage.getItem('duet-host') === invited);
