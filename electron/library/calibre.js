// A calibre library as a books folder (read only). calibre keeps its books in <root>/<Author>/<Title> (<id>)/ with one
// file per format, metadata.opf and cover.jpg, and everything it knows in <root>/metadata.db (SQLite). The plain folder
// scan would make departments out of authors and show a book once per format; here the library is read from the
// database instead: one entry per calibre book, one format chosen (EPUB, AZW3, MOBI, PDF, then the rest), the others
// kept as alternates.
//   detectCalibre(root)        is this folder a calibre library?
//   readCalibre(root, opts)    → { source: 'db' | 'opf', books: [entry] }   (never writes, never needs calibre itself)
//   departmentOf(entry, by)    → { name, nameEn, key } for the group the user chose (tags, authors, series, publisher, language, rating,
//                              the author's first letter, or a column the user made in calibre: '#genre')
//   findLibraries()            the libraries the installed calibre knows (its own settings, read only)
//   showLink(root, id)         the link that shows a book in calibre
//   stableId(root, calibreId)  the library id of a calibre book: the same across calibre renaming its folders
// metadata.db is opened read only (node:sqlite, as electron/search/fulltext-db.js): a running calibre is not disturbed.
// When the database is locked or unreadable the books come from the metadata.opf files next to them.
// calibre itself is not part of the app and not needed for any of this.
'use strict';
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const X = require('../catalog/xml');
const { normalizeLanguage } = require('./language');
const { pool } = require('./scale');

/** What the user may choose as the departments of a calibre folder. The first one is the default. */
const GROUPS = ['tags', 'authors', 'series', 'publisher', 'language', 'rating', 'letter'];
/** Columns the user made in calibre that can be departments: text, a fixed choice, a series, stars, yes or no. */
const GROUP_TYPES = new Set(['text', 'enumeration', 'series', 'rating', 'bool']);
/** A yes/no or date column that says a book was read. */
const READ_NAME = /^(read|gelesen|finished|completed|beendet|date_?read|read_?date|gelesen_?am|lesedatum)$/i;
const isGroup = (by) => GROUPS.includes(by) || /^#[\w-]+$/.test(String(by || ''));
/** Formats in the order a copy is chosen (the file extension in lower case); then every other one the app reads. */
const PREFERRED = ['epub', 'azw3', 'mobi', 'pdf'];
/** Files of calibre's own that are never books. */
const NEVER_BOOKS = new Set(['metadata.opf', 'cover.jpg', 'metadata_db_prefs_backup.json', 'full-text-search.db', 'notes.db']);
const DB_FILE = 'metadata.db';
const COVER_FILE = 'cover.jpg';
const MIN_FILE_SIZE = 512;

const ID_SUFFIX = /\((\d+)\)\s*$/;

/** The folder of a book as calibre names it: "<Author>/<Title> (<id>)" below the root, one level each. */
function bookDirs(root) {
  const out = [];
  let authors;
  try { authors = fs.readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const a of authors) {
    if (!a.isDirectory() || a.name.startsWith('.')) continue;
    let titles;
    try { titles = fs.readdirSync(path.join(root, a.name), { withFileTypes: true }); } catch { continue; }
    for (const t of titles) if (t.isDirectory() && ID_SUFFIX.test(t.name)) out.push(path.join(a.name, t.name));
  }
  return out;
}

/**
 * metadata.db in the root and the typical layout: at least one "<Author>/<Title> (<id>)" folder (or an empty library
 * that calibre has just made). The check is cheap enough to run on every scan.
 */
function detectCalibre(root) {
  try {
    const db = path.join(root, DB_FILE);
    const st = fs.statSync(db);
    if (!st.isFile() || st.size < 4096) return false;
    // the first bytes of an SQLite file: a stray "metadata.db" of something else is no calibre library
    const fd = fs.openSync(db, 'r');
    try { const b = Buffer.alloc(16); fs.readSync(fd, b, 0, 16, 0); if (b.toString('latin1') !== 'SQLite format 3\u0000') return false; } finally { fs.closeSync(fd); }
    let authors;
    try { authors = fs.readdirSync(root, { withFileTypes: true }); } catch { return false; }
    let seenDir = false;
    for (const a of authors) {
      if (!a.isDirectory() || a.name.startsWith('.')) continue;
      seenDir = true;
      let titles;
      try { titles = fs.readdirSync(path.join(root, a.name), { withFileTypes: true }); } catch { continue; }
      if (titles.some((t) => t.isDirectory() && ID_SUFFIX.test(t.name))) return true;
    }
    return !seenDir;   // a library without a single book
  } catch { return false; }
}

// ---------------------------------------------------------------- the database --
const first = (v) => (Array.isArray(v) && v.length ? v[0] : null);
function push(map, key, val) { const a = map.get(key); if (a) a.push(val); else map.set(key, [val]); }

/** The year of a calibre date ("2021-05-04 00:00:00+00:00"); calibre's "no date" is the year 101 (0101-01-01). */
function yearOf(s) {
  const m = /^(\d{4})-/.exec(String(s || ''));
  const y = m ? Number(m[1]) : 0;
  return y >= 1000 && y <= new Date().getFullYear() + 1 ? y : null;
}

/** Rows of metadata.db → plain entries (without the file system part). Throws when the database cannot be read. */
function readDb(root) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(root, DB_FILE), { readOnly: true });
  try {
    const all = (sql) => db.prepare(sql).all();
    const books = all('SELECT id, title, sort, author_sort, timestamp, pubdate, series_index, path, uuid, has_cover, last_modified, isbn FROM books ORDER BY id');
    const authors = new Map(), tags = new Map(), langs = new Map(), idents = new Map(), comments = new Map(), formats = new Map();
    const series = new Map(), publishers = new Map(), ratings = new Map();
    for (const r of all('SELECT l.book AS book, a.name AS name FROM books_authors_link l JOIN authors a ON a.id = l.author ORDER BY l.id')) push(authors, r.book, r.name);
    // the tags in the order calibre stored them: the first one a person gave is the first one here
    for (const r of all('SELECT l.book AS book, t.name AS name FROM books_tags_link l JOIN tags t ON t.id = l.tag ORDER BY l.id')) push(tags, r.book, r.name);
    for (const r of all('SELECT l.book AS book, g.lang_code AS code FROM books_languages_link l JOIN languages g ON g.id = l.lang_code ORDER BY l.item_order, l.id')) push(langs, r.book, r.code);
    for (const r of all('SELECT l.book AS book, s.name AS name FROM books_series_link l JOIN series s ON s.id = l.series')) series.set(r.book, r.name);
    for (const r of all('SELECT l.book AS book, p.name AS name FROM books_publishers_link l JOIN publishers p ON p.id = l.publisher')) publishers.set(r.book, r.name);
    for (const r of all('SELECT book, type, val FROM identifiers')) { const o = idents.get(r.book) || {}; o[String(r.type).toLowerCase()] = r.val; idents.set(r.book, o); }
    for (const r of all('SELECT book, text FROM comments')) comments.set(r.book, r.text);
    for (const r of all('SELECT book, format, name, uncompressed_size AS size FROM data ORDER BY id')) push(formats, r.book, { format: String(r.format).toLowerCase(), name: r.name, size: r.size });
    try { for (const r of all('SELECT l.book AS book, r.rating AS rating FROM books_ratings_link l JOIN ratings r ON r.id = l.rating')) ratings.set(r.book, r.rating); } catch { /* an older schema */ }
    const extra = readColumns(all);
    const rows = books.map((b) => ({
      columns: extra.values.get(b.id) || {},
      calibreId: b.id, uuid: b.uuid || null, title: b.title, authors: authors.get(b.id) || [], authorSort: b.author_sort || '',
      series: series.get(b.id) || null, seriesIndex: series.has(b.id) && Number.isFinite(+b.series_index) ? +b.series_index : null,
      tags: tags.get(b.id) || [], languages: langs.get(b.id) || [], publisher: publishers.get(b.id) || null, year: yearOf(b.pubdate),
      identifiers: idents.get(b.id) || {}, isbn: (idents.get(b.id) || {}).isbn || b.isbn || null, comments: comments.get(b.id) || '',
      rating: ratings.get(b.id) || 0, added: Date.parse(String(b.timestamp || '').replace(' ', 'T')) || 0, dir: String(b.path || '').replace(/\//g, path.sep), hasCover: !!b.has_cover, modified: b.last_modified || '',
      formats: formats.get(b.id) || [],
    }));
    rows.columns = extra.columns;
    rows.nested = extra.nested;
    return rows;
  } finally { try { db.close(); } catch { /* closed */ } }
}

/**
 * The columns the user made in calibre ("Eigene Spalten"), and which fields calibre shows as a tree ("Belletristik.Krimi").
 * @returns { columns: [{ key: '#genre', name, type, multiple }], values: Map(book → { '#genre': value or [values] }), nested: Set }
 */
function readColumns(all) {
  const columns = [], values = new Map();
  let nested = new Set();
  let list = [];
  try { list = all('SELECT id, label, name, datatype, is_multiple, normalized FROM custom_columns WHERE mark_for_delete = 0'); } catch { /* none, or an older schema */ }
  for (const c of list) {
    if (!GROUP_TYPES.has(c.datatype) && c.datatype !== 'datetime') continue;
    const n = Number(c.id), key = '#' + c.label;
    let rows;
    try {
      rows = c.normalized
        ? all(`SELECT l.book AS book, v.value AS value FROM books_custom_column_${n}_link l JOIN custom_column_${n} v ON v.id = l.value ORDER BY l.id`)
        : all(`SELECT book, value FROM custom_column_${n}`);
    } catch { continue; }
    columns.push({ key, name: c.name || c.label, type: c.datatype, multiple: !!c.is_multiple });
    for (const r of rows) {
      const o = values.get(r.book) || {};
      if (c.is_multiple) (o[key] ||= []).push(r.value); else o[key] = r.value;
      values.set(r.book, o);
    }
  }
  try { nested = new Set(JSON.parse(all("SELECT val FROM preferences WHERE key = 'categories_using_hierarchy'")[0].val)); } catch { /* not set */ }
  return { columns, values, nested };
}

// ---------------------------------------------------------------- the OPF fallback --
/** The books from the metadata.opf files (the database was locked or damaged): same entries, as far as the OPF knows them. */
function readOpfs(root) {
  const out = [];
  for (const dir of bookDirs(root)) {
    const idMatch = ID_SUFFIX.exec(dir);
    let opf;
    try { opf = X.parseXml(fs.readFileSync(path.join(root, dir, 'metadata.opf'), 'utf8')); } catch { opf = null; }
    const meta = opf ? X.findAll(opf, 'metadata')[0] : null;
    const e = { calibreId: Number(idMatch[1]), uuid: null, title: '', authors: [], authorSort: '', series: null, seriesIndex: null, tags: [], languages: [], publisher: null, year: null, identifiers: {}, isbn: null, comments: '', rating: 0, added: 0, dir, hasCover: false, modified: '', formats: null };
    if (meta) {
      const kids = X.children(meta);
      for (const k of kids) {
        const v = X.text(k).trim();
        if (k.local === 'title') e.title = v;
        else if (k.local === 'creator' && v) e.authors.push(v);
        else if (k.local === 'subject' && v) e.tags.push(v);
        else if (k.local === 'language' && v) e.languages.push(v);
        else if (k.local === 'publisher') e.publisher = v || null;
        else if (k.local === 'date') e.year = yearOf(v);
        else if (k.local === 'description') e.comments = v;
        else if (k.local === 'identifier') {
          const scheme = String(X.attr(k, 'opf:scheme') || X.attr(k, 'scheme') || '').toLowerCase();
          if (scheme === 'calibre' && !e.uuid) e.uuid = v;
          else if (scheme && scheme !== 'uuid') e.identifiers[scheme] = v;
        } else if (k.local === 'meta') {
          const n = X.attr(k, 'name'), c = X.attr(k, 'content');
          if (n === 'calibre:series') e.series = c || null;
          else if (n === 'calibre:series_index') e.seriesIndex = Number.isFinite(+c) ? +c : null;
          else if (n === 'calibre:rating') e.rating = Math.round(+c) || 0;
          else if (n === 'calibre:timestamp') { e.modified = c || ''; e.added = Date.parse(c) || 0; }
        }
      }
      e.isbn = e.identifiers.isbn || null;
    }
    if (!e.title) e.title = dir.split(path.sep).pop().replace(ID_SUFFIX, '').trim();
    out.push(e);
  }
  return out.sort((a, b) => a.calibreId - b.calibreId);
}

// ---------------------------------------------------------------- files and formats --
/**
 * The format a book is shown in: EPUB, AZW3, MOBI, PDF, then the other formats the app reads (`readable`, extensions
 * with the dot), then those `convertible` through calibre (only when it is installed). `files` have { ext, size }.
 * @returns { file, convert } or null
 */
function pickFormat(files, { readable = new Set(), convertible = new Set() } = {}) {
  const by = (ext) => files.find((f) => f.ext === ext);
  for (const ext of PREFERRED) { const f = by(ext); if (f) return { file: f, convert: false }; }
  for (const f of files) if (readable.has('.' + f.ext)) return { file: f, convert: false };
  for (const f of files) if (convertible.has('.' + f.ext)) return { file: f, convert: true };
  return null;
}

/** The files of a calibre book folder that exist, with the format as the extension says. */
async function filesOf(root, e) {
  const dir = path.join(root, e.dir);
  let names;
  try { names = await fsp.readdir(dir); } catch { return []; }
  const listed = e.formats && e.formats.length ? new Map(e.formats.map((f) => [`${f.name}.${f.format}`.toLowerCase(), f])) : null;
  const out = [];
  for (const n of names) {
    const low = n.toLowerCase();
    if (NEVER_BOOKS.has(low) || low.startsWith('.')) continue;
    const ext = path.extname(low).slice(1);
    if (!ext) continue;
    // with the database: only what it lists (a stray file in the folder is no format); with the OPF: whatever has an extension
    if (listed && !listed.has(low)) continue;
    let st;
    try { st = await fsp.stat(path.join(dir, n)); } catch { continue; }
    if (!st.isFile() || st.size < MIN_FILE_SIZE) continue;
    out.push({ ext, name: n, file: path.join(dir, n), size: st.size, mtime: st.mtimeMs });
  }
  return out;
}

/**
 * Every book of a calibre library, with its chosen file.
 * @param opts.readable    Set of extensions (with the dot) the app reads itself
 * @param opts.convertible Set of extensions calibre can convert, when it is installed (a book that only has these is listed)
 * @param opts.forceOpf    read the OPF files and leave the database alone (tests)
 * @returns { source, books: [entry] } with entry = the row of the database plus { dir, file, ext, size, mtime, convert, alternates: [ext], coverFile, coverKey }
 */
async function readCalibre(root, opts = {}) {
  let rows, source = 'db';
  try {
    if (opts.forceOpf) throw new Error('opf');
    rows = opts.rows || readDb(root);
  } catch (e) {
    if (e.message !== 'opf') console.warn('[calibre] metadata.db not readable, using metadata.opf:', e.message);
    rows = readOpfs(root);
    source = 'opf';
  }
  // the folders of thousands of books, a dozen at a time and without holding up the main process
  const books = await pool(rows, 12, async (e) => {
    const files = await filesOf(root, e);
    const pick = pickFormat(files, opts);
    if (!pick) return null;
    const cover = path.join(root, e.dir, COVER_FILE);
    let coverKey = null;
    if (e.hasCover || source === 'opf') {
      try { const st = await fsp.stat(cover); if (st.isFile() && st.size > 0) coverKey = `${st.size}:${Math.round(st.mtimeMs)}`; } catch { /* no cover */ }
    }
    return { ...e, file: pick.file.file, ext: pick.file.ext, size: pick.file.size, mtime: pick.file.mtime, convert: pick.convert, alternates: files.filter((f) => f !== pick.file).map((f) => f.ext), files: files.map((f) => f.file), coverFile: coverKey ? cover : null, coverKey };
  });
  return { source, books: books.filter(Boolean), columns: rows.columns || [], nested: rows.nested || new Set() };
}

/**
 * readCalibre for the scanner: while calibre writes (a lock, a journal next to the database) the database is asked a few
 * times before the OPF files are taken, so a book list does not flicker between the two sources.
 */
async function readCalibreRetry(root, opts = {}, { tries = 4, waitMs = 500 } = {}) {
  let rows = null;
  if (!opts.forceOpf) {
    for (let i = 0; i < tries && !rows; i++) {
      try { rows = readDb(root); } catch (e) { if (i === tries - 1) console.warn('[calibre] metadata.db not readable:', e.message); else await new Promise((r) => setTimeout(r, waitMs)); }
    }
  }
  return readCalibre(root, { ...opts, rows: rows || undefined, forceOpf: !rows });
}

// ---------------------------------------------------------------- departments --
const LABELS = {
  tags: ['Ohne Schlagwort', 'Untagged'], authors: ['Ohne Autor', 'No author'], series: ['Ohne Reihe', 'No series'],
  publisher: ['Ohne Verlag', 'No publisher'], language: ['Sprache unbekannt', 'Unknown language'],
  rating: ['Ohne Bewertung', 'Not rated'], letter: ['Ohne Autor', 'No author'], column: ['Ohne Angabe', 'Not set'],
};
/** The language as a name in German and English ("de" → Deutsch, German). */
function languageNames(code) {
  const c = normalizeLanguage(code) || String(code || '').toLowerCase();
  const one = (loc) => { try { return new Intl.DisplayNames([loc], { type: 'language' }).of(c) || c; } catch { return c; } };
  return [one('de'), one('en')];
}
/** The sort key of "nothing to group by": folder departments named like a leftover folder go to the end (classify.js isLeftoverFolder). */
const LAST_KEY = 'Verschiedenes';
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** calibre's stars (0 to 10, two per star) as a department; the best rated ones come first. */
function starsOf(rating) {
  const n = Math.round(Number(rating) || 0) / 2;
  if (!(n > 0)) return null;
  const one = n === 1, text = String(n);
  return { name: `${text.replace('.', ',')} ${one ? 'Stern' : 'Sterne'}`, nameEn: `${text} ${one ? 'star' : 'stars'}`, key: `${9 - Math.floor(n)}${n % 1 ? 'a' : 'b'}` };
}
/** The letter an author is filed under ("Böll, Heinrich" → B); everything that is no letter together under "#". */
function letterOf(e) {
  const author = clean(first(e.authors));
  if (!author || /^(unknown|unbekannt)$/i.test(author)) return '';
  const sort = clean(e.authorSort) || author.split(' ').pop();
  const c = sort.normalize('NFD').replace(/^[^\p{L}\p{N}]+/u, '').charAt(0).toUpperCase();
  return /\p{L}/u.test(c) ? c : '#';
}

/**
 * The department a book stands in when the folder is grouped by `by`: { name, nameEn, key, untagged }.
 * `key` is what the departments are sorted by; a book without the field goes to a department that is sorted last.
 */
function departmentOf(e, by = 'tags', { nested = null, columns = null } = {}) {
  const g = isGroup(by) ? by : GROUPS[0];
  let name = '', nameEn = '', key = '', shelf = null;
  // a field calibre shows as a tree: "Belletristik.Krimi.Skandinavien" is the department and its shelf
  const tree = (v) => {
    const s = clean(v);
    if (!nested?.has(g) || !s.includes('.')) return s;
    const [top, ...rest] = s.split('.').map(clean).filter(Boolean);
    shelf = rest.join(' › ') || null;
    return top || s;
  };
  if (g[0] === '#') {
    const type = columns?.find((c) => c.key === g)?.type, v = e.columns?.[g], one = Array.isArray(v) ? v[0] : v;
    if (type === 'rating') { const st = starsOf(one); if (st) ({ name, nameEn, key } = st); }
    else if (type === 'bool') { if (one != null) { name = one ? 'Ja' : 'Nein'; nameEn = one ? 'Yes' : 'No'; } }
    else name = nameEn = tree(one ?? '');
  } else if (g === 'rating') { const st = starsOf(e.rating); if (st) ({ name, nameEn, key } = st); }
  else if (g === 'letter') name = nameEn = letterOf(e);
  else if (g === 'tags') name = nameEn = tree(first(e.tags));
  else if (g === 'authors') name = nameEn = clean(first(e.authors));
  else if (g === 'series') name = nameEn = clean(e.series);
  else if (g === 'publisher') name = nameEn = clean(e.publisher);
  else if (g === 'language') { const l = first(e.languages); if (l) [name, nameEn] = languageNames(l); }
  if (name) return { name, nameEn: nameEn || name, key: key || name, shelf, untagged: false, group: g };
  const none = LABELS[g] || LABELS.column;
  return { name: none[0], nameEn: none[1], shelf: null, key: LAST_KEY, untagged: true, group: g };
}
/** The id of a department by its name: a "folder:" department like the ones of the user's own folders (classify.js folderDepartmentId), but digits at the start stay ("20th Century"). */
const departmentId = (name, untagged = false) => 'folder:' + (untagged ? '\u0000untagged' : clean(name).toLowerCase());

// ---------------------------------------------------------------- read or not --
/** The column that says a book was read: the one the user chose, else a yes/no or date column with such a name. */
function readColumn(columns, choice) {
  if (choice === 'none') return null;
  const fits = (columns || []).filter((c) => c.type === 'bool' || c.type === 'datetime');
  return fits.find((c) => c.key === choice) || (choice ? null : fits.find((c) => READ_NAME.test(c.key.slice(1)) || READ_NAME.test(clean(c.name))) || null);
}
/** What the column says of a book: { read: true or false, at: the day in ms or 0 }. An empty field is "not read". */
function readState(e, column) {
  const v = e.columns?.[column.key];
  if (column.type === 'bool') return { read: !!v, at: 0 };
  const at = yearOf(v) ? Date.parse(String(v).replace(' ', 'T')) || 0 : 0;
  return { read: at > 0, at };
}

// ---------------------------------------------------------------- the user's calibre --
/** Where calibre keeps its own settings (CALIBRE_CONFIG_DIRECTORY wins, as in calibre). */
function configDirs(env = process.env, platform = process.platform, home = os.homedir()) {
  const dirs = [env.CALIBRE_CONFIG_DIRECTORY];
  if (platform === 'win32') dirs.push(env.APPDATA && path.join(env.APPDATA, 'calibre'));
  else if (platform === 'darwin') dirs.push(path.join(home, 'Library', 'Preferences', 'calibre'));
  else dirs.push(path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'calibre'), path.join(home, '.var', 'app', 'com.calibre_ebook.calibre', 'config', 'calibre'));
  return dirs.filter(Boolean);
}
/** The libraries the installed calibre knows: the current one first, then those it had open before. Only existing ones. */
function findLibraries(dirs = configDirs()) {
  const found = [];
  const read = (dir, name) => { try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { return null; } };
  for (const dir of dirs) {
    const cur = read(dir, 'global.py.json')?.library_path;
    if (typeof cur === 'string') found.push(cur);
    const used = read(dir, 'gui.json')?.library_usage_stats;
    if (used && typeof used === 'object') found.push(...Object.keys(used).sort((a, b) => (used[b] || 0) - (used[a] || 0)));
  }
  const seen = new Set(), out = [];
  for (const p of found) {
    const full = path.normalize(p).replace(/[\\/]+$/, ''), k = full.toLowerCase();
    if (!path.isAbsolute(full) || seen.has(k)) continue;
    seen.add(k);
    if (detectCalibre(full)) out.push(full);
  }
  return out.slice(0, 12);
}
/** calibre://show-book: calibre comes to the front with the book selected. The library's name goes in hex, any character is safe. */
const showLink = (root, id) => `calibre://show-book/_hex_-${Buffer.from(path.basename(path.normalize(root)).replace(/ /g, '_'), 'utf8').toString('hex')}/${Number(id)}`;

// ---------------------------------------------------------------- ids and text --
/** The library id of a calibre book: the folder and calibre's own id, so that a renamed book folder or another format keeps it. */
function stableId(root, calibreId) {
  return crypto.createHash('sha1').update('calibre:' + path.normalize(root).toLowerCase() + ':' + calibreId).digest('hex').slice(0, 16);
}
/**
 * calibre's comments are HTML: the text the way the app reads other descriptions (feeds/common.js htmlToText). The common case (tags
 * and the basic entities) is done here, a page full of named entities ("&uuml;") goes through the DOM: a library of thousands of books
 * must not start a DOM for every one of them.
 */
function descriptionOf(html) {
  if (!html) return '';
  const s = String(html);
  if (!/[<&]/.test(s)) return clean(s);
  const plain = s.replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)\b[^>]*>/gi, ' ').replace(/<[^>]+>/g, '');
  const named = plain.match(/&[a-z][a-z0-9]*;/gi) || [];
  if (named.every((e) => /^&(amp|lt|gt|quot|apos|nbsp);$/i.test(e))) return clean(X.decodeEntities(plain));
  try { return require('../feeds/common').htmlToText(s); } catch { return clean(plain); }
}
/** The authors the way the shelves write them: "A & B". */
const authorOf = (e) => e.authors.map(clean).filter(Boolean).join(' & ');

/**
 * Where every book of a library stands when the folder is grouped by `wanted` (a column that is gone in calibre, or not
 * there in the OPF files: the default until it is back). A series is a shelf of its own where at least two of its books
 * stand in the same department. Shared by the desktop's scanner and the self-hosted server.
 * @returns { by, places: [{ departmentId, department, departmentEn, departmentKey, shelf, shelfKind }] }
 */
function shelvesFor(data, wanted) {
  const by = isGroup(wanted) && (wanted[0] !== '#' || data.columns.some((c) => c.key === wanted)) ? wanted : GROUPS[0];
  const deps = data.books.map((e) => departmentOf(e, by, data));
  const seriesKey = (dep, e) => dep.name.toLowerCase() + '\u0000' + e.series.toLowerCase();
  const inSeries = new Map();
  data.books.forEach((e, i) => { if (e.series) { const k = seriesKey(deps[i], e); inSeries.set(k, (inSeries.get(k) || 0) + 1); } });
  return { by, places: data.books.map((e, i) => {
    const dep = deps[i];
    // the branch of a tag tree is the shelf, else the series
    const inOwn = by !== 'series' && !dep.shelf && e.series && inSeries.get(seriesKey(dep, e)) >= 2;
    return { departmentId: departmentId(dep.name, dep.untagged), department: dep.name, departmentEn: dep.nameEn, departmentKey: dep.key, shelf: dep.shelf || (inOwn ? e.series : null),
      // inside a series the volumes stand in their order, whatever order the shelves use otherwise (shelf-arrange.js)
      shelfKind: e.series && (inOwn || by === 'series') ? 'series' : null };
  }) };
}

module.exports = { shelvesFor, isGroup, readColumn, readState, configDirs, findLibraries, showLink, GROUP_TYPES, GROUPS, PREFERRED, NEVER_BOOKS, DB_FILE, COVER_FILE, detectCalibre, readCalibre, readCalibreRetry, readDb, readOpfs, pickFormat, departmentOf, departmentId, stableId, descriptionOf, authorOf, languageNames, bookDirs, yearOf };
