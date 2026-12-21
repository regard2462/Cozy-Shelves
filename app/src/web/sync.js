// One memory for every device: the reading state of the server's books, the statistics, the history, the look of the
// house and the pictures on its walls go to the self-hosted server and come back on the next device (server/state.js).
// The page keeps its own copy in IndexedDB and works on it, also while the server is away; whatever changed meanwhile is
// merged when it is back (sync-merge.js).
//
// A document is known by collection and key. `shadow` holds what the server was last known to have: a document that looks
// different from its shadow was changed here. Nothing is ever deleted on the server.
import { idb } from './idb.js';
import { callJson, call } from './server.js';
import { equal, mergeDoc } from './sync-merge.js';
import { Breather } from '../../../electron/library/scale.js';

/** The settings that belong to the house. Graphics, volumes, the font size and the like belong to the device. */
export const SHARED_SETTINGS = ['language', 'ui', 'walls', 'floor', 'lampsOff', 'light', 'weather', 'timeMode', 'sky', 'season', 'fixedHour', 'paintings', 'cat', 'wildlife', 'wildlifeRate', 'fauna', 'shelves', 'posters'];
/** What a device finds out by itself. */
const LOCAL_FIELDS = ['missing', 'missingSince'];
const BATCH = 400;
export const isServerFolder = (id) => String(id || '').startsWith('srv-');

export class Sync {
  /** @param o { lib: WebLibrary, settings: WebStore, onSettings() } */
  constructor({ lib, settings, onSettings }) {
    this.lib = lib; this.settings = settings; this.onSettings = onSettings;
    this.shadow = new Map();        // 'c/k' → { rev, s: the JSON the server has }
    this.epoch = null; this.since = 0;
    this.dirty = true; this.running = null; this.timer = null;
    this.state = 'start';           // 'ok' | 'offline'
  }
  async load() {
    for (const [k, v] of await idb.entries('sync')) { if (k === '@') { this.epoch = v.epoch; this.since = v.since; } else this.shadow.set(k, v); }
    // everything that is saved may have to go to the server
    for (const store of [this.lib.db, this.lib.stats, this.settings]) store.onSave = () => { this.dirty = true; this.soon(); };
  }
  soon(ms = 2500) { this.timer ||= setTimeout(() => { this.timer = null; this.run(); }, ms); }

  /** Every document of this device: [collection, key, value]. */
  * docs() {
    for (const b of Object.values(this.lib.books)) if (isServerFolder(b.folderId)) yield ['book', b.id, b];
    for (const [d, v] of Object.entries(this.lib.stats.get('days'))) yield ['day', d, v];
    const mine = (this.lib.db.get('history') || []).filter((h) => isServerFolder(this.lib.books[h.id]?.folderId));
    if (mine.length) yield ['history', 'all', mine];
    // the defaults of a device nobody has touched yet are no choice of the reader (fresh, until the server has answered)
    if (!this.fresh) for (const k of SHARED_SETTINGS) if (this.settings.data[k] !== undefined) yield ['set', k, this.settings.data[k]];
  }
  static pack(c, v) { return JSON.stringify(v, c === 'book' ? (k, x) => (LOCAL_FIELDS.includes(k) ? undefined : x) : undefined); }
  async changed() {
    const out = [], breather = new Breather();
    for (const [c, k, v] of this.docs()) {
      await breather.turn();
      const s = Sync.pack(c, v), was = this.shadow.get(c + '/' + k);
      if (was?.s === s) continue;
      // the same in another order of its keys: taken over, so that it is compared as text the next time
      if (was && equal(JSON.parse(was.s), JSON.parse(s))) { was.s = s; continue; }
      out.push({ c, k, base: was?.rev, s });
    }
    return out;
  }

  /** One exchange after the other until both sides agree. true when the server was reached. */
  run() {
    this.running ||= this.#run().then((ok) => { this.state = ok ? 'ok' : 'offline'; return ok; }).finally(() => { this.running = null; if (this.dirty) this.soon(this.state === 'ok' ? 2500 : 30000); });
    return this.running;
  }
  async #run() {
    try {
      let first = true;
      for (let round = 0; round < 50; round++) {
        this.dirty = false;
        const all = await this.changed();
        if (!all.length && !first) return true;
        first = false;
        for (let i = 0; i === 0 || i < all.length; i += BATCH) await this.#exchange(all.slice(i, i + BATCH));
        this.fresh = false;
      }
      return true;
    } catch (e) { this.dirty = true; console.warn('[sync]', e?.message || e); return false; }
  }
  async #exchange(batch) {
    const r = await callJson('sync', { method: 'POST', json: { epoch: this.epoch, since: this.since, changes: batch.map(({ c, k, base, s }) => ({ c, k, base, v: JSON.parse(s) })) } });
    const store = [];
    // another memory on the server (a new data folder, a backup): what it was known to have says nothing any more
    const reset = !!this.epoch && r.epoch !== this.epoch;
    if (reset) { for (const k of this.shadow.keys()) store.push([k, undefined]); this.shadow.clear(); }
    this.epoch = r.epoch; this.since = r.rev;
    const keep = (id, v) => { this.shadow.set(id, v); store.push([id, v]); };
    const sent = new Map(batch.map((x) => [x.c + '/' + x.k, x.s]));
    for (const [c, k, rev] of r.accepted) keep(c + '/' + k, { rev, s: sent.get(c + '/' + k) });
    const breather = new Breather();
    let settings = false, books = false;
    const many = r.changes.length > 200;
    for (const { c, k, rev, v } of r.changes) {
      await breather.turn();
      const id = c + '/' + k, was = this.shadow.get(id);
      const what = this.#apply(c, k, was ? JSON.parse(was.s) : undefined, v, { reset, many });
      if (what === 'set') settings = true; else if (what === 'book') books = true;
      keep(id, { rev, s: JSON.stringify(v) });
    }
    store.push(['@', { epoch: this.epoch, since: this.since }]);
    if (settings) { this.settings.save(); this.onSettings(); }
    if (r.changes.length) { this.lib.db.save(); this.lib.stats.save(); }
    if (books) this.lib.notify();
    await idb.putMany('sync', store);
  }
  /** A document of the server into this device's copy. @returns the collection when something is different now */
  #apply(c, k, base, theirs, { reset, many }) {
    const { lib } = this, put = (mine) => (mine === undefined ? theirs : mergeDoc(c, base, mine, theirs, { reset }));
    if (c === 'book') {
      const b = lib.books[k];
      if (!b) { lib.books[k] = theirs; return c; }
      const next = put(JSON.parse(Sync.pack(c, b)));
      if (equal(next, JSON.parse(Sync.pack(c, b)))) return null;
      // the record stays the same object: the scan and the indexer may hold it at this moment
      for (const f of Object.keys(b)) if (!(f in next) && !LOCAL_FIELDS.includes(f)) delete b[f];
      Object.assign(b, next);
      if (!many) lib.notifyBook(k);
      return c;
    }
    if (c === 'day') { const days = lib.stats.get('days'); days[k] = put(days[k]); return c; }
    if (c === 'history') {
      const all = lib.db.get('history') || [], mine = all.filter((h) => isServerFolder(lib.books[h.id]?.folderId)), others = all.filter((h) => !mine.includes(h));
      lib.db.data.history = [...others, ...put(mine)].sort((a, b) => b.at - a.at).slice(0, 500);
      return c;
    }
    if (c === 'set' && SHARED_SETTINGS.includes(k)) {
      const mine = this.settings.data[k], next = this.fresh ? theirs : put(mine);
      if (equal(mine, next)) return null;
      this.settings.data[k] = next;
      return c;
    }
    return null;
  }

  /** The server says when another device has written; without that connection the page asks when it is looked at again. */
  listen() {
    const look = () => { if (document.visibilityState === 'visible') this.soon(200); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { if (this.dirty) this.run(); } else look(); });
    window.addEventListener('online', look);
    try {
      this.events = new EventSource(new URL('api/events', document.baseURI).href);
      this.events.onmessage = (e) => { if (+e.data !== this.since) this.soon(300); };
    } catch { /* asked for at the next look */ }
  }
}

/**
 * The files the server keeps (covers, text, posters, paintings). put() says whether it arrived; get() gives a Blob or null.
 */
export const remote = {
  put: async (store, key, body) => { try { await call(`blob/${store}/${encodeURIComponent(key)}`, { method: 'PUT', body }); return true; } catch (e) { console.warn('[server] not stored', store, key, e?.message || e); return false; } },
  get: async (store, key) => { try { return await (await call(`blob/${store}/${encodeURIComponent(key)}`)).blob(); } catch { return null; } },
  del: (store, key) => call(`blob/${store}/${encodeURIComponent(key)}`, { method: 'DELETE' }).catch(() => {}),
  list: (store) => callJson(`blob/${store}`).catch(() => null),
};
