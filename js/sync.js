// One-way sync: only the host's state drives playback, so events can never loop back.
import { $, fmt, notice } from './ui.js';
const v = $('video');
let host, send, last, at = 0, held = false, stalled = false, dragging = false, url = '';
export const validUrl = u => { try { const p = new URL(u).protocol; return p === 'https:' || (p === 'http:' && location.protocol === 'http:'); } catch { return false; } };
export function sendState() { if (host) send({type:'state', url, t:v.currentTime, playing:!v.paused && !v.ended, stalled, rate:v.playbackRate}); }
function load(u) { url = u; held = stalled = false; u ? (v.src = u) : v.removeAttribute('src'); v.load(); }
const play = () => v.play().then(() => $('unlock').hidden = true).catch(e => { if (e.name === 'NotAllowedError') $('unlock').hidden = false; });
function apply() {
  const s = last; if (host || !s) return;
  if (s.url !== url) load(validUrl(s.url) ? s.url : '');
  if (!s.playing) held = false;
  $('play').textContent = held ? 'Resume' : 'Pause';
  $('play').disabled = !s.playing;
  if (v.readyState < 1 || v.seeking || held) return;
  const moving = s.playing && !s.stalled;
  const target = s.t + (moving ? (performance.now() - at + s.delay) / 1000 * s.rate : 0), d = target - v.currentTime;
  if (!moving) { v.pause(); if (Math.abs(d) > .15) v.currentTime = target; return; }
  if (!v.paused && v.readyState < 3) return;
  if (Math.abs(d) > .8 || (v.paused && Math.abs(d) > .15)) v.currentTime = target;
  v.playbackRate = s.rate * (d > .15 ? 1.05 : d < -.15 ? .95 : 1);   // nudge small drift
  if (v.paused) play();
}
export function onSync(m, delay) {
  if (!host && m.type === 'state') { last = {...m, delay}; at = performance.now(); apply(); }
  else if (!host && m.type === 'declined') { held = false; notice('The host kept the film playing.'); apply(); }
  else if (host && m.type === 'pauseReq' && !v.paused)
    notice('Your guest asked to pause.', ['Pause for both', () => v.pause()], ['Keep playing', () => send({type:'declined'})]);
}
export function guestOffline() { if (!host) { last = null; v.pause(); $('play').disabled = true; } }
export function initSync(isHost, sender) {
  host = isHost; send = sender;
  document.querySelectorAll('.host, #urlForm').forEach(e => e.hidden = !host);
  $('seek').disabled = !host; $('play').disabled = !host;
  $('urlForm').onsubmit = e => {
    e.preventDefault(); const u = $('url').value.trim();
    if (!validUrl(u)) return notice('Enter a direct https video link.');
    notice(); load(u); sendState();
  };
  $('play').onclick = () => {
    if (host) return v.paused ? play() : v.pause();
    if (held) { held = false; apply(); } else { held = true; v.pause(); send({type:'pauseReq'}); apply(); }
  };
  document.querySelectorAll('[data-skip]').forEach(b => b.onclick = () => { if (host) v.currentTime += +b.dataset.skip; });
  $('seek').oninput = () => dragging = true;
  $('seek').onchange = () => { dragging = false; if (host && v.duration) v.currentTime = $('seek').value / 1000 * v.duration; };
  $('rate').onchange = () => { if (host) v.defaultPlaybackRate = v.playbackRate = +$('rate').value; };
  $('volume').oninput = () => v.volume = $('volume').value;
  $('unlock').onclick = () => host ? play() : play().then(apply);
  ['play','pause','seeked','ratechange'].forEach(n => v.addEventListener(n, sendState));
  v.addEventListener('waiting', () => { stalled = true; sendState(); });
  ['playing','canplay'].forEach(n => v.addEventListener(n, () => { if (stalled) { stalled = false; sendState(); } }));
  v.addEventListener('play', () => { if (host) $('play').textContent = 'Pause'; else if (!last?.playing || held) v.pause(); });
  v.addEventListener('pause', () => { if (host) $('play').textContent = 'Play'; });
  v.addEventListener('loadedmetadata', () => { apply(); sendState(); });
  v.addEventListener('timeupdate', () => {
    $('time').textContent = `${fmt(v.currentTime)} / ${fmt(v.duration)}`;
    if (!dragging && v.duration) $('seek').value = v.currentTime / v.duration * 1000;
  });
  v.onerror = () => url && notice('This video can’t be played. Use a direct MP4 or WebM link that your browser supports.');
  $('full').onclick = () => {
    const s = $('stage');
    if (s.requestFullscreen) return s.requestFullscreen();
    s.classList.add('fs'); const x = document.createElement('button'); x.id = 'exit'; x.textContent = 'Exit';
    x.onclick = () => { s.classList.remove('fs'); x.remove(); }; s.append(x);   // iPhone fallback
  };
  setInterval(sendState, 2000);
}
