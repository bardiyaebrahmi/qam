const $ = id => document.getElementById(id);
export function createChat(role, send) {
  let reply = null, unread = 0, toastTimer;
  const main = $('app'), list = $('msgs');
  const open = () => !main.classList.contains('nochat');
  const badge = () => { $('badge').textContent = unread; $('badge').hidden = !unread; };
  const setReply = r => { reply = r; $('replying').hidden = !r; if (r) { $('replying').firstChild.textContent = 'Replying to ' + r.who + ': ' + r.text; $('text').focus(); } };
  const el = (tag, text) => { const e = document.createElement(tag); e.textContent = text; e.dir = 'auto'; return e; };
  function add(m, mine) {
    const who = m.who === 'host' ? 'Host' : 'Guest';
    const near = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    list.querySelector('.empty')?.remove();
    const li = document.createElement('li'); li.className = m.who === 'host' ? '' : 'guest';
    const head = el('small', who + (mine ? ' (you), ' : ', ') + new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    const b = el('button', 'Reply'); b.type = 'button'; b.onclick = () => setReply({ who, text: m.text.slice(0, 80) });
    head.append(b); li.append(head);
    if (m.reply) li.append(el('blockquote', m.reply.who + ': ' + m.reply.text));
    li.append(el('div', m.text)); list.append(li);
    if (mine || near) list.scrollTop = list.scrollHeight;
    if (!mine && !open()) { unread++; badge(); $('toast').textContent = who + ': ' + m.text.slice(0, 60); $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').hidden = true, 3500); }
  }
  let online = false;
  $('send').onsubmit = e => {
    e.preventDefault();
    const text = $('text').value.trim();
    if (!text || !online) return;
    const m = { t: 'chat', who: role, text, reply, at: Date.now() };
    send(m); add(m, true); $('text').value = ''; setReply(null);
  };
  $('text').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('send').requestSubmit(); } };
  $('cancel').onclick = () => setReply(null);
  $('chatBtn').onclick = () => { main.classList.toggle('nochat'); if (open()) { unread = 0; badge(); $('toast').hidden = true; list.scrollTop = list.scrollHeight; } };
  return { receive: m => add(m, false), online(v) { online = v; $('send').querySelector('button').disabled = !v; } };
}
