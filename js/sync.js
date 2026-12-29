// The host owns the truth {time, playing, rate}. The guest only asks to pause or resume.
// Only button presses send messages, never <video> events, so no echo loops.
const $ = id => document.getElementById(id);
const fmt = s => { s = Math.floor(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };

export function createSync(host, send) {
  const v = $('video');
  let playing = false, rate = 1, url = '', peerBuf = false, target = null, lag = 0, holdUntil = 0, dragging = false, error = '', audioWarn = '';
  const buffering = () => !!url && !v.ended && (v.seeking || v.readyState < 3);
  const state = () => send({ t: 'state', time: v.currentTime, playing, rate });

  function apply() { // wait while the other side is buffering
    if (!url) return;
    if (playing && !peerBuf && !v.ended) { if (v.paused) v.play().catch(e => { if (e.name === 'NotAllowedError') $('unlock').hidden = false; }); }
    else v.pause();
    $('play').textContent = playing ? 'Pause' : 'Play';
  }
  function load(u) {
    if (u === url || !/^https?:\/\//i.test(u)) return;
    url = u; error = audioWarn = ''; playing = false; target = null;
    v.src = u;
    if (location.protocol === 'https:' && u.startsWith('http:')) error = 'This link is http, and the browser may block it on an https page. Use an https link.';
    const ext = new URL(u).pathname.split('.').pop().toUpperCase();
    $('info').textContent = decodeURIComponent(u.split('/').pop().split('?')[0] || u) + (ext.length < 5 ? ' (' + ext + ')' : '');
  }
  v.onerror = () => { error = error || 'This browser can’t play the file. The link may be dead or blocked, or the codec (often HEVC in MKV) is unsupported. Try an H.264 + AAC MP4.'; };
  v.onended = () => { if (host) { playing = false; apply(); state(); } };
  $('play').onclick = () => {
    if (!url) return;
    playing = !playing;
    if (host) state(); else { holdUntil = Date.now() + lag * 2000 + 300; send({ t: 'req', playing }); }
    apply();
  };
  $('unlock').onclick = () => { $('unlock').hidden = true; apply(); };
  $('seek').disabled = $('rate').disabled = !host;
  $('seek').oninput = () => { dragging = true; };
  $('seek').onchange = e => { dragging = false; if (!host) return; v.currentTime = +e.target.value; state(); };
  $('rate').onchange = e => { if (!host) return; rate = v.playbackRate = +e.target.value; state(); };
  $('vol').oninput = e => { v.volume = +e.target.value; };
  $('full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : $('stage').requestFullscreen?.();

  let n = 0;
  const timer = setInterval(() => {
    n++;
    // Drift correction: jump if far off, otherwise nudge the speed.
    if (!host && target && url && v.readyState >= 1) {
      const want = target.time + (playing && !peerBuf ? (Date.now() - target.at) / 1000 * rate : 0);
      const diff = want - v.currentTime;
      if (Math.abs(diff) > (playing ? 1 : 0.2) && !v.seeking) v.currentTime = want;
      v.playbackRate = playing && Math.abs(diff) > 0.15 && Math.abs(diff) <= 1 ? rate * (diff > 0 ? 1.05 : 0.95) : rate;
    }
    if (n % 2 === 0) send({ t: 'ping', at: Date.now(), buf: buffering() });
    if (host && n % 6 === 0) state();
    apply();
    if (!dragging) { $('seek').max = v.duration || 0; $('seek').value = v.currentTime; }
    $('time').textContent = fmt(v.currentTime) + ' / ' + fmt(v.duration);
    // Chromium can show MKV picture while silently dropping AC3/DTS audio.
    if (v.currentTime > 5 && v.webkitAudioDecodedByteCount === 0) audioWarn = 'No audio is being decoded (often AC3 or DTS). Use a file with AAC or Opus audio.';
    const msg = error || (!url ? 'No movie yet.' : peerBuf && playing ? 'Waiting for the other side to buffer…' : buffering() ? 'Loading…' : audioWarn);
    $('note').textContent = msg; $('note').hidden = !msg;
  }, 500);

  return {
    load(u) { load(u); if (host) { send({ t: 'movie', url }); state(); } },
    hello() { if (host && url) { send({ t: 'movie', url }); state(); } },
    lost() { peerBuf = false; if (!host) { playing = false; target = null; } else playing = false; apply(); },
    stop() { clearInterval(timer); v.removeAttribute('src'); v.load(); },
    receive(m) {
      if (m.t === 'ping') { peerBuf = !!m.buf; send({ t: 'pong', at: m.at }); }
      else if (m.t === 'pong') lag = (Date.now() - m.at) / 2000;
      else if (host && m.t === 'req') { playing = !!m.playing; apply(); state(); }
      else if (!host && m.t === 'movie') load(m.url);
      else if (!host && m.t === 'state') {
        if (Date.now() > holdUntil) playing = m.playing;
        rate = m.rate; $('rate').value = String(rate);
        target = { time: m.time, at: Date.now() - (m.playing ? lag * 1000 : 0) };
        apply();
      }
    }
  };
}
