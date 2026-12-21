// What the self-hosted server keeps for the reader: small documents (a book's reading state and metadata, a day of the
// statistics, a group of settings) and files (covers, text samples, the pictures on the walls, paintings).
//
// Documents live in one append-only file, state.jsonl: one line per change, read once at the start and written new when
// it has grown to three times what it holds. A power cut costs at most the last line. Every document has the revision of
// its last change; a device sends the revision it knows, and a change based on an older one is refused, so that the
// device merges first (app/src/web/sync-merge.js). Nothing is ever lost by two devices writing at once.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const COLLECTIONS = new Set(['book', 'day', 'history', 'set']);
const STORES = { covers: 8, text: 2, posters: 24, paintings: 40 };   // store → the largest file in MB
const KEY = /^[^\u0000-\u001f\u007f]{1,200}$/;

class State {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'state.jsonl');
    this.docs = new Map();   // 'collection/key' → { rev, v }
    this.rev = 0; this.lines = 0; this.epoch = '';
    this.listeners = new Set();
    this.writing = Promise.resolve();
  }
  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    let text = '';
    try { text = fs.readFileSync(this.file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      let d;
      try { d = JSON.parse(line); } catch { continue; }   // the half line of a power cut
      this.lines++;
      if (d.epoch) { this.epoch = d.epoch; this.rev = Math.max(this.rev, d.rev || 0); continue; }
      this.docs.set(d.c + '/' + d.k, { c: d.c, k: d.k, rev: d.rev, v: d.v });
      this.rev = Math.max(this.rev, d.rev);
    }
    if (!this.epoch) { this.epoch = crypto.randomBytes(8).toString('hex'); fs.appendFileSync(this.file, JSON.stringify({ epoch: this.epoch, rev: 0 }) + '\n'); this.lines++; }
    // a file cut off in the middle of a line would swallow the next one
    else if (text && !text.endsWith('\n')) fs.appendFileSync(this.file, '\n');
    return this;
  }
  /**
   * One exchange with a device. `since` is the revision it has seen, `changes` [{ c, k, base, v }].
   * @returns { epoch, rev, accepted: [[c, k, rev]], changes: [{ c, k, rev, v }] } what others changed meanwhile, the
   *   refused documents included (their newer revision is among them, that is why they were refused)
   */
  async exchange({ epoch, since = 0, changes = [] } = {}) {
    // the device has seen more than there is: the data folder is an older copy. A new epoch, so that every device
    // compares everything again and brings back what the copy does not have
    if (epoch === this.epoch && since > this.rev) { this.epoch = crypto.randomBytes(8).toString('hex'); this.unwritten = true; }
    const seen = epoch === this.epoch ? Number(since) || 0 : 0;
    const accepted = [], lines = [], refused = new Set();
    for (const ch of Array.isArray(changes) ? changes : []) {
      if (!ch || !COLLECTIONS.has(ch.c) || !KEY.test(ch.k || '') || ch.v === undefined || ch.v === null) continue;
      const id = ch.c + '/' + ch.k, have = this.docs.get(id);
      if (have && (epoch !== this.epoch || have.rev !== ch.base)) { refused.add(have.rev); continue; }
      const d = { c: ch.c, k: ch.k, rev: ++this.rev, v: ch.v };
      this.docs.set(id, d); lines.push(JSON.stringify(d));
      accepted.push([d.c, d.k, d.rev]);
    }
    const mine = new Set(accepted.map((a) => a[2])), out = [];
    for (const d of this.docs.values()) if ((d.rev > seen || refused.has(d.rev)) && !mine.has(d.rev)) out.push(d);
    const answer = { epoch: this.epoch, rev: this.rev, accepted, changes: out };
    if (lines.length || this.unwritten) {
      // only what is on the disk is promised (a full disk: the device keeps it and asks again)
      if (!await this.#append(lines)) throw Object.assign(new Error('the state could not be written'), { status: 503 });
      if (lines.length) for (const fn of this.listeners) fn(this.rev);
    }
    return answer;
  }
  #append(lines) {
    this.lines += lines.length;
    // (after a write that failed the whole file is written anew)
    const compact = this.unwritten || (this.lines > 2000 && this.lines > this.docs.size * 3);
    this.unwritten = false;
    if (compact) this.lines = this.docs.size + 1;
    // (the documents are taken now: later changes are later lines)
    const text = compact ? [JSON.stringify({ epoch: this.epoch, rev: this.rev }), ...[...this.docs.values()].map((d) => JSON.stringify(d))].join('\n') + '\n' : lines.join('\n') + '\n';
    return (this.writing = this.writing.then(async () => {
      if (!compact) { await fsp.appendFile(this.file, text); return true; }
      await fsp.writeFile(this.file + '.new', text);
      await fsp.rename(this.file + '.new', this.file);
      return true;
    }).catch((e) => { console.error('[state] not written:', e.message); this.unwritten = true; return false; }));
  }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  flush() { return this.writing; }

  // ---- files ------------------------------------------------------------------------------------------------------
  /** The place of a file, null for a store or a name that is not allowed. */
  blobPath(store, key) {
    if (!Object.hasOwn(STORES, store) || !KEY.test(key || '')) return null;
    // the name on the disk holds no separators and no dots at its start, whatever the key is
    const name = '_' + key.toWellFormed().replace(/[^\p{L}\p{N}_-]/gu, (c) => [...Buffer.from(c)].map((b) => '%' + b.toString(16).padStart(2, '0')).join(''));
    return Buffer.byteLength(name) > 240 ? null : path.join(this.dir, store, name);
  }
  maxBytes(store) { return (STORES[store] || 0) * 1048576; }
  async putBlob(store, key, data) {
    const p = this.blobPath(store, key);
    if (!p) return false;
    await fsp.mkdir(path.dirname(p), { recursive: true });
    const tmp = path.join(path.dirname(p), '.' + crypto.randomBytes(6).toString('hex'));
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, p);
    await fsp.rm(this.#grave(p), { force: true });
    return true;
  }
  #grave(p) { return path.join(path.dirname(p), 'x' + path.basename(p).slice(1)); }
  /** Deleted, and remembered as deleted: a device that still has the file must not bring it back. */
  async delBlob(store, key) {
    const p = this.blobPath(store, key);
    if (!p) return false;
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(this.#grave(p), '');
    await fsp.rm(p, { force: true });
    return true;
  }
  async listBlobs(store) {
    if (!Object.hasOwn(STORES, store)) return null;
    const names = await fsp.readdir(path.join(this.dir, store)).catch(() => []);
    const out = [];
    for (const n of names) {
      if (n[0] !== '_' && n[0] !== 'x') continue;
      try { const st = await fsp.stat(path.join(this.dir, store, n)); out.push({ key: decodeURIComponent(n.slice(1)), size: st.size, mtime: Math.round(st.mtimeMs), ...(n[0] === 'x' ? { gone: true } : {}) }); } catch { /* gone meanwhile */ }
    }
    return out;
  }
  /** The text samples (the first pages of every book) that hold a word: [{ id, excerpt }]. */
  async searchText(query, limit = 40) {
    const q = String(query || '').toLowerCase().trim();
    if (!q) return [];
    const dir = path.join(this.dir, 'text'), names = await fsp.readdir(dir).catch(() => []), out = [];
    let next = 0;
    const worker = async () => {
      while (next < names.length && out.length < limit) {
        const n = names[next++];
        if (n[0] !== '_') continue;
        const text = await fsp.readFile(path.join(dir, n), 'utf8').catch(() => '');
        const at = text.toLowerCase().indexOf(q);
        if (at >= 0) out.push({ id: decodeURIComponent(n.slice(1)), excerpt: text.slice(Math.max(0, at - 80), at + 120).replace(/\s+/g, ' ') });
      }
    };
    await Promise.all(Array.from({ length: 16 }, worker));
    return out.slice(0, limit);
  }
}
module.exports = { State, COLLECTIONS, STORES };
