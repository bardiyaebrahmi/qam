/**
 * Chat with replies. Messages have unique IDs; replies point at the original ID.
 * Unsent messages wait in an outbox and go out after reconnecting.
 */
import { LIMITS } from './protocol.js';
import { randomId, session } from './utils.js';

export class Chat {
  constructor({ root, role, name, room, link, onIncoming }) {
    this.root = root;
    this.role = role;
    this.name = name;
    this.link = link;
    this.onIncoming = onIncoming;
    this.key = `chat:${room}:${role}`;
    this.list = root.querySelector('[data-el="messages"]');
    this.form = root.querySelector('[data-el="chat-form"]');
    this.input = root.querySelector('[data-el="chat-input"]');
    this.replyBar = root.querySelector('[data-el="reply-bar"]');
    this.jump = root.querySelector('[data-el="jump"]');
    this.messages = new Map();
    this.replyTo = null;
    this.ac = new AbortController();
    const signal = this.ac.signal;

    this.input.maxLength = LIMITS.chatText;
    this.form.addEventListener('submit', (e) => { e.preventDefault(); this.#sendInput(); }, { signal });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.#setReply(null);
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.#sendInput(); }
    }, { signal });
    this.input.addEventListener('input', () => this.#grow(), { signal });
    root.querySelector('[data-el="reply-cancel"]').addEventListener('click', () => this.#setReply(null), { signal });
    this.jump.addEventListener('click', () => this.scrollToEnd(), { signal });
    this.list.addEventListener('scroll', () => { if (this.#atEnd()) this.jump.hidden = true; }, { signal });
    this.list.addEventListener('click', (e) => {
      const reply = e.target.closest('[data-reply]');
      const quote = e.target.closest('[data-goto]');
      if (reply) this.#setReply(this.messages.get(reply.dataset.reply));
      if (quote) this.#goTo(quote.dataset.goto);
    }, { signal });

    for (const msg of session.get(this.key, [])) this.#add(msg);
    this.scrollToEnd();
  }

  system(text) {
    const li = document.createElement('li');
    li.className = 'system';
    li.textContent = text;
    this.#append(li);
  }

  /** A chat or chat-ack message from the other person. */
  receive(msg) {
    if (msg.t === 'chat-ack') return this.#delivered(msg.id);
    this.link.send({ t: 'chat-ack', id: msg.id });
    if (this.messages.has(msg.id)) return; // re-sent after a reconnect
    const role = this.role === 'host' ? 'guest' : 'host'; // never trust the sender for this
    const full = { ...msg, role, own: false, name: msg.name || (role === 'host' ? 'Host' : 'Guest') };
    delete full.t;
    this.#add(full);
    this.#save();
    this.onIncoming(full);
  }

  /** Send everything that has not been acknowledged yet. */
  flush() {
    for (const msg of this.messages.values()) if (msg.own && !msg.delivered) this.#transmit(msg);
  }

  scrollToEnd() {
    this.list.scrollTop = this.list.scrollHeight;
    this.jump.hidden = true;
  }

  #sendInput() {
    const text = this.input.value.trim().slice(0, LIMITS.chatText);
    if (!text) return;
    const quoted = this.replyTo;
    const msg = {
      id: `${this.role}-${Date.now().toString(36)}-${randomId(6)}`,
      text,
      name: this.name,
      role: this.role,
      ts: Date.now(),
      own: true,
      delivered: false,
      replyTo: quoted ? { id: quoted.id, name: quoted.name, text: quoted.text.slice(0, 120) } : null,
    };
    this.#add(msg);
    this.#transmit(msg);
    this.#save();
    this.input.value = '';
    this.#grow();
    this.#setReply(null);
    this.scrollToEnd();
    this.input.focus();
  }

  #transmit({ id, text, name, ts, replyTo }) {
    this.link.send({ t: 'chat', id, text, name, ts, replyTo });
  }

  #delivered(id) {
    const msg = this.messages.get(id);
    if (!msg?.own) return;
    msg.delivered = true;
    const li = this.#node(id);
    li?.classList.remove('pending');
    this.#save();
  }

  #add(msg) {
    this.messages.set(msg.id, msg);
    const li = document.createElement('li');
    li.className = `msg from-${msg.role} ${msg.own ? 'own' : 'other'}${msg.own && !msg.delivered ? ' pending' : ''}${msg.replyTo ? ' is-reply' : ''}`;
    li.dataset.id = msg.id;

    const make = (tag, className, text) => {
      const node = document.createElement(tag);
      node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };

    const meta = make('div', 'meta');
    const time = new Date(msg.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    meta.append(make('span', 'author', msg.own ? 'You' : msg.name), make('span', 'role-tag', msg.role === 'host' ? 'Host' : 'Guest'), make('time', '', time));

    const bubble = make('div', 'bubble');
    if (msg.replyTo) {
      const quote = make('button', 'quote');
      quote.type = 'button';
      quote.dataset.goto = msg.replyTo.id;
      const author = make('strong', '', `\u21a9 ${msg.replyTo.name}`);
      const excerpt = make('span', '', msg.replyTo.text);
      excerpt.dir = 'auto';
      quote.append(author, excerpt);
      bubble.append(quote);
    }
    const body = make('div', 'text', msg.text);
    body.dir = 'auto';
    bubble.append(body);

    const reply = make('button', 'reply-btn', 'Reply');
    reply.type = 'button';
    reply.dataset.reply = msg.id;

    li.append(meta, bubble, reply);
    this.#append(li, msg.own);
  }

  #append(li, force = false) {
    const stick = force || this.#atEnd();
    this.list.append(li);
    if (stick) this.scrollToEnd(); else this.jump.hidden = false;
  }

  #atEnd() { return this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 60; }

  #node(id) { return this.list.querySelector(`[data-id="${CSS.escape(id)}"]`); }

  #goTo(id) {
    const node = this.#node(id);
    if (!node) return this.system('That message is no longer available on this device.');
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.remove('flash');
    void node.offsetWidth; // restart the animation
    node.classList.add('flash');
  }

  #setReply(msg) {
    this.replyTo = msg ?? null;
    this.replyBar.hidden = !msg;
    if (!msg) return;
    this.replyBar.querySelector('strong').textContent = `Replying to ${msg.own ? 'yourself' : msg.name}`;
    this.replyBar.querySelector('span').textContent = msg.text;
    this.input.focus();
  }

  #grow() {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(this.input.scrollHeight + 2, 110)}px`;
  }

  #save() { session.set(this.key, [...this.messages.values()].slice(-300)); }

  destroy() {
    this.ac.abort();
    this.list.replaceChildren();
    this.messages.clear();
  }
}
