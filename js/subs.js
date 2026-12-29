// Host picks an SRT/VTT file; its text is sent to the guest in small chunks,
// because PeerJS JSON messages are limited to about 16 KB.
const $ = id => document.getElementById(id);
export function parse(text) {
  const sec = t => t.trim().split(/\s+/)[0].replace(',', '.').split(':').reduce((a, x) => a * 60 + +x, 0);
  return text.replace(/\r/g, '').split(/\n\s*\n/).flatMap(block => {
    const lines = block.split('\n'), i = lines.findIndex(l => l.includes('-->'));
    if (i < 0) return [];
    const [a, b] = lines[i].split('-->');
    const body = lines.slice(i + 1).join('\n').replace(/<[^>]*>|\{\\[^}]*\}/g, '').trim();
    return body ? [{ start: sec(a), end: sec(b), body }] : [];
  });
}
// Many Persian subtitles are Windows-1256 rather than UTF-8.
function decode(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
  catch { return new TextDecoder('windows-1256').decode(b); }
}
export function createSubs(host, send) {
  let cues = [], text = '', offset = 0, incoming = [];
  $('subTools').hidden = false; $('subPick').hidden = !host; $('subDelay').disabled = !host;
  const share = () => {
    if (!text) return;
    const n = Math.ceil(text.length / 2000);
    for (let i = 0; i < n; i++) send({ t: 'sub', i, n, part: text.slice(i * 2000, (i + 1) * 2000) });
    send({ t: 'suboff', v: offset });
  };
  const use = s => { text = s; cues = parse(s); };
  $('subFile').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    const s = decode(await file.arrayBuffer());
    if (!parse(s).length) return alert('No subtitles found. Choose an SRT or VTT file.');
    use(s); share(); e.target.value = '';
  };
  $('subDelay').onchange = e => { offset = +e.target.value || 0; send({ t: 'suboff', v: offset }); };
  const timer = setInterval(() => {
    const t = $('video').currentTime - offset;
    const now = cues.filter(c => t >= c.start && t < c.end).map(c => c.body).join('\n');
    if ($('subText').textContent !== now) $('subText').textContent = now;
  }, 150);
  return {
    hello: () => { if (host) share(); },
    stop: () => clearInterval(timer),
    receive(m) {
      if (host) return;
      if (m.t === 'suboff') { offset = m.v; $('subDelay').value = m.v; return; }
      if (m.i === 0) incoming = [];
      incoming.push(m.part);
      if (incoming.length === m.n) use(incoming.join(''));
    }
  };
}
