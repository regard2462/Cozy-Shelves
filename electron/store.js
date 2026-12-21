// Tiny JSON document store with debounced atomic writes.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

const DEBOUNCE_MS = 400;
const MAX_WAIT_MS = 2500; // never postpone a write longer than this, however busy we are
// … unless the document is huge: writing it takes at most about one percent of the time (30 ms → every 3 s)
const maxWait = (cost) => Math.min(10000, Math.max(MAX_WAIT_MS, cost * 100));

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Fill in missing keys from `defaults` recursively (arrays are taken from `parsed` wholesale). */
function deepDefaults(defaults, parsed) {
  if (!isPlainObject(defaults)) return parsed === undefined ? structuredClone(defaults) : parsed;
  if (!isPlainObject(parsed)) return structuredClone(defaults);
  const out = { ...parsed };
  for (const [k, v] of Object.entries(defaults)) {
    if (isPlainObject(v)) out[k] = deepDefaults(v, parsed[k]);
    else if (out[k] === undefined) out[k] = structuredClone(v);
  }
  return out;
}

class Store {
  static seq = 0;
  constructor(file, defaults = {}) {
    this.file = file;
    this.defaults = defaults;
    this.data = this.#load();
    this.timer = null;
    this.firstDirtyAt = 0;
    this.cost = 0;          // ms the last document took to become text
    this.writing = false;   // a write in the background is under way
    this.again = false;     // … and there is something newer by now
    this.turn = 0;          // counts the flushes: a background write that a flush overtook is dropped
    this.listeners = new Set();
  }
  #load() {
    try {
      if (fs.existsSync(this.file)) {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        return deepDefaults(this.defaults, parsed);
      }
    } catch (e) {
      console.error('[store] failed to read', this.file, e.message);
      try { fs.copyFileSync(this.file, this.file + '.corrupt-' + Date.now()); } catch {}
    }
    return structuredClone(this.defaults);
  }
  get(key) { return key ? this.data[key] : this.data; }
  set(key, value) {
    if (typeof key === 'object') Object.assign(this.data, key);
    else this.data[key] = value;
    this.save();
    for (const l of this.listeners) l(this.data);
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  save() {
    const now = Date.now();
    if (!this.firstDirtyAt) this.firstDirtyAt = now;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.#write(), Math.max(0, Math.min(DEBOUNCE_MS, this.firstDirtyAt + maxWait(this.cost) - now)));
  }
  /** The document as text; `cost` is what that took, the part of a write that holds up the process. */
  #text() {
    const t = performance.now();
    const text = JSON.stringify(this.data);
    this.cost = performance.now() - t;
    return text;
  }
  // every write gets its own temporary file: two writers (a second app instance, a flush during quit)
  // used to share "<file>.tmp", and the second rename then failed with ENOENT
  #tmp() { return `${this.file}.${process.pid}-${++Store.seq}.tmp`; }
  /** The write in the background: a library of thousands of books is megabytes, and a disk may take its time with them. */
  async #write() {
    this.timer = null;
    if (this.writing) { this.again = true; return; }   // one at a time; what changed meanwhile goes into the next one
    this.firstDirtyAt = 0;
    this.writing = true;
    const turn = this.turn, tmp = this.#tmp();
    try {
      const text = this.#text();
      await fsp.mkdir(path.dirname(this.file), { recursive: true });
      const fh = await fsp.open(tmp, 'w');
      try { await fh.writeFile(text); await fh.sync(); } finally { await fh.close(); }
      // a flush() came in between and wrote something newer: this one is out of date (checked and renamed in one go)
      if (turn === this.turn) fs.renameSync(tmp, this.file); else await fsp.rm(tmp, { force: true });
    } catch (e) {
      console.error('[store] failed to write', this.file, e.message);
      try { fs.unlinkSync(tmp); } catch {}
    }
    this.writing = false;
    if (this.again) { this.again = false; if (!this.timer) this.save(); }
  }
  /** At once and to the end: when the app quits. */
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    this.firstDirtyAt = 0;
    this.again = false;
    this.turn++;
    const tmp = this.#tmp();
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const fd = fs.openSync(tmp, 'w');
      try {
        fs.writeFileSync(fd, this.#text());
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[store] failed to write', this.file, e.message);
      try { fs.unlinkSync(tmp); } catch {}
    }
  }
}

module.exports = { Store, deepDefaults };
