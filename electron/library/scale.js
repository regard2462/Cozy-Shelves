// What keeps a library of ten thousand books and more light (pure: shared by library.js and the browser version).
//   IdQueue        a queue of book ids: shift() and includes() in constant time (an array of 10,000 ids is searched and
//                  moved as a whole for every book)
//   Notifier       'library:update' carries every book: how often it is worth sending while books are being indexed
//   Breather       gives the event loop a turn every few milliseconds of a long loop (the window stays alive)
//   pool           runs an async function over a list, a few at a time
//   IndexBy        a lookup table over the records, built when it is first needed
'use strict';

class IdQueue {
  constructor(ids = []) { this.items = []; this.head = 0; this.known = new Map(); for (const id of ids) this.push(id); }
  get length() { return this.items.length - this.head; }
  includes(id) { return this.known.has(id); }
  #count(id, d) { const n = (this.known.get(id) || 0) + d; if (n > 0) this.known.set(id, n); else this.known.delete(id); }
  push(id) { this.items.push(id); this.#count(id, 1); return this.length; }
  unshift(id) { if (this.head > 0) this.items[--this.head] = id; else this.items.unshift(id); this.#count(id, 1); return this.length; }
  shift() {
    if (this.head >= this.items.length) return undefined;
    const id = this.items[this.head]; this.items[this.head++] = undefined;
    this.#count(id, -1);
    if (this.head > 1024 && this.head * 2 > this.items.length) { this.items = this.items.slice(this.head); this.head = 0; }
    return id;
  }
  filter(fn) { return this.items.slice(this.head).filter(fn); }
  [Symbol.iterator]() { return this.items.slice(this.head)[Symbol.iterator](); }
}

/** The longest the shelves wait for books that are being indexed: at once in a small library, up to 15 s in a huge one
 *  (each book on its own arrives as 'library:book' right away; this is only about the shelves and departments). */
const lazyWait = (count) => Math.max(250, Math.min(15000, Math.round(count * 1.5)));

/**
 * send() after changes: 250 ms after the last one and at the latest `max` ms after the first. A lazy change (one more
 * book indexed) may wait longer in a large library, a change the user waits for (a book moved, a scan done) does not.
 */
class Notifier {
  constructor(send, { max = 2000, count = () => 0 } = {}) { this.send = send; this.max = max; this.count = count; this.timer = null; this.due = 0; this.first = 0; }
  #arm(due) {
    if (this.timer) clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => this.fire(), Math.max(0, due - Date.now()));
  }
  fire() { clearTimeout(this.timer); this.timer = null; this.first = 0; this.due = 0; this.urgent = false; this.send(); }
  change(lazy = false) {
    const now = Date.now();
    if (!this.first) this.first = now;
    if (lazy && !this.urgent) {
      const wait = lazyWait(this.count());
      this.#arm(wait <= 250 ? Math.min(now + 250, this.first + this.max) : this.first + wait);
      return;
    }
    if (!this.urgent) { this.urgent = true; this.first = now; }
    this.#arm(Math.min(now + 250, this.first + this.max));
  }
  /** Nothing more is coming: what still waits goes out soon. */
  settle() { if (this.timer) { this.#arm(Math.min(this.due, Date.now() + 250)); } }
  stop() { clearTimeout(this.timer); this.timer = null; this.first = 0; this.urgent = false; }
}

/** `await breather.turn()` in a loop: every `ms` of work the event loop gets a turn. */
class Breather {
  constructor(ms = 8) { this.ms = ms; this.since = Date.now(); }
  get due() { return Date.now() - this.since >= this.ms; }
  async turn() {
    if (!this.due) return;
    await new Promise((r) => (typeof setImmediate === 'function' ? setImmediate(r) : setTimeout(r, 0)));
    this.since = Date.now();
  }
}

/** fn(item, index) for every item, at most `size` at a time. A result per item, in order. */
async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

/** key(record) → the ids of the records with that key. Built at the first question, kept up with add(). */
class IndexBy {
  constructor(records, key) { this.records = records; this.key = key; this.map = null; }
  #build() { this.map = new Map(); for (const b of this.records()) this.add(b); }
  add(b) {
    if (!this.map) return;
    const k = this.key(b);
    if (k == null) return;
    const l = this.map.get(k);
    if (l) { if (!l.includes(b.id)) l.push(b.id); } else this.map.set(k, [b.id]);
  }
  ids(b) { if (!this.map) this.#build(); const k = this.key(b); return (k != null && this.map.get(k)) || []; }
}

module.exports = { IdQueue, Notifier, Breather, IndexBy, pool, lazyWait };
