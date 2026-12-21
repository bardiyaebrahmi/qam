import { $, fmt, notice } from './ui.js';
let call, stream, timer, seq = 0, busy = false, ctx;
function buttons(on) { $('call').hidden = on; $('mute').hidden = $('end').hidden = !on; }
export function endCall(tell = true) {
  seq++; if (tell && busy) ctx.send({type:'hangup'});
  busy = false; notice(); clearInterval(timer);
  stream?.getTracks().forEach(t => t.stop()); call?.close();
  call = stream = null; $('remoteAudio').srcObject = null; $('callInfo').textContent = ''; $('mute').textContent = 'Mute mic'; buttons(false);
}
async function run(incoming) {
  busy = true; const id = ++seq; buttons(true); $('callInfo').textContent = 'Connecting call';
  try {
    const s = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true, noiseSuppression:true}});
    if (id !== seq) return s.getTracks().forEach(t => t.stop());
    stream = s;
    if (incoming) { call = incoming; call.answer(s); } else { call = ctx.peer().call(ctx.remote(), s); $('callInfo').textContent = 'Calling'; }
    call.on('stream', remote => {
      if (id !== seq) return;
      $('remoteAudio').srcObject = remote; $('remoteAudio').play().catch(() => notice('Audio is blocked.', ['Play audio', () => $('remoteAudio').play()]));
      const start = Date.now(); clearInterval(timer);
      timer = setInterval(() => $('callInfo').textContent = 'In call ' + fmt((Date.now()-start)/1000), 1000);
    });
    call.on('close', () => id === seq && endCall(false));
    call.on('error', () => id === seq && endCall());
  } catch { if (id === seq) { endCall(); $('callInfo').textContent = 'Microphone unavailable. Allow access and try again.'; } }
}
export function initCall(c) {
  ctx = c;
  $('call').onclick = () => ctx.remote() ? run() : ($('callInfo').textContent = 'Wait until you are both connected.');
  $('end').onclick = () => endCall();
  $('mute').onclick = () => { const t = stream?.getAudioTracks()[0]; if (t) { t.enabled = !t.enabled; $('mute').textContent = t.enabled ? 'Mute mic' : 'Unmute mic'; } };
}
export function onIncoming(incoming) {
  if (incoming.peer !== ctx.remote()) return incoming.close();
  if (busy) { if (ctx.isHost) return incoming.close(); endCall(false); }  // both pressed Start: host's call wins
  busy = true;
  notice('Incoming voice call.', ['Answer', () => run(incoming)], ['Decline', () => { incoming.close(); endCall(); }]);
}
