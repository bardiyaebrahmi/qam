export const $ = id => document.getElementById(id);
export const fmt = s => { s = Math.floor(s) || 0; const h = Math.floor(s/3600), m = Math.floor(s/60)%60; return (h ? h+':'+String(m).padStart(2,'0') : m) + ':' + String(s%60).padStart(2,'0'); };
export function notice(text, yes, no) {
  $('notice').hidden = !text; $('noticeText').textContent = text || '';
  for (const [id, a] of [['accept', yes], ['decline', no]]) {
    $(id).hidden = !a; if (a) { $(id).textContent = a[0]; $(id).onclick = () => { notice(); a[1](); }; }
  }
}
