import { auto, manual } from './connection.js';
import { createSync } from './sync.js';
import { createSubs } from './subs.js';
import { createChat } from './chat.js';
const $ = id => document.getElementById(id);
let link, transport, sync, chat, subs, host;

const events = {
  status: s => $('status').textContent = s,
  open(l) { link = l; events.status('Connected'); $('manual').hidden = true; $('app').hidden = false; chat.online(true); sync.hello(); subs.hello(); },
  data(m) {
    if (m.t === 'chat') chat.receive(m);
    else if (m.t === 'full') { transport.close(); events.status('Room is full.'); }
    else if (m.t === 'bye') { transport.close(); chat.online(false); sync.lost(); events.status('Disconnected: the other person left.'); }
    else if (m.t === 'sub' || m.t === 'suboff') subs.receive(m);
    else sync.receive(m);
  },
  close() { link = null; chat.online(false); sync.lost(); }
};
const send = m => link?.send(m);

function enter(isHost) {
  host = isHost;
  sync = createSync(host, send); chat = createChat(host ? 'host' : 'guest', send); chat.online(false); subs = createSubs(host, send);
  $('lobby').hidden = true;
  for (const id of ['role', 'chatBtn', 'end']) $(id).hidden = false;
  $('role').textContent = host ? 'Host' : 'Guest';
  $('end').textContent = host ? 'End session' : 'Leave room';
  $('urlForm').hidden = !host;
}
function start(isHost, code) {
  enter(isHost);
  history.replaceState(null, '', isHost ? '#host=' + code : '#room=' + code);
  $('app').hidden = false; $('room').textContent = 'Room ' + code;
  if (isHost) {
    $('copy').hidden = false;
    $('copy').onclick = () => navigator.clipboard.writeText(location.href.split('#')[0] + '#room=' + code).then(() => $('copy').textContent = 'Link copied');
  }
  transport = auto(isHost, code, events);
}
async function startManual(isHost) {
  enter(isHost); $('manual').hidden = false; events.status('Connecting…');
  transport = manual(isHost, events);
  $('mHelp').textContent = isHost ? 'Send your code to your guest, then paste their reply below.' : 'Paste the host’s code below, press Continue, then send your code back.';
  if (isHost) $('mOut').value = await transport.offer();
  $('mGo').onclick = async () => {
    try { const out = await transport.accept($('mIn').value); if (out) $('mOut').value = out; $('mGo').disabled = true; }
    catch { events.status('That code is invalid or incomplete. Copy all of it.'); }
  };
}

$('create').onclick = () => start(true, Array.from(crypto.getRandomValues(new Uint8Array(8)), b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join(''));
$('join').onclick = () => { const c = $('code').value.trim().toLowerCase(); if (c) start(false, c); };
$('mHost').onclick = () => startManual(true);
$('mGuest').onclick = () => startManual(false);
$('urlForm').onsubmit = e => { e.preventDefault(); sync.load($('url').value.trim()); };
$('end').onclick = () => {
  if (!confirm(host ? 'End the session for both of you?' : 'Leave the room?')) return;
  if (host) send({ t: 'bye' });
  setTimeout(() => { transport.close(); sync.stop(); subs.stop(); location.href = location.pathname; }, 200);
};
const [, kind, code] = location.hash.match(/^#(room|host)=(\w+)$/) || [];
if (code) start(kind === 'host', code);
