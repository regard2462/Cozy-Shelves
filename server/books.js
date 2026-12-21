// The books folders of the self-hosted server: the listing the page builds its shelves from, and the way from an address
// back to a file. The folders are only ever read. The rules what counts as a book are those of the desktop app
// (electron/library/shelving.js); a calibre library is read from its database (electron/library/calibre.js) and brings
// titles, series, tags, stars and covers along.
const fsp = require('fs').promises;
const path = require('path');
const { MAX_DEPTH, IGNORE_DIRS, skipDir, isBookFile, BOOK_EXT, extName } = require('../electron/library/shelving');
const { pool } = require('../electron/library/scale');
const Cal = require('../electron/library/calibre');

const PAGE_RE = /\.(html?|xhtml|mht|mhtml)$/i;
const slash = (p) => p.split(path.sep).join('/');

class Folder {
  /** @param o { key, name, path, mode: 'structured' | 'auto', calibreBy, calibreRead } */
  constructor(o) { Object.assign(this, { mode: 'structured' }, o); this.cached = null; this.running = null; }
  info() { return { key: this.key, name: this.name, mode: this.mode }; }

  /** { files: [{ relPath, name, size, mtime, cal? }] }, null when the folder cannot be read; asked for twice, read once. */
  list(maxAge = 10000) {
    if (this.cached && Date.now() - this.cached.at < maxAge) return Promise.resolve(this.cached.data);
    this.running ||= this.#read().then((data) => { this.cached = data ? { at: Date.now(), data } : null; return data; }).finally(() => { this.running = null; });
    return this.running;
  }
  async #read() {
    const calibres = [], names = [];
    if (Cal.detectCalibre(this.path)) calibres.push(this.path);
    else if (!(await this.#walk(this.path, 0, names, calibres))) return null;
    const files = (await pool(names, 32, async (p) => {
      try {
        const st = await fsp.stat(p), relPath = slash(path.relative(this.path, p)), name = path.basename(p);
        return isBookFile(name, st.size, relPath) ? { relPath, name, size: st.size, mtime: Math.round(st.mtimeMs) } : null;
      } catch { return null; }
    })).filter(Boolean);
    for (const root of calibres) files.push(...await this.#calibre(root));
    return { files };
  }
  async #walk(dir, depth, out, calibres) {
    if (depth > MAX_DEPTH) return true;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return false; }
    const pages = new Set(entries.filter((e) => e.isFile() && PAGE_RE.test(e.name)).map((e) => e.name.replace(/\.[^.]+$/, '').toLowerCase()));
    for (const e of entries) {
      if (e.name.startsWith('.') || IGNORE_DIRS.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skipDir(e.name, pages)) continue;
        if (Cal.detectCalibre(p)) calibres.push(p); else await this.#walk(p, depth + 1, out, calibres);
      } else if (e.isFile()) out.push(p);
    }
    return true;
  }
  /** The books of a calibre library in the shape of the listing, `cal` holds what calibre knows. */
  async #calibre(root) {
    // DOCX and RTF stay with the desktop app, and nothing is converted here
    const data = await Cal.readCalibreRetry(root, { readable: new Set([...BOOK_EXT].filter((x) => !/docx|rtf/.test(x))) });
    const { places } = Cal.shelvesFor(data, this.calibreBy);
    const readCol = Cal.readColumn(data.columns, this.calibreRead);
    const rel = (p) => slash(path.relative(this.path, p));
    return data.books.map((e, i) => {
      const cal = { id: e.calibreId, lib: rel(root), ...places[i], uuid: e.uuid, added: e.added || null, rating: e.rating || 0, tags: e.tags.slice(0, 30), alternates: e.alternates.slice(0, 12),
        description: Cal.descriptionOf(e.comments).slice(0, 2000), cover: e.coverKey ? rel(path.join(root, e.dir, Cal.COVER_FILE)) : null, coverKey: e.coverKey,
        meta: { title: e.title, author: Cal.authorOf(e), language: e.languages[0] || null, series: e.series, seriesIndex: e.seriesIndex, publisher: e.publisher, year: e.year, isbn: e.isbn } };
      if (readCol) cal.read = Cal.readState(e, readCol);
      return { relPath: rel(e.file), name: path.basename(e.file), size: e.size, mtime: Math.round(e.mtime), cal };
    });
  }
  /** The file behind a relative path, null when it is outside the folder (also through a link) or no book. */
  async resolve(relPath) {
    const parts = String(relPath).split('/');
    if (!relPath || parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.') || p.includes('\0') || p.includes('\\'))) return null;
    const name = parts[parts.length - 1];
    if (!BOOK_EXT.has(extName(name)) && name.toLowerCase() !== Cal.COVER_FILE) return null;
    try {
      const [root, file] = await Promise.all([fsp.realpath(this.path), fsp.realpath(path.join(this.path, ...parts))]);
      if (!file.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) return null;
      const st = await fsp.stat(file);
      return st.isFile() ? { file, size: st.size, mtime: Math.round(st.mtimeMs) } : null;
    } catch { return null; }
  }
}

/**
 * COZY_BOOKS: one folder, or several separated by ';' (or the system's path separator), each "path", "Name=path" and
 * with "?auto", "?calibre=authors", "?read=#gelesen" at its end. The name is what the shelves and ids hang on.
 */
function parseFolders(text) {
  const out = [], used = new Set();
  const split = /;/.test(text) || path.delimiter === ';' ? ';' : path.delimiter;
  for (const part of String(text || '').split(split).map((s) => s.trim()).filter(Boolean)) {
    const m = /^(?:([^=/\\?]+)=)?([^?]*)(?:\?(.*))?$/.exec(part);
    if (!m || !m[2]) continue;
    const opts = Object.fromEntries((m[3] || '').split('&').filter(Boolean).map((s) => { const i = s.indexOf('='); return i < 0 ? [s, true] : [s.slice(0, i), s.slice(i + 1)]; }));
    const dir = path.resolve(m[2]), name = (m[1] || path.basename(dir) || 'Bücher').trim();
    let key = name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'books';
    for (let i = 2, k = key; used.has(key); i++) key = `${k}-${i}`;
    used.add(key);
    out.push(new Folder({ key, name, path: dir, mode: opts.auto ? 'auto' : 'structured', calibreBy: opts.calibre, calibreRead: opts.read }));
  }
  return out;
}
module.exports = { Folder, parseFolders };
