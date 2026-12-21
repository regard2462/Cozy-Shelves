// A synthetic calibre library for the tests: metadata.db with the part of calibre's schema the app reads (books, authors,
// tags, series, languages, publishers, identifiers, comments, data, ratings and their link tables), the folders
// <Author>/<Title> (<id>)/ with one file per format, metadata.opf and cover.jpg. calibre itself is not needed.
//   node build/testlib/gen_calibre_lib.js <folder>       writes the library into <folder> (made new)
//   const { generate, BOOKS } = require('./gen_calibre_lib')   from a test
// The schema is copied from a library made by calibre 8.10 (the column names and types that matter for reading).
'use strict';
const fs = require('fs');
const path = require('path');

const SCHEMA = `
CREATE TABLE authors ( id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(name));
CREATE TABLE books ( id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL DEFAULT 'Unknown' COLLATE NOCASE, sort TEXT COLLATE NOCASE,
  timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP, pubdate TIMESTAMP DEFAULT CURRENT_TIMESTAMP, series_index REAL NOT NULL DEFAULT 1.0,
  author_sort TEXT COLLATE NOCASE, isbn TEXT DEFAULT '' COLLATE NOCASE, lccn TEXT DEFAULT '' COLLATE NOCASE, path TEXT NOT NULL DEFAULT '',
  flags INTEGER NOT NULL DEFAULT 1, uuid TEXT, has_cover BOOL DEFAULT 0, last_modified TIMESTAMP NOT NULL DEFAULT '2000-01-01 00:00:00+00:00');
CREATE TABLE books_authors_link ( id INTEGER PRIMARY KEY, book INTEGER NOT NULL, author INTEGER NOT NULL, UNIQUE(book, author));
CREATE TABLE books_languages_link ( id INTEGER PRIMARY KEY, book INTEGER NOT NULL, lang_code INTEGER NOT NULL, item_order INTEGER NOT NULL DEFAULT 0, UNIQUE(book, lang_code));
CREATE TABLE books_publishers_link ( id INTEGER PRIMARY KEY, book INTEGER NOT NULL, publisher INTEGER NOT NULL, UNIQUE(book));
CREATE TABLE books_ratings_link ( id INTEGER PRIMARY KEY, book INTEGER NOT NULL, rating INTEGER NOT NULL, UNIQUE(book, rating));
CREATE TABLE books_series_link ( id INTEGER PRIMARY KEY, book INTEGER NOT NULL, series INTEGER NOT NULL, UNIQUE(book));
CREATE TABLE books_tags_link ( id INTEGER PRIMARY KEY, book INTEGER NOT NULL, tag INTEGER NOT NULL, UNIQUE(book, tag));
CREATE TABLE comments ( id INTEGER PRIMARY KEY, book INTEGER NOT NULL, text TEXT NOT NULL COLLATE NOCASE, UNIQUE(book));
CREATE TABLE data ( id INTEGER PRIMARY KEY, book INTEGER NOT NULL, format TEXT NOT NULL COLLATE NOCASE, uncompressed_size INTEGER NOT NULL, name TEXT NOT NULL, UNIQUE(book, format));
CREATE TABLE identifiers ( id INTEGER PRIMARY KEY, book INTEGER NOT NULL, type TEXT NOT NULL DEFAULT 'isbn' COLLATE NOCASE, val TEXT NOT NULL COLLATE NOCASE, UNIQUE(book, type));
CREATE TABLE languages ( id INTEGER PRIMARY KEY, lang_code TEXT NOT NULL COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(lang_code));
CREATE TABLE publishers ( id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(name));
CREATE TABLE ratings ( id INTEGER PRIMARY KEY, rating INTEGER CHECK(rating > -1 AND rating < 11), link TEXT NOT NULL DEFAULT '', UNIQUE (rating));
CREATE TABLE series ( id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE (name));
CREATE TABLE custom_columns ( id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, name TEXT NOT NULL, datatype TEXT NOT NULL, mark_for_delete BOOL DEFAULT 0 NOT NULL,
  editable BOOL DEFAULT 1 NOT NULL, display TEXT DEFAULT '{}' NOT NULL, is_multiple BOOL DEFAULT 0 NOT NULL, normalized BOOL NOT NULL, UNIQUE(label));
CREATE TABLE preferences ( id INTEGER PRIMARY KEY, key TEXT NOT NULL, val TEXT NOT NULL, UNIQUE(key));
CREATE TABLE tags ( id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE (name));
`;

/** A 1x1 JPEG, the "cover". */
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

/**
 * The books: calibre's own number, the title, authors, tags in the order they were given, series, formats (the first
 * one has the content that tells the files apart), and what else the app reads. `missing`: listed in the database, the
 * file is not there.
 */
const BOOKS = [
  { id: 1, title: 'Der Zauberlehrling', authors: ['Anna Autorin'], tags: ['Fantasy', 'Klassiker'], series: 'Zauberreihe', index: 1, formats: ['epub', 'pdf', 'mobi'], cover: true, lang: 'deu', publisher: 'Nebelverlag', pubdate: '2001-05-04 00:00:00+00:00', isbn: '9783161484100', rating: 8, comments: '<div><p>Ein <b>Zauberer</b> lernt &amp; scheitert.</p><p>Zweiter Absatz.</p></div>' },
  { id: 2, title: 'Zauberei im Winter', authors: ['Anna Autorin'], tags: ['Fantasy'], series: 'Zauberreihe', index: 2, formats: ['azw3', 'pdf'], cover: true, lang: 'deu', publisher: 'Nebelverlag', pubdate: '2003-01-01 00:00:00+00:00' },
  { id: 3, title: 'Zauberdämmerung', authors: ['Anna Autorin'], tags: ['Fantasy'], series: 'Zauberreihe', index: 10, formats: ['epub'], cover: true, lang: 'deu', publisher: 'Nebelverlag', pubdate: '0101-01-01 00:00:00+00:00' },
  { id: 4, title: 'Kochen mit Kräutern', authors: ['Bert Koch'], tags: ['Kochen'], formats: ['epub'], cover: true, lang: 'deu', publisher: 'Pfannenpresse', pubdate: '2010-06-01 00:00:00+00:00' },
  { id: 5, title: 'Ohne Schlagwort', authors: ['Carl Carlson'], tags: [], formats: ['pdf'], cover: false, lang: 'eng' },
  { id: 6, title: 'Nur im alten Format', authors: ['Dora Dorn'], tags: ['Archiv'], formats: ['lit'], cover: false, lang: 'eng' },
  { id: 7, title: 'Zwei Federn', authors: ['Anna Autorin', 'Bert Koch'], tags: ['Fantasy', 'Kochen'], formats: ['mobi', 'txt'], cover: true, lang: 'deu' },
  { id: 8, title: 'Das fehlende Buch', authors: ['Eva Fehl'], tags: ['Fantasy'], formats: ['epub'], cover: true, lang: 'deu', missing: true },
  { id: 9, title: 'Another Tale', authors: ['Frank Frost'], tags: ['Klassiker'], formats: ['epub'], cover: true, lang: 'eng', publisher: 'Nebelverlag', pubdate: '1999-09-09 00:00:00+00:00' },
];

const clean = (s) => String(s).replace(/[<>:"/\\|?*]+/g, '_').slice(0, 40);
const upsert = (db, table, col, val, cache, extra = '') => {
  const k = table + '\u0000' + val;
  if (cache.has(k)) return cache.get(k);
  const r = db.prepare(`INSERT INTO ${table} (${col}) VALUES (?)`).run(val);
  cache.set(k, Number(r.lastInsertRowid));
  return Number(r.lastInsertRowid);
};

/** The folder of a book as calibre names it: "<Author>/<Title> (<id>)". */
const dirOf = (b) => `${clean(b.authors[0])}/${clean(b.title)} (${b.id})`;

/** The content of a format file: long enough to count as a book, different for every file. */
const contentOf = (b, ext) => Buffer.from(`${ext.toUpperCase()}-FILE ${b.id} ${b.title}\n` + `${b.title} - ${ext}\n`.repeat(60), 'utf8');

/**
 * Writes a library into `root` (made new). Returns { root, books } (the list as written).
 * @param opts.books  other books than BOOKS
 */
function generate(root, opts = {}) {
  const { DatabaseSync } = require('node:sqlite');
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(path.join(root, 'metadata.db'));
  db.exec(SCHEMA);
  const cache = new Map();
  const books = opts.books || BOOKS;
  for (const b of books) {
    const dir = dirOf(b);
    db.prepare('INSERT INTO books (id, title, sort, timestamp, pubdate, series_index, author_sort, isbn, path, uuid, has_cover, last_modified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(b.id, b.title, b.title, '2026-01-0' + (b.id % 9 + 1) + ' 10:00:00.000000+00:00', b.pubdate || '0101-01-01 00:00:00+00:00', b.index || 1, b.authors.join(' & '), '', dir, `00000000-0000-4000-8000-${String(b.id).padStart(12, '0')}`, b.cover ? 1 : 0, '2026-01-01 10:00:00.000000+00:00');
    for (const a of b.authors) db.prepare('INSERT INTO books_authors_link (book, author) VALUES (?, ?)').run(b.id, upsert(db, 'authors', 'name', a, cache));
    for (const t of b.tags) db.prepare('INSERT INTO books_tags_link (book, tag) VALUES (?, ?)').run(b.id, upsert(db, 'tags', 'name', t, cache));
    if (b.series) db.prepare('INSERT INTO books_series_link (book, series) VALUES (?, ?)').run(b.id, upsert(db, 'series', 'name', b.series, cache));
    if (b.lang) db.prepare('INSERT INTO books_languages_link (book, lang_code, item_order) VALUES (?, ?, 0)').run(b.id, upsert(db, 'languages', 'lang_code', b.lang, cache));
    if (b.publisher) db.prepare('INSERT INTO books_publishers_link (book, publisher) VALUES (?, ?)').run(b.id, upsert(db, 'publishers', 'name', b.publisher, cache));
    if (b.isbn) db.prepare("INSERT INTO identifiers (book, type, val) VALUES (?, 'isbn', ?)").run(b.id, b.isbn);
    if (b.comments) db.prepare('INSERT INTO comments (book, text) VALUES (?, ?)').run(b.id, b.comments);
    if (b.rating) { db.prepare('INSERT OR IGNORE INTO ratings (rating) VALUES (?)').run(b.rating); db.prepare('INSERT INTO books_ratings_link (book, rating) VALUES (?, (SELECT id FROM ratings WHERE rating = ?))').run(b.id, b.rating); }
    const name = `${clean(b.title)} - ${clean(b.authors[0])}`;
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    for (const f of b.formats) {
      const buf = contentOf(b, f);
      db.prepare('INSERT INTO data (book, format, uncompressed_size, name) VALUES (?, ?, ?, ?)').run(b.id, f.toUpperCase(), buf.length, name);
      if (!b.missing) fs.writeFileSync(path.join(root, dir, `${name}.${f}`), buf);
    }
    if (b.cover) fs.writeFileSync(path.join(root, dir, 'cover.jpg'), JPEG);
    fs.writeFileSync(path.join(root, dir, 'metadata.opf'), opfOf(b));
  }
  db.close();
  fs.mkdirSync(path.join(root, '.calnotes'), { recursive: true });
  fs.writeFileSync(path.join(root, 'metadata_db_prefs_backup.json'), '{}');
  return { root, books };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The metadata.opf calibre writes next to a book (the part the app reads when the database cannot be). */
function opfOf(b) {
  const meta = [
    `<dc:identifier opf:scheme="calibre" id="calibre_id">${b.id}</dc:identifier>`,
    `<dc:title>${esc(b.title)}</dc:title>`,
    ...b.authors.map((a) => `<dc:creator opf:role="aut">${esc(a)}</dc:creator>`),
    b.pubdate ? `<dc:date>${b.pubdate.replace(' ', 'T')}</dc:date>` : '',
    b.comments ? `<dc:description>${esc(b.comments)}</dc:description>` : '',
    b.publisher ? `<dc:publisher>${esc(b.publisher)}</dc:publisher>` : '',
    b.isbn ? `<dc:identifier opf:scheme="ISBN">${b.isbn}</dc:identifier>` : '',
    b.lang ? `<dc:language>${b.lang}</dc:language>` : '',
    ...b.tags.map((t) => `<dc:subject>${esc(t)}</dc:subject>`),
    b.series ? `<meta name="calibre:series" content="${esc(b.series)}"/><meta name="calibre:series_index" content="${b.index || 1}"/>` : '',
    b.rating ? `<meta name="calibre:rating" content="${b.rating}"/>` : '',
  ].filter(Boolean).join('\n    ');
  return `<?xml version='1.0' encoding='utf-8'?>\n<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">\n  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">\n    ${meta}\n  </metadata>\n</package>\n`;
}

module.exports = { generate, BOOKS, dirOf, contentOf, JPEG, SCHEMA };

if (require.main === module) {
  const root = process.argv[2];
  if (!root) { console.error('usage: node build/testlib/gen_calibre_lib.js <folder>'); process.exit(2); }
  const r = generate(path.resolve(root));
  console.log(`calibre test library: ${r.books.length} books in ${r.root}`);
}
