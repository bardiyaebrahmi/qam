import { $ } from './ui.js';
let unread = 0;
export function addMessage(who, text) {
  const li = document.createElement('li'), meta = document.createElement('small');
  meta.textContent = `${who}, ${new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}`;
  li.append(meta, String(text).slice(0, 500));   // text nodes only, never HTML
  $('messages').append(li); $('messages').scrollTop = 1e9;
  if (who !== 'You' && !$('chat').classList.contains('open') && innerWidth <= 800) $('chatToggle').textContent = `Chat (${++unread})`;
}
export function initChat(send, role) {
  $('chatForm').onsubmit = e => {
    e.preventDefault(); const text = $('message').value.trim();
    if (text && send({type:'chat', text})) { addMessage('You', text); $('message').value = ''; }
  };
  $('chatToggle').onclick = () => { $('chat').classList.toggle('open'); unread = 0; $('chatToggle').textContent = 'Chat'; };
}
