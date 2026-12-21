// The library of the browser version: the desktop's electron/library/library.js without Node. Books come from
// folder sources (web-files.js: a directory handle or the files of <input webkitdirectory>), the records, the
// reading state, the history and the statistics live in IndexedDB (idb.js), the covers as blobs next to them, and
// every book is read in the page itself (core/index-book.js: metadata, cover, text sample). Departments, shelves and
// everything a file name says are the shared rules of electron/library/shelving.js, so the shelves look the same as
// on the desktop. Events go out as on the desktop: 'library:update', 'library:book', 'library:scan'.
import { FORMAT_OF, extName, baseName, assignFromFolder, setBookDepartment, publicBook, computeDepartments, moveBook, applyIndexMeta, needsClassify, applyCalibreMeta, applyCalibrePlace, applyCalibreRead, searchBooks, colorFromString, titleFromFilename, authorFromFilename, localDay, classify, INHERIT_FIELDS, UPDATE_FIELDS, PENDING_SHELF } from '../../../electron/library/shelving.js';
import { DEFAULT_DEPARTMENT } from '../../../electron/library/taxonomy.js';
import { normalizeLanguage } from '../../../electron/library/language.js';
import { isFinished, noteProgress, setReadMark, migrateFinished, streakOf, booksReadIn, readingGoal } from '../../../electron/library/reading-log.js';
import { IdQueue, Notifier, Breather, IndexBy } from '../../../electron/library/scale.js';
import { findDuplicates } from '../../../electron/library/duplicates.js';
import { weakKind, COVER_CHECK } from '../../../electron/library/cover-match.js';
import { idb, WebStore } from './idb.js';
import { listBooks, sourceFromHandle, sourceFromFiles, sourceFromBridge, sourceFromServer, permissionOf, requestPermission, saveHandle, loadHandle, dropHandle, pickDirectory, pickWithInput, canPickDirectory, canPickBridge, pickBridgeFolder, bridge } from './web-files.js';
import { bookAddress, blobAddress, callJson } from './server.js';
import { remote, isServerFolder } from './sync.js';
import { indexBook } from '../core/index-book.js';

// DOCX and RTF need the main process (mammoth, the RTF reader): the browser version leaves them on the disk
const WEB_SKIP_FORMATS = new Set(['docx', 'rtf']);
const INDEX_TIMEOUT_MS = 120000;
const MAX_INDEX_ATTEMPTS = 2;

/** A stable id for a book: the folder's name and the path inside it (64-bit FNV-1a as 16 hex characters). */
export function hashId(s) {
  let h1 = 0x811c9dc5, h2 = 0x050c5d1f;
  for (const c of String(s)) { const x = c.codePointAt(0); h1 = Math.imul(h1 ^ x, 16777619) >>> 0; h2 = Math.imul(h2 ^ (x + 11), 16777619) >>> 0; }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
const idFor = (sourceName, relPath) => hashId(`${sourceName}|${relPath}`.toLowerCase().replace(/\\/g, '/'));

async function dataUrlToBlob(dataUrl) {
  const i = String(dataUrl).indexOf(',');
  const meta = dataUrl.slice(5, i), b64 = dataUrl.slice(i + 1);
  const type = meta.split(';')[0] || 'image/jpeg';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
  return new Blob([bytes], { type });
}

/** The self-hosted server did not answer (it is no fault of the book). */
class ServerAway extends Error {}

export class WebLibrary {
  /**
   * @param settings  the WebStore of the settings (folders: [{ id, path, mode, kind }])
   * @param emit      (channel, payload) → the listeners of api.library.on*
   * @param before    async (library) → runs once the records are read, before the folders are (the self-hosted server's memory)
   */
  constructor({ settings, emit, before = null }) {
    this.before = before;
    this.settings = settings;
    this.emit = emit;
    this.db = new WebStore('library', { books: {}, history: [], schema: 1 });
    this.stats = new WebStore('stats', { days: {}, sessions: [] });
    this.books = {};
    this.sources = new Map();        // folder id → source (web-files.js)
    this.coverUrls = new Map();      // book id → blob: URL of its cover
    this.fileUrls = new Map();       // book id → blob: URL of the file (the reader), few at a time
    this.queue = new IdQueue();
    this.indexing = null;
    this.scanState = { active: false, done: 0, total: 0, phase: 'idle', unavailable: [] };
    // the whole state goes out seldom while a large library is indexed (scale.js); every book on its own at once
    this.notifier = new Notifier(() => this.emit('library:update', this.getState()), { max: 1500, count: () => this.bookCount || 0 });
    this.ready = this.init();
  }

  // ---------------------------------------------------------------- start --
  async init() {
    await this.db.load(); await this.stats.load();
    this.books = this.db.get('books');
    await this.before?.(this);
    let changed = false;
    for (const b of Object.values(this.books)) {
      const lang = normalizeLanguage(b.language);
      if ((b.language ?? null) !== lang) { b.language = lang; changed = true; }
      if (migrateFinished(b)) changed = true;
      if (b.indexed === false && b.indexAttempts >= MAX_INDEX_ATTEMPTS) { b.indexed = true; changed = true; }
    }
    if (changed) this.db.save();
    // the folders the user chose: handles come back from IndexedDB, the folders of the Android app are asked for
    // again (the app kept the permission), the files of the fallback picker are gone
    for (const f of this.settings.get('folders') || []) {
      if (!f || !f.id) continue;
      if (f.kind === 'handle') {
        const h = await loadHandle(f.id);
        const src = h ? sourceFromHandle(h, { id: f.id, mode: f.mode }) : { id: f.id, name: f.path, mode: f.mode, kind: 'handle', handle: null, available: false };
        if (h) { src.permission = await permissionOf(h); src.available = src.permission === 'granted'; }
        this.sources.set(f.id, src);
      } else if (f.kind === 'bridge') this.sources.set(f.id, sourceFromBridge({ id: f.id, key: f.key, name: f.path, mode: f.mode || 'structured' }));
      else if (f.kind === 'server') this.sources.set(f.id, sourceFromServer({ key: f.key, name: f.path, mode: f.mode }));
      else this.sources.set(f.id, { id: f.id, name: f.path, mode: f.mode || 'structured', kind: 'files', files: null, available: false });
    }
    await this.loadCoverUrls();
    this.groupDuplicates();
    // as on the desktop, the folders are read again at every start (new books, books not indexed yet); folders without
    // their permission wait for the click in the menu (reopen)
    if ([...this.sources.values()].some((s) => s.available)) setTimeout(() => this.scanAll(), 400);
    return this;
  }
  async loadCoverUrls() {
    const pairs = await idb.entries('covers');
    for (const [k, blob] of pairs) if (!String(k).endsWith('.book') && blob) this.setCoverUrl(k, blob);
    this.sendLate();
  }
  /** Covers and text samples the server did not get, because it was away when they were made. */
  async sendLate() {
    if (this._sending) return;
    this._sending = true;
    try {
      for (const store of ['covers', 'text']) for (const k of await idb.keys(store)) {
        if (!isServerFolder(this.books[k]?.folderId)) continue;
        const body = await idb.get(store, k);
        if (!body) continue;
        if (!(await remote.put(store, k, body))) return;
        await idb.del(store, k);
        if (store === 'covers') { this.dropCoverUrl(k); this.notifyBook(k); }
      }
    } finally { this._sending = false; }
  }
  /** The server answers again (sync.js): what waited for it goes on. */
  serverBack() {
    this.sendLate();
    if ([...this.sources.values()].some((s) => s.kind === 'server' && !s.available)) this.scanAll(); else this.resumeIndex();
  }
  dropCoverUrl(id) { const u = this.coverUrls.get(id); if (u) { this.coverUrls.delete(id); setTimeout(() => URL.revokeObjectURL(u), 30000); } }
  // ---- the files that belong to a book: its cover and its text sample. Those of the server's books live on the server,
  // so that the next device finds them there and need not open every book again.
  async textOf(b) { const here = await idb.get('text', b.id); if (here || !isServerFolder(b.folderId)) return here; return (await (await remote.get('text', b.id))?.text()) || ''; }
  saveText(b, sample) {
    if (isServerFolder(b.folderId)) { if (sample) remote.put('text', b.id, sample).then((ok) => { if (!ok) idb.put('text', b.id, sample); }); } else if (sample) idb.put('text', b.id, sample); else idb.del('text', b.id);
  }
  setCoverUrl(id, blob) {
    const old = this.coverUrls.get(id);
    if (old) { try { URL.revokeObjectURL(old); } catch {} }
    this.coverUrls.set(id, URL.createObjectURL(blob));
  }

  // ---------------------------------------------------------------- folders --
  /** The folders as the settings list them. */
  folders() { return (this.settings.get('folders') || []).slice(); }
  /** What the user has to do before a folder can be read again: [{ id, name, kind, reason }], reason 'permission'
   *  (a kept handle wants its click), 'repick' (the fallback picker keeps nothing) or 'lost' (the Android app no
   *  longer has the folder's permission: the folder was removed, or the access revoked in the system settings). */
  attention() {
    const out = [];
    for (const s of this.sources.values()) {
      if (s.available) continue;
      out.push({ id: s.id, name: s.name, kind: s.kind, reason: s.kind === 'handle' && s.handle ? 'permission' : s.kind === 'bridge' ? 'lost' : s.kind === 'server' ? 'server' : 'repick' });
    }
    return out;
  }
  /** The folder picker (the app's, the native one, else the input): a new folder source, scanned at once. Returns the folders. */
  async addFolder(mode = 'structured') {
    let src = null;
    if (canPickBridge()) {
      const picked = await pickBridgeFolder();
      if (!picked) return null;
      src = sourceFromBridge({ key: picked.key, name: picked.name, mode });
    } else if (canPickDirectory()) {
      const handle = await pickDirectory();
      if (!handle) return null;
      src = sourceFromHandle(handle, { mode });
      await saveHandle(src.id, handle);
    } else {
      const files = await pickWithInput();
      if (!files) return null;
      src = sourceFromFiles(files, { mode });
    }
    return this.addSource(src);
  }
  /** Adds a source made elsewhere (a handle from the OPFS in the checks, a FileList, a folder of the app) and scans. */
  async addSource(src) {
    // the same folder picked again (same name, same kind): the new handle, files or key replace the old ones
    const twin = [...this.sources.values()].find((s) => s.name === src.name && s.kind === src.kind && s.mode === src.mode);
    if (twin) { src.id = twin.id; if (twin.kind === 'bridge' && twin.key && twin.key !== src.key) this.forgetInApp(twin.key); }
    this._entries?.delete(src.id);
    // a handle is kept in IndexedDB: Chromium finds the folder again after a reload (with the permission asked once)
    if (src.kind === 'handle' && src.handle) await saveHandle(src.id, src.handle);
    src.available = true;
    this.sources.set(src.id, src);
    const folders = this.folders().filter((f) => f.id !== src.id);
    const entry = { id: src.id, path: src.name, mode: src.mode, kind: src.kind };
    if (src.kind === 'bridge') entry.key = src.key;
    folders.push(entry);
    this.settings.set('folders', folders);
    await this.settings.flush();
    this.scanAll();
    return folders;
  }
  /** The permission for a kept handle once more (a click in the page), or the picker again (the fallback input, the app). */
  async reopen(id) {
    const s = this.sources.get(id);
    if (!s) return false;
    this._entries?.delete(id);
    if (s.kind === 'server') { await this.scanAll(); return s.available; }
    if (s.kind === 'handle' && s.handle) {
      if (!(await requestPermission(s.handle))) return false;
      s.available = true; s.permission = 'granted';
      this.scanAll();
      return true;
    }
    if (s.kind === 'bridge') {
      const picked = await pickBridgeFolder();
      if (!picked) return false;
      if (s.key && s.key !== picked.key) this.forgetInApp(s.key);
      const fresh = sourceFromBridge({ id, key: picked.key, name: s.name, mode: s.mode });
      fresh.available = true;
      this.sources.set(id, fresh);
      this.settings.set('folders', this.folders().map((f) => (f.id === id ? { ...f, key: picked.key } : f)));
      await this.settings.flush();
      this.scanAll();
      return true;
    }
    const files = await pickWithInput();
    if (!files) return false;
    const fresh = sourceFromFiles(files, { id, mode: s.mode });
    fresh.name = s.name;   // the books keep their ids even when the folder was renamed outside
    this.sources.set(id, fresh);
    this.scanAll();
    return true;
  }
  async setFolders(folders) {
    const keep = new Set((folders || []).map((f) => f.id));
    for (const id of [...this.sources.keys()]) {
      if (keep.has(id)) continue;
      const s = this.sources.get(id);
      this.sources.delete(id);
      this._entries?.delete(id);
      await dropHandle(id);
      if (s?.kind === 'bridge' && s.key) this.forgetInApp(s.key);
    }
    this.settings.set('folders', (folders || []).filter((f) => f && f.id));
    await this.settings.flush();
    this.scanAll();
    return this.folders();
  }
  /** The Android app gives the folder's permission back (the user removed the folder here). */
  forgetInApp(key) { try { bridge()?.forgetFolder(key); } catch (e) { console.warn('[web-library] forgetFolder', e?.message || e); } }

  // ---------------------------------------------------------------- state --
  publicBook(b) { return publicBook(b, this.dups); }
  groupDuplicates(live = Object.values(this.books).filter((b) => !b.missing)) {
    this.dups = findDuplicates(live.map((b) => ({ id: b.id, title: b.title || titleFromFilename(b.path), author: b.author || authorFromFilename(b.path) || '', year: b.year, isbn: b.isbn, contentHash: b.contentHash, size: b.size })));
    return this.dups;
  }
  getState() {
    const live = Object.values(this.books).filter((b) => !b.missing);
    this.bookCount = live.length;
    this.groupDuplicates(live);
    const books = live.map((b) => this.publicBook(b));
    return { books, departments: computeDepartments(books, (id) => this.books[id]?.title || ''), folders: this.folders(), scan: this.scanState, web: { attention: this.attention(), canPick: canPickDirectory() || canPickBridge() } };
  }
  /** 'library:update' 250 ms after the last change, but at the latest 1.5 s after the first one: small books index
   *  faster than every 250 ms here, and the shelves would otherwise wait for the whole run. `lazy`: one more book
   *  indexed, in a library of thousands that waits for more of them. */
  notify(lazy = false) { this.notifier.change(lazy); }
  notifyBook(id) { const b = this.books[id]; if (b) this.emit('library:book', this.publicBook(b)); }

  // ---------------------------------------------------------------- scan --
  async scanAll() {
    if (this._scanning) { this._scanAgain = true; return; }
    this._scanning = true;
    try {
      this.scanState = { active: true, done: 0, total: 0, phase: 'scan', unavailable: [] };
      this.emit('library:scan', this.scanState);
      const seen = new Set(), okFolders = new Set();
      for (const src of this.sources.values()) {
        let ok = false;
        try { ok = await this.scanSource(src, seen); } catch (e) { console.error('[web-library] scan failed', src.name, e); }
        if (ok) okFolders.add(src.id); else this.scanState.unavailable.push(src.name);
      }
      this.sweepMissing(okFolders, seen);
      this.db.save();
      this.scanState.phase = 'index';
      this.scanState.total = this.queue.length;
      this.scanState.done = 0;
      this.notify();
      this.pumpIndex();
    } finally {
      this._scanning = false;
      if (this._scanAgain) { this._scanAgain = false; this.scanAll(); }
    }
  }
  /** @returns true when the source could be read */
  async scanSource(src, seen) {
    const entries = await listBooks(src);
    if (!entries) { src.available = false; this._entries?.delete(src.id); return false; }
    src.available = true;
    // the listing is kept: opening and indexing a book need its file (fileOf), a second walk is not needed for that
    (this._entries ||= new Map()).set(src.id, new Map(entries.map((e) => [e.relPath, e])));
    const present = new Set(entries.map((e) => e.relPath));
    let found = 0;
    // the same name and size: where a book that moved comes from (inheritFromMissing); a breath for the picture now and then
    this._byName = new IndexBy(() => Object.values(this.books), (b) => b.size + '|' + baseName(b.path).toLowerCase());
    const breather = new Breather();
    for (const e of entries) {
      await breather.turn();
      const ext = extName(e.name);
      const format = FORMAT_OF(ext);
      if (WEB_SKIP_FORMATS.has(format)) continue;
      // a book of a calibre library is known by calibre's number: another title or format there keeps the reading state
      const cal = e.cal, id = idFor(src.name, cal ? `${cal.lib}|calibre:${cal.id}` : e.relPath);
      seen.add(id);
      found++;
      let b = this.books[id];
      const path = src.name + '/' + e.relPath;
      const changed = !b || b.size !== e.size || b.mtime !== e.mtime;
      if (!b) {
        b = this.books[id] = {
          id, path, relPath: e.relPath, folder: src.name, folderId: src.id, folderMode: src.mode || 'structured', format,
          size: e.size, mtime: e.mtime, addedAt: Date.now(), bookmarks: [], annotations: [], positions: [], readingSeconds: 0, timesOpened: 0,
          progress: 0, lastLocation: null, borrowed: false, indexed: false, hasCover: false,
        };
        this.inheritFromMissing(b, seen, present);
      } else {
        b.missing = false; b.missingSince = null; b.path = path; b.relPath = e.relPath; b.folder = src.name; b.folderId = src.id; b.folderMode = src.mode || 'structured';
        if (changed) { b.size = e.size; b.mtime = e.mtime; b.indexed = false; b.indexAttempts = 0; }
      }
      if (!b.born) b.born = Math.round(Math.min(Date.now(), e.mtime || Date.now()));
      if (cal) this.applyCalibre(b, cal, src); else assignFromFolder(b, { mode: src.mode || 'structured' }, (x) => this.autoClassify(x));
      if (!b.indexed && !this.queue.includes(id)) this.queue.push(id);
    }
    // sanity brake: a folder that used to hold books and now yields none is treated as unavailable
    if (found === 0 && Object.values(this.books).some((b) => b.folderId === src.id && !b.missing)) return false;
    return true;
  }
  /** What a calibre library on the server says about a book (server/books.js), as Library.scanCalibre on the desktop. */
  applyCalibre(b, cal, src) {
    b.folderMode = 'calibre'; b.calibreId = cal.id; b.altFormats = cal.alternates;
    if (cal.added) b.born = cal.added;
    b.calibre = { id: cal.id, lib: cal.lib, uuid: cal.uuid, read: b.calibre?.read, cover: cal.cover, coverKey: cal.coverKey, meta: cal.meta, description: cal.description, tags: cal.tags };
    b.rating = cal.rating > 0 ? Math.min(10, Math.round(cal.rating)) : null;
    if (cal.read) applyCalibreRead(b, cal.read);
    this.calibreOver(b);
    if (cal.cover) { b.hasCover = true; b.coverGenerated = false; b.coverWeak = null; b.coverSource = 'calibre'; b.serverCover = [src.key, cal.cover, cal.coverKey]; }
    else delete b.serverCover;
    if (b.departmentSource !== 'manual') applyCalibrePlace(b, cal);
  }
  /** calibre knows better than the file (again after the file was read). */
  calibreOver(b) {
    if (!b.calibre) return;
    applyCalibreMeta(b);
    if (b.calibre.description) b.description = b.calibre.description;
    if (b.calibre.tags?.length) b.subjects = b.calibre.tags;
  }
  /** A book that moved inside the folder (same name and size, its old record gone): its reading state comes along.
   *  Only a record that is really gone counts: one already marked missing, or one of this very folder whose file the
   *  listing no longer has (a twin in another folder, not scanned yet, keeps its own state). */
  inheritFromMissing(b, seen, present = null) {
    const index = this._byName || new IndexBy(() => Object.values(this.books), (x) => x.size + '|' + baseName(x.path).toLowerCase());
    const twins = [...index.ids(b)];
    index.add(b);
    for (const oid of twins) {
      const o = this.books[oid];
      if (!o || o.id === b.id || o.size !== b.size || baseName(o.path).toLowerCase() !== baseName(b.path).toLowerCase() || seen.has(o.id)) continue;
      // gone: marked missing, or no longer in the listing of its folder (this one, or another folder scanned already)
      const oe = o.folderId === b.folderId ? present : (this.sources.get(o.folderId)?.available ? this._entries?.get(o.folderId) : null);
      const gone = o.missing || !!(oe && !oe.has(o.relPath));
      if (!gone) continue;
      for (const k of INHERIT_FIELDS) if (o[k] !== undefined) b[k] = o[k];
      const oldUrl = this.coverUrls.get(o.id);
      if (oldUrl) { try { URL.revokeObjectURL(oldUrl); } catch {} this.coverUrls.delete(o.id); }
      if (o.hasCover && !o.serverCover) {
        b.hasCover = true;
        idb.get('covers', o.id).then((blob) => blob || (isServerFolder(o.folderId) ? remote.get('covers', o.id) : null)).then(async (blob) => {
          if (blob) { if (!isServerFolder(b.folderId) || !(await remote.put('covers', b.id, blob))) { await idb.put('covers', b.id, blob); this.setCoverUrl(b.id, blob); } this.notifyBook(b.id); }
          await idb.del('covers', o.id);
        });
      }
      this.textOf(o).then((t) => { if (t) this.saveText(b, t); return idb.del('text', o.id); });
      delete this.books[o.id];
      break;
    }
  }
  sweepMissing(okFolders, seen) {
    for (const b of Object.values(this.books)) {
      if (!this.sources.has(b.folderId)) { if (!b.missing) { b.missing = true; b.missingSince = Date.now(); } continue; }
      if (!okFolders.has(b.folderId)) continue;   // folder unavailable: leave the books alone (an unplugged drive)
      if (seen.has(b.id)) { if (b.missing) { b.missing = false; b.missingSince = null; } continue; }
      if (!b.missing) { b.missing = true; b.missingSince = Date.now(); }
    }
  }

  // ---------------------------------------------------------------- index --
  async fileOf(id, strict = false) {
    const b = this.books[id];
    if (!b) return null;
    const src = this.sources.get(b.folderId);
    // (a server that was away at the last scan may be back)
    if (!src || (!src.available && src.kind !== 'server')) return null;
    const entries = this._entries?.get(src.id) || (await this.cacheEntries(src));
    if (!entries) { if (strict && src.kind === 'server') throw new ServerAway(); return null; }
    const e = entries.get(b.relPath);
    if (!e) return null;
    try { return await e.file(); } catch (err) { if (strict && src.kind === 'server' && !/HTTP 4(0[0-9]|1[0-9])/.test(err?.message || '')) throw new ServerAway(); return null; }
  }
  async cacheEntries(src) {
    const list = await listBooks(src);
    if (!list) return null;   // not reachable: asked again the next time
    const map = new Map(list.map((e) => [e.relPath, e]));
    (this._entries ||= new Map()).set(src.id, map);
    return map;
  }
  pumpIndex() {
    if (this.indexing || this._pause) return;
    let id, b;
    for (;;) {
      id = this.queue.shift();
      if (id === undefined) break;
      b = this.books[id];
      if (b && !b.missing) break;
      b = null;
    }
    if (!b) {
      this.scanState.active = false; this.scanState.phase = 'idle'; this.scanState.current = null;
      this.notifier.settle();
      this._entries = null;
      this.emit('library:scan', this.scanState);
      return;
    }
    this.indexing = { id, started: Date.now() };
    this.scanState.active = true;
    this.scanState.current = b.title || baseName(b.path);
    this.emit('library:scan', this.scanState);
    this.indexOne(b).catch((e) => console.warn('[web-library] index', e));
  }
  resumeIndex() { if (!this._pause) return; clearTimeout(this._pause); this._pause = null; this.pumpIndex(); }
  async indexOne(b) {
    const id = b.id;
    let result;
    let file;
    try { file = await this.fileOf(id, true); } catch (e) {
      if (!(e instanceof ServerAway)) throw e;
      // the server is away: that says nothing about the book. The rest waits, too
      this.queue.unshift(id); this.indexing = null;
      this._pause = setTimeout(() => this.resumeIndex(), 30000);
      return;
    }
    if (!file) result = { error: 'file not available', metadata: {} };
    else {
      const job = { id, name: baseName(b.path), format: b.format, size: b.size, file };
      result = await Promise.race([indexBook(job), new Promise((r) => setTimeout(() => r({ error: 'timeout', metadata: {} }), INDEX_TIMEOUT_MS))]);
    }
    await this.onIndexResult(id, result);
    this.indexing = null;
    // a short breath between two books: the world keeps its frames while the shelves fill
    setTimeout(() => this.pumpIndex(), 15);
  }
  async onIndexResult(id, result) {
    const b = this.books[id];
    if (!b) return;
    if (result.error) {
      b.indexAttempts = (b.indexAttempts || 0) + 1;
      b.indexError = String(result.error);
      b.indexed = !/timeout|file not available/i.test(b.indexError) || b.indexAttempts >= MAX_INDEX_ATTEMPTS;
      if (!b.indexed && !this.queue.includes(id)) this.queue.push(id);
      if (result.cover && !b.hasCover && !b.serverCover) await this.storeCover(b, result, true);
    } else {
      b.indexError = null; b.indexAttempts = 0;
      const sample = applyIndexMeta(b, result);
      this.calibreOver(b);
      this.saveText(b, sample);
      if (result.cover && !b.serverCover) await this.storeCover(b, result, !!result.coverGenerated);
      b.coverColor = result.coverColor || b.coverColor || colorFromString(b.title);
      b.indexed = true;
      if (needsClassify(b)) this.autoClassify(b, sample);
    }
    this.scanState.done++;
    this.db.save();
    this.notifyBook(id);
    this.notify(true);
  }
  async storeCover(b, result, generated) {
    try {
      const blob = await dataUrlToBlob(result.cover);
      if (isServerFolder(b.folderId) && await remote.put('covers', b.id, blob)) this.dropCoverUrl(b.id);
      else { await idb.put('covers', b.id, blob); this.setCoverUrl(b.id, blob); }
      b.hasCover = true;
      b.coverGenerated = generated;
      b.coverSource = 'book';
      b.coverVersion = (b.coverVersion || 0) + 1;
      // page 1 judged: a blank page, one flat colour or plain text is no cover
      if (generated || result.coverStats) { b.coverWeak = generated ? null : weakKind(result.coverStats); b.coverCheck = COVER_CHECK; }
    } catch (e) { console.warn('[web-library] cover store failed', e?.message || e); }
  }
  /** The departments that exist because of pre-sorted folders: classify() prefers their shelves. */
  folderDepartments() {
    if (this._folderDeps && Date.now() - this._folderDepsAt < 3000) return this._folderDeps;
    this._folderDeps = computeDepartments(Object.values(this.books).filter((x) => !x.missing && x.departmentSource === 'folder').map((x) => this.publicBook(x)));
    this._folderDepsAt = Date.now();
    return this._folderDeps;
  }
  /** The classifier of the desktop, offline (title, keywords, ISBN, the text sample); the desktop's refinement through
   *  the book catalogues is not here. */
  autoClassify(b, textSample) {
    const run = (sample) => {
      const res = classify({ ...b, textSample: sample || '' }, this.folderDepartments());
      setBookDepartment(b, res.departmentId || DEFAULT_DEPARTMENT, res.shelf || null, null);
      b.departmentSource = 'auto';
      b.classifyConfidence = res.confidence;
    };
    if (textSample !== undefined) run(textSample);
    else this.textOf(b).then((t) => { run(t || ''); this.db.save(); this.notify(); });
  }

  // ---------------------------------------------------------------- the files for the reader --
  coverUrl(id) {
    const here = this.coverUrls.get(id), b = this.books[id];
    if (here || !b?.hasCover || !isServerFolder(b.folderId)) return here || '';
    if (b.serverCover) return bookAddress(b.serverCover[0], b.serverCover[1]) + '?v=' + encodeURIComponent(b.serverCover[2]);
    return blobAddress('covers', id, b.coverVersion || 0);
  }
  /** A blob: URL of the book's file for foliate-js and pdf.js; the last few stay valid, older ones are revoked. */
  async bookUrl(id) {
    const file = await this.fileOf(id);
    if (!file) return null;
    const old = this.fileUrls.get(id);
    if (old) { try { URL.revokeObjectURL(old); } catch {} }
    const url = URL.createObjectURL(file);
    this.fileUrls.delete(id); this.fileUrls.set(id, url);
    while (this.fileUrls.size > 3) { const [k, u] = this.fileUrls.entries().next().value; try { URL.revokeObjectURL(u); } catch {} this.fileUrls.delete(k); }
    return url;
  }
  async readText(id) {
    const b = this.books[id];
    const file = await this.fileOf(id);
    if (!b || !file) return null;
    if (['epub', 'pdf', 'mobi', 'azw', 'azw3', 'cbz', 'djvu', 'docx', 'rtf'].includes(b.format)) return null;
    const text = await file.text();
    if (text.slice(0, 4096).includes('\0')) return null;
    if (b.format === 'md') { try { const { marked } = await import('marked'); return { html: marked.parse(text), title: b.title }; } catch { return { text, title: b.title }; } }
    return { text, title: b.title };
  }

  // ---------------------------------------------------------------- mutation --
  updateBook(id, patch) {
    const b = this.books[id];
    if (!b) return null;
    const before = b.progress;
    for (const [k, v] of Object.entries(patch || {})) if (UPDATE_FIELDS.includes(k)) b[k] = v;
    if (patch && 'language' in patch) b.language = normalizeLanguage(b.language);
    if (patch && 'progress' in patch) noteProgress(b, before);
    this.db.save();
    this.notifyBook(id);
    return this.publicBook(b);
  }
  markRead(id, read) {
    const b = this.books[id];
    if (!b) return null;
    if (setReadMark(b, !!read)) { this.db.save(); this.notifyBook(id); }
    return this.publicBook(b);
  }
  setDepartment(id, department, shelf) {
    const b = this.books[id];
    if (!b) return null;
    moveBook(b, department, shelf, Object.values(this.books).filter((x) => !x.missing));
    this._folderDeps = null;
    this.db.save(); this.notify();
    return this.publicBook(b);
  }
  openBook(id) {
    const b = this.books[id];
    if (!b) return null;
    b.timesOpened = (b.timesOpened || 0) + 1; b.lastRead = Date.now();
    const hist = this.db.get('history');
    hist.unshift({ id, at: Date.now(), type: 'open' });
    if (hist.length > 500) hist.length = 500;
    this.db.save();
    return this.publicBook(b);
  }
  borrow(id, flag) {
    const b = this.books[id];
    if (!b) return null;
    b.borrowed = !!flag; b.borrowedAt = flag ? Date.now() : null;
    const hist = this.db.get('history');
    hist.unshift({ id, at: Date.now(), type: flag ? 'borrow' : 'return', location: b.lastLocation, progress: b.progress });
    if (hist.length > 500) hist.length = 500;
    this.db.save(); this.notifyBook(id);
    return this.publicBook(b);
  }
  history(limit = 60) {
    return this.db.get('history').slice(0, limit)
      .map((h) => ({ ...h, book: this.books[h.id] && !this.books[h.id].missing ? this.publicBook(this.books[h.id]) : null }))
      .filter((h) => h.book);
  }
  addReadingTime(id, seconds) {
    const b = this.books[id];
    if (!b || !(seconds > 0)) return;
    seconds = Math.min(seconds, 600);
    b.readingSeconds = (b.readingSeconds || 0) + seconds; b.lastRead = Date.now();
    const day = localDay();
    const days = this.stats.get('days');
    days[day] = days[day] || { seconds: 0, books: {} };
    days[day].seconds += seconds;
    days[day].books[id] = (days[day].books[id] || 0) + seconds;
    this.stats.save(); this.db.save();
  }
  getStats() {
    const days = this.stats.get('days');
    const list = Object.entries(days).sort((a, b) => a[0].localeCompare(b[0]));
    const { streak, today } = streakOf(days);
    const totals = {};
    for (const [, v] of list) for (const [id, s] of Object.entries(v.books)) totals[id] = (totals[id] || 0) + s;
    const top = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id, s]) => ({ book: this.books[id] && !this.books[id].missing ? this.publicBook(this.books[id]) : null, seconds: s })).filter((x) => x.book);
    const books = Object.values(this.books).filter((b) => !b.missing);
    const year = new Date().getFullYear();
    const dups = this.dups || this.groupDuplicates();
    const read = booksReadIn(Object.values(this.books), year, (id) => dups.groupOf.get(id)?.id || null);
    const goal = { year, count: read.count, target: readingGoal(this.settings.get('shelves')?.readingGoal), ids: read.ids.slice(0, 60) };
    return { days: Object.fromEntries(list.slice(-90)), streak, readToday: today, top, totalSeconds: list.reduce((a, [, v]) => a + v.seconds, 0), totalBooks: books.length, started: books.filter((b) => b.progress > 0).length, finished: books.filter((b) => isFinished(b)).length, goal };
  }
  search(query, { limit = 100 } = {}) {
    return searchBooks(Object.values(this.books).filter((b) => !b.missing), query, { limit, publicBook: (b) => this.publicBook(b) });
  }
  /** The text samples (the first pages of every book) in place of the desktop's full-text index. */
  async searchText(query, limit = 40) {
    const q = (query || '').toLowerCase().trim();
    if (!q) return [];
    const out = [];
    const pairs = await idb.entries('text');
    for (const [key, sample] of pairs) {
      const b = this.books[key];
      if (!b || b.missing || typeof sample !== 'string') continue;
      const idx = sample.toLowerCase().indexOf(q);
      if (idx >= 0) {
        out.push({ book: this.publicBook(b), excerpt: sample.slice(Math.max(0, idx - 80), idx + 120).replace(/\s+/g, ' ') });
        if (out.length >= limit) break;
      }
    }
    if (out.length < limit && [...this.sources.values()].some((s) => s.kind === 'server')) {
      const more = await callJson('search-text?q=' + encodeURIComponent(q)).catch(() => []);
      for (const m of more) { const b = this.books[m.id]; if (b && !b.missing && out.length < limit) out.push({ book: this.publicBook(b), excerpt: m.excerpt }); }
    }
    return out;
  }
  getBook(id) { const b = this.books[id]; return b ? this.publicBook(b) : null; }
  reindex(id) { const b = this.books[id]; if (b) { b.indexed = false; b.indexAttempts = 0; if (!this.queue.includes(id)) this.queue.push(id); this.pumpIndex(); } }
  reindexAll() { for (const b of Object.values(this.books)) { if (!b.missing) { b.indexed = false; b.indexAttempts = 0; if (!this.queue.includes(b.id)) this.queue.push(b.id); } } this.scanState = { active: true, done: 0, total: this.queue.length, phase: 'index', unavailable: [] }; this.pumpIndex(); }
  /** Everything written now (the checks wait for it before a reload). */
  flush() { return Promise.all([this.db.flush(), this.stats.flush(), this.settings.flush()]); }
}

export { PENDING_SHELF };
