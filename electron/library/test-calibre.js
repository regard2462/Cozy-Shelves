// Tests for calibre support: a calibre library as a books folder (detection, reading metadata.db read only, the OPF
// fallback, one entry per book with one chosen format, departments from calibre, the cover, renamed folders), and the
// formats the app cannot read, opened through an installed calibre (a fake ebook-convert stands in for it).
// Plain Node, no Electron, no network, no real calibre.  Run:  node electron/library/test-calibre.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
// Node 22 announces node:sqlite as experimental on every run (Electron's Node does not): keep the output clean
const origEmit = process.emit;
process.emit = function (name, data, ...rest) { return name === 'warning' && data && data.name === 'ExperimentalWarning' ? false : origEmit.call(process, name, data, ...rest); };

const Cal = require('./calibre');
const { Library } = require('./library');
const { findEbookConvert, CONVERTIBLE, Converter, standardDirs } = require('./calibre-tools');
const { generate, BOOKS, dirOf } = require('../../build/testlib/gen_calibre_lib');
const { computeDepartments } = require('./shelving');
const { sortIds } = require('./shelf-order');

let passed = 0, failed = 0;
const queue = [];
/** The tests run one after the other (some change global timers). */
function test(name, fn) { queue.push([name, fn]); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cozy-calibre-'));
const mk = (name) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d; };
const READABLE = new Set(['.pdf', '.epub', '.mobi', '.azw', '.azw3', '.fb2', '.cbz', '.txt', '.md', '.html', '.docx', '.rtf']);
const makeLib = (name, settingsExtra = {}, folderExtra = {}, spawn) => {
  const root = path.join(tmp, name, 'calibre');
  generate(root);
  const userData = mk(name + '-ud');
  const folders = [{ path: root, mode: 'structured', ...folderExtra }];
  const settings = { get: (k) => (k === 'folders' ? folders : k === 'calibre' ? { path: 'Z:\\no\\such\\calibre' } : (settingsExtra[k] ?? null)), set: (k, v) => { if (k === 'folders') { folders.length = 0; folders.push(...v); } } };
  const lib = new Library({ userData, settings, emit: () => {}, getIndexer: () => null, calibreSpawn: spawn });
  return { root, userData, folders, lib, settings };
};
const byTitle = (lib, title) => Object.values(lib.books).find((b) => b.title === title);
const live = (lib) => Object.values(lib.books).filter((b) => !b.missing);

// ---------------------------------------------------------------- detection and reading --
const g0 = path.join(tmp, 'gen');
generate(g0);

test('a calibre library is detected, other folders are not', () => {
  assert.strictEqual(Cal.detectCalibre(g0), true);
  assert.strictEqual(Cal.detectCalibre(mk('empty')), false);
  const fake = mk('fake');
  fs.writeFileSync(path.join(fake, 'metadata.db'), 'this is not sqlite '.repeat(400));
  fs.mkdirSync(path.join(fake, 'A', 'B (1)'), { recursive: true });
  assert.strictEqual(Cal.detectCalibre(fake), false, 'a metadata.db that is no SQLite file');
  const noLayout = mk('nolayout');
  fs.copyFileSync(path.join(g0, 'metadata.db'), path.join(noLayout, 'metadata.db'));
  fs.mkdirSync(path.join(noLayout, 'Some Folder', 'Plain'), { recursive: true });
  assert.strictEqual(Cal.detectCalibre(noLayout), false, 'metadata.db without the Author/Title (id) layout');
  const emptyLib = mk('emptylib');
  fs.copyFileSync(path.join(g0, 'metadata.db'), path.join(emptyLib, 'metadata.db'));
  assert.strictEqual(Cal.detectCalibre(emptyLib), true, 'a library without a book folder yet');
});

test('the database is read: one entry per book that has a readable file', async () => {
  const r = await Cal.readCalibre(g0, { readable: READABLE });
  assert.strictEqual(r.source, 'db');
  const titles = r.books.map((b) => b.title);
  assert.ok(!titles.includes('Das fehlende Buch'), 'a book whose file is gone is no entry');
  assert.ok(!titles.includes('Nur im alten Format'), 'a format the app cannot read is no entry without calibre');
  assert.strictEqual(r.books.length, 7);
  const one = r.books.find((b) => b.calibreId === 1);
  assert.deepStrictEqual(one.authors, ['Anna Autorin']);
  assert.deepStrictEqual(one.tags, ['Fantasy', 'Klassiker'], 'the tags in the order they were given');
  assert.strictEqual(one.series, 'Zauberreihe');
  assert.strictEqual(one.seriesIndex, 1);
  assert.deepStrictEqual(one.languages, ['deu']);
  assert.strictEqual(one.publisher, 'Nebelverlag');
  assert.strictEqual(one.year, 2001);
  assert.strictEqual(one.isbn, '9783161484100');
  assert.strictEqual(one.rating, 8);
  assert.ok(one.coverFile && fs.existsSync(one.coverFile));
  assert.strictEqual(Cal.descriptionOf(one.comments), 'Ein Zauberer lernt & scheitert. Zweiter Absatz.', 'HTML stripped like other descriptions');
  assert.strictEqual(r.books.find((b) => b.calibreId === 3).year, null, 'calibre\'s "no date" (year 101) is no year');
  assert.strictEqual(r.books.find((b) => b.calibreId === 5).coverFile, null, 'no cover.jpg, no cover');
  assert.strictEqual(Cal.authorOf(r.books.find((b) => b.calibreId === 7)), 'Anna Autorin & Bert Koch');
});

test('the format is chosen by preference, the others are alternates', async () => {
  const r = await Cal.readCalibre(g0, { readable: READABLE });
  const f = (id) => r.books.find((b) => b.calibreId === id);
  assert.strictEqual(f(1).ext, 'epub'); assert.deepStrictEqual(f(1).alternates.sort(), ['mobi', 'pdf']);
  assert.strictEqual(f(2).ext, 'azw3', 'AZW3 before PDF'); assert.deepStrictEqual(f(2).alternates, ['pdf']);
  assert.strictEqual(f(7).ext, 'mobi', 'MOBI before TXT'); assert.deepStrictEqual(f(7).alternates, ['txt']);
  assert.strictEqual(f(5).ext, 'pdf');
  const p = Cal.pickFormat([{ ext: 'txt' }, { ext: 'pdf' }, { ext: 'mobi' }, { ext: 'epub' }]);
  assert.strictEqual(p.file.ext, 'epub');
  assert.strictEqual(Cal.pickFormat([{ ext: 'txt' }, { ext: 'fb2' }], { readable: READABLE }).file.ext, 'txt', 'the first of the others the app reads');
  assert.strictEqual(Cal.pickFormat([{ ext: 'lit' }], { readable: READABLE }), null);
  const c = Cal.pickFormat([{ ext: 'lit' }], { readable: READABLE, convertible: CONVERTIBLE });
  assert.ok(c.convert && c.file.ext === 'lit', 'a convertible format only when calibre is there');
  assert.strictEqual(Cal.pickFormat([{ ext: 'lit' }, { ext: 'pdf' }], { readable: READABLE, convertible: CONVERTIBLE }).file.ext, 'pdf', 'a readable format beats a converted one');
});

test('calibre\'s own files are never books', async () => {
  for (const n of ['metadata.opf', 'cover.jpg', 'metadata_db_prefs_backup.json', 'metadata.db']) assert.ok(Cal.NEVER_BOOKS.has(n) || n === 'metadata.db');
  const r = await Cal.readCalibre(g0, { readable: new Set([...READABLE, '.opf', '.jpg', '.json', '.db']) });
  for (const b of r.books) assert.ok(!/metadata\.opf|cover\.jpg|\.json$/i.test(b.file), b.file);
  assert.strictEqual(r.books.length, 7);
});

test('the OPF files take over when the database is unreadable or locked', async () => {
  const r = await Cal.readCalibre(g0, { readable: READABLE, forceOpf: true });
  assert.strictEqual(r.source, 'opf');
  assert.strictEqual(r.books.length, 7);
  const one = r.books.find((b) => b.calibreId === 1);
  assert.deepStrictEqual(one.tags, ['Fantasy', 'Klassiker']);
  assert.strictEqual(one.series, 'Zauberreihe'); assert.strictEqual(one.seriesIndex, 1);
  assert.strictEqual(one.year, 2001); assert.strictEqual(one.isbn, '9783161484100'); assert.strictEqual(one.publisher, 'Nebelverlag');
  assert.strictEqual(Cal.descriptionOf(one.comments), 'Ein Zauberer lernt & scheitert. Zweiter Absatz.');
  assert.strictEqual(one.ext, 'epub'); assert.deepStrictEqual(one.alternates.sort(), ['mobi', 'pdf']);
  // a damaged database
  const bad = path.join(tmp, 'bad'); fs.cpSync(g0, bad, { recursive: true });
  fs.writeFileSync(path.join(bad, 'metadata.db'), Buffer.concat([Buffer.from('SQLite format 3\u0000'), Buffer.alloc(8192, 7)]));
  const warn = console.warn; console.warn = () => {};
  try { const r2 = await Cal.readCalibre(bad, { readable: READABLE }); assert.strictEqual(r2.source, 'opf'); assert.strictEqual(r2.books.length, 7); } finally { console.warn = warn; }
  // locked by a writer (calibre is saving)
  const locked = path.join(tmp, 'locked'); fs.cpSync(g0, locked, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const w = new DatabaseSync(path.join(locked, 'metadata.db'));
  w.exec('BEGIN EXCLUSIVE');
  console.warn = () => {};
  try { const r3 = await Cal.readCalibre(locked, { readable: READABLE }); assert.strictEqual(r3.source, 'opf', 'a locked database falls back to the OPF files'); assert.strictEqual(r3.books.length, 7); }
  finally { console.warn = warn; w.exec('ROLLBACK'); w.close(); }
  assert.strictEqual((await Cal.readCalibre(locked, { readable: READABLE })).source, 'db', 'and the database again once the lock is gone');
});

test('the database is opened read only: nothing in the library changes', async () => {
  const snap = () => fs.readdirSync(g0, { recursive: true }).map((n) => { const s = fs.statSync(path.join(g0, String(n))); return `${n}:${s.size}:${Math.round(s.mtimeMs)}`; }).sort().join('|');
  const before = snap();
  await Cal.readCalibre(g0, { readable: READABLE });
  assert.strictEqual(snap(), before);
  assert.ok(!fs.existsSync(path.join(g0, 'metadata.db-journal')) && !fs.existsSync(path.join(g0, 'metadata.db-wal')));
});

test('departments by tags, authors, series, publisher and language', async () => {
  const r = await Cal.readCalibre(g0, { readable: READABLE });
  const e = (id) => r.books.find((b) => b.calibreId === id);
  assert.strictEqual(Cal.departmentOf(e(1)).name, 'Fantasy', 'the first tag is the default');
  assert.strictEqual(Cal.departmentOf(e(5)).name, 'Ohne Schlagwort');
  assert.strictEqual(Cal.departmentOf(e(5)).nameEn, 'Untagged');
  assert.strictEqual(Cal.departmentOf(e(7), 'authors').name, 'Anna Autorin');
  assert.strictEqual(Cal.departmentOf(e(1), 'series').name, 'Zauberreihe');
  assert.strictEqual(Cal.departmentOf(e(4), 'series').nameEn, 'No series');
  assert.strictEqual(Cal.departmentOf(e(4), 'publisher').name, 'Pfannenpresse');
  assert.strictEqual(Cal.departmentOf(e(1), 'language').name, 'Deutsch');
  assert.strictEqual(Cal.departmentOf(e(1), 'language').nameEn, 'German');
  assert.strictEqual(Cal.departmentOf(e(1), 'nonsense').name, 'Fantasy', 'an unknown choice is the default');
});

// ---------------------------------------------------------------- the library ----------
test('one record per calibre book, shelved by tags, with metadata and the cover from cover.jpg', async () => {
  const { lib, root } = makeLib('scan1');
  await lib.scanAll();
  const books = live(lib);
  assert.strictEqual(books.length, 7, 'one entry per book, not per format');
  const one = byTitle(lib, 'Der Zauberlehrling');
  assert.strictEqual(one.format, 'epub');
  assert.deepStrictEqual(one.altFormats.sort(), ['mobi', 'pdf']);
  assert.strictEqual(one.author, 'Anna Autorin');
  assert.strictEqual(one.series, 'Zauberreihe'); assert.strictEqual(one.seriesIndex, 1);
  assert.strictEqual(one.language, 'de'); assert.strictEqual(one.publisher, 'Nebelverlag'); assert.strictEqual(one.year, 2001);
  assert.strictEqual(one.isbn, '9783161484100');
  assert.strictEqual(one.description, 'Ein Zauberer lernt & scheitert. Zweiter Absatz.');
  assert.deepStrictEqual(one.subjects, ['Fantasy', 'Klassiker']);
  assert.strictEqual(one.departmentSource, 'calibre');
  assert.strictEqual(one.folderMode, 'calibre');
  assert.ok(one.path.startsWith(root) && one.path.endsWith('.epub'));
  assert.ok(one.hasCover && fs.existsSync(lib.coverPath(one.id)), 'cover.jpg is the cover');
  assert.ok(fs.readFileSync(lib.coverPath(one.id)).equals(fs.readFileSync(path.join(root, dirOf(BOOKS[0]), 'cover.jpg'))));
  assert.strictEqual(one.coverChoice, 'book', 'the web cover search leaves it alone');
  assert.strictEqual(one.coverGenerated, false);
  assert.ok(!byTitle(lib, 'Ohne Schlagwort').hasCover, 'no cover.jpg: the indexer makes the cover');
  assert.deepStrictEqual(lib.queue.length, 7, 'every book is queued for the indexer once');
  assert.strictEqual(lib.calibreLibs.length, 1);
  const st = lib.getState();
  const names = st.departments.map((d) => d.name);
  assert.deepStrictEqual(names, ['Fantasy', 'Klassiker', 'Kochen', 'Ohne Schlagwort'], 'departments from the first tag, those without one last');
  assert.strictEqual(st.departments.find((d) => d.name === 'Fantasy').count, 4);
  assert.strictEqual(st.departments.at(-1).nameEn, 'Untagged');
  // the series is the shelf of its books and stands in order, "Zauberdämmerung" (#10) after #2
  const fantasy = st.departments.find((d) => d.name === 'Fantasy');
  const series = fantasy.shelves.find((s) => s.name === 'Zauberreihe');
  assert.ok(series && series.seriesShelf, 'the volumes of one series are a shelf');
  assert.strictEqual(series.bookIds.length, 3);
  const pub = Object.fromEntries(st.books.map((b) => [b.id, b]));
  const ordered = sortIds(series.bookIds, pub, 'series').map((id) => pub[id].title);
  assert.deepStrictEqual(ordered, ['Der Zauberlehrling', 'Zauberei im Winter', 'Zauberdämmerung']);
  assert.ok(fantasy.shelves.some((s) => s.neutral), 'the books without a series stand on the neutral shelf');
  assert.ok(!('calibre' in pub[one.id]), 'the private record stays private');
  assert.strictEqual(pub[one.id].calibreId, 1);
});

test('the department source is a setting of the folder', async () => {
  const names = async (by) => {
    const { lib } = makeLib('by-' + by, {}, { calibreBy: by });
    await lib.scanAll();
    return lib.getState().departments.map((d) => d.name);
  };
  assert.deepStrictEqual(await names('authors'), ['Anna Autorin', 'Bert Koch', 'Carl Carlson', 'Frank Frost']);
  assert.deepStrictEqual(await names('series'), ['Zauberreihe', 'Ohne Reihe']);
  assert.deepStrictEqual(await names('publisher'), ['Nebelverlag', 'Pfannenpresse', 'Ohne Verlag']);
  assert.deepStrictEqual(await names('language'), ['Deutsch', 'Englisch']);
  const { lib } = makeLib('by-series2', {}, { calibreBy: 'series' });
  await lib.scanAll();
  const dep = lib.getState().departments.find((d) => d.name === 'Zauberreihe');
  assert.ok(dep.shelves.length === 1 && dep.shelves[0].seriesShelf && dep.shelves[0].neutral, 'a series department is ordered by volume');
});

test('a manual move stays, the reading state survives calibre renaming a book folder', async () => {
  const { lib, root } = makeLib('rename');
  await lib.scanAll();
  const one = byTitle(lib, 'Der Zauberlehrling');
  const id = one.id;
  one.progress = 0.4; one.lastLocation = 'epubcfi(/6/4)'; one.bookmarks = [{ at: 1 }]; one.timesOpened = 3; one.finishedAt = 123;
  lib.setDepartment(id, 'Meine Abteilung', 'Mein Regal');
  // calibre renames the folder (a new title, the file moves with it) and writes the new path to the database
  const { DatabaseSync } = require('node:sqlite');
  const oldDir = path.join(root, dirOf(BOOKS[0]));
  const newRel = 'Anna Autorin/Der Zauberlehrling Neu (1)';
  fs.renameSync(oldDir, path.join(root, newRel));
  fs.renameSync(path.join(root, newRel, 'Der Zauberlehrling - Anna Autorin.epub'), path.join(root, newRel, 'Der Zauberlehrling Neu - Anna Autorin.epub'));
  const db = new DatabaseSync(path.join(root, 'metadata.db'));
  db.prepare('UPDATE books SET path = ?, title = ? WHERE id = 1').run(newRel, 'Der Zauberlehrling Neu');
  db.prepare("UPDATE data SET name = 'Der Zauberlehrling Neu - Anna Autorin' WHERE book = 1").run();
  db.close();
  await lib.scanAll();
  assert.strictEqual(live(lib).length, 7, 'still one record per book');
  const again = lib.books[id];
  assert.ok(again && !again.missing, 'the same record (calibre\'s number is the key)');
  assert.strictEqual(again.title, 'Der Zauberlehrling Neu');
  assert.ok(again.path.includes('Der Zauberlehrling Neu'));
  assert.strictEqual(again.progress, 0.4); assert.strictEqual(again.lastLocation, 'epubcfi(/6/4)'); assert.strictEqual(again.timesOpened, 3); assert.strictEqual(again.bookmarks.length, 1);
  assert.strictEqual(again.department, 'Meine Abteilung', 'a manual move is sticky');
  assert.strictEqual(again.indexed, false, 'the file is new for the indexer');
});

test('a calibre book that gets a new number keeps its reading state by its content', async () => {
  const { lib, root } = makeLib('renumber');
  await lib.scanAll();
  const b4 = byTitle(lib, 'Kochen mit Kräutern');
  b4.progress = 0.7; b4.indexed = true;
  const oldId = b4.id;
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(root, 'metadata.db'));
  // removed and added again in calibre: a new id, a new folder, the same file
  const newRel = 'Bert Koch/Kochen mit Kräutern (40)';
  fs.mkdirSync(path.join(root, 'Bert Koch'), { recursive: true });
  fs.renameSync(path.join(root, dirOf(BOOKS[3])), path.join(root, newRel));
  db.exec('UPDATE books SET id = 40, path = \'' + newRel + '\' WHERE id = 4; UPDATE data SET book = 40 WHERE book = 4; UPDATE books_authors_link SET book = 40 WHERE book = 4; UPDATE books_tags_link SET book = 40 WHERE book = 4;');
  db.close();
  await lib.scanAll();
  const nb = byTitle(lib, 'Kochen mit Kräutern');
  assert.notStrictEqual(nb.id, oldId);
  assert.strictEqual(nb.progress, 0.7, 'taken over from the book that vanished');
  assert.ok(!lib.books[oldId], 'the old record is gone');
});

test('a calibre library that was a plain folder before keeps its reading state', async () => {
  const { lib, root } = makeLib('upgrade');
  const idForPath = (f) => require('crypto').createHash('sha1').update(path.normalize(f).toLowerCase()).digest('hex').slice(0, 16);
  // the records an earlier version made: one per file (EPUB and PDF of book 1, the EPUB read), keyed by the path
  const dir = path.join(root, dirOf(BOOKS[0]));
  const rec = (file, extra) => { const id = idForPath(file); const st = fs.statSync(file); return (lib.books[id] = { id, path: file, relPath: path.relative(root, file), folder: root, folderMode: 'structured', format: path.extname(file).slice(1), size: st.size, mtime: st.mtimeMs, bookmarks: [], annotations: [], positions: [], readingSeconds: 0, timesOpened: 0, progress: 0, lastLocation: null, indexed: true, hasCover: false, departmentSource: 'folder', ...extra }); };
  const epub = rec(path.join(dir, 'Der Zauberlehrling - Anna Autorin.epub'), { progress: 0.6, lastLocation: 'epubcfi(/6/8)', bookmarks: [{ at: 5 }], readingSeconds: 900, timesOpened: 4 });
  const pdf = rec(path.join(dir, 'Der Zauberlehrling - Anna Autorin.pdf'), { progress: 0.1 });
  await lib.scanAll();
  const one = byTitle(lib, 'Der Zauberlehrling');
  assert.notStrictEqual(one.id, epub.id, 'the calibre record has its own id');
  assert.strictEqual(one.progress, 0.6); assert.strictEqual(one.lastLocation, 'epubcfi(/6/8)'); assert.strictEqual(one.bookmarks.length, 1); assert.strictEqual(one.timesOpened, 4);
  assert.ok(!lib.books[epub.id], 'the old record of the chosen file is gone');
  assert.ok(lib.books[pdf.id].missing, 'the old record of the other format is not shown any more');
  assert.strictEqual(live(lib).filter((b) => b.title === 'Der Zauberlehrling').length, 1);
});

test('changes in calibre are picked up by a rescan', async () => {
  const { lib, root } = makeLib('changes');
  await lib.scanAll();
  assert.ok(lib.getState().departments.some((d) => d.name === 'Kochen'));
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(root, 'metadata.db'));
  // another tag first, a series gone, the EPUB deleted so that the AZW3/PDF copies are what is left
  db.exec("INSERT INTO tags (name) VALUES ('Neu'); UPDATE books_tags_link SET tag = (SELECT id FROM tags WHERE name = 'Neu') WHERE book = 4;");
  db.exec('DELETE FROM books_series_link WHERE book = 3');
  db.close();
  fs.rmSync(path.join(root, dirOf(BOOKS[0]), 'Der Zauberlehrling - Anna Autorin.epub'));
  await lib.scanAll();
  const names = lib.getState().departments.map((d) => d.name);
  assert.ok(names.includes('Neu'), names.join());
  assert.strictEqual(byTitle(lib, 'Kochen mit Kräutern').department, 'Neu');
  const one = byTitle(lib, 'Der Zauberlehrling');
  assert.strictEqual(one.format, 'mobi', 'with the EPUB gone, the next format in the order');
  assert.deepStrictEqual(one.altFormats, ['pdf']);
  assert.strictEqual(live(lib).length, 7);
  const dep = lib.getState().departments.find((d) => d.name === 'Fantasy');
  assert.ok(!dep.shelves.find((s) => s.name === 'Zauberreihe' && s.bookIds.includes(byTitle(lib, 'Zauberdämmerung').id)), 'a book out of the series leaves the series shelf');
});

test('a book removed in calibre leaves the shelves, an unreadable library does not empty them', async () => {
  const { lib, root } = makeLib('remove');
  await lib.scanAll();
  fs.rmSync(path.join(root, dirOf(BOOKS[3])), { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(root, 'metadata.db'));
  db.exec('DELETE FROM data WHERE book = 4; DELETE FROM books WHERE id = 4;');
  db.close();
  await lib.scanAll();
  assert.strictEqual(live(lib).length, 6);
  assert.ok(byTitle(lib, 'Kochen mit Kräutern').missing);
  fs.rmSync(root, { recursive: true });   // the library folder is gone (an unplugged drive)
  await lib.scanAll();
  assert.strictEqual(live(lib).length, 6, 'the books of an unavailable folder stay');
});

test('a calibre library inside a larger books folder is found by the scan', async () => {
  const outer = mk('outer');
  generate(path.join(outer, 'Meine calibre-Bibliothek'));
  fs.mkdirSync(path.join(outer, 'Sonstiges'), { recursive: true });
  fs.writeFileSync(path.join(outer, 'Sonstiges', 'Ein Buch.pdf'), 'x'.repeat(2000));
  const userData = mk('outer-ud');
  const lib = new Library({ userData, settings: { get: (k) => (k === 'folders' ? [{ path: outer, mode: 'structured' }] : k === 'calibre' ? { path: 'Z:\\none' } : null) }, emit: () => {}, getIndexer: () => null });
  await lib.scanAll();
  assert.strictEqual(live(lib).length, 8, '7 calibre books + the file beside them');
  assert.strictEqual(lib.calibreLibs.length, 1);
  assert.ok(byTitle(lib, 'Der Zauberlehrling').departmentSource === 'calibre');
  assert.strictEqual(Object.values(lib.books).find((b) => b.path.endsWith('Ein Buch.pdf')).departmentSource, 'folder');
});

test('the indexer result does not replace calibre\'s metadata or cover', async () => {
  const { lib, root } = makeLib('indexed');
  await lib.scanAll();
  const one = byTitle(lib, 'Der Zauberlehrling');
  const before = fs.readFileSync(lib.coverPath(one.id));
  lib.queue = [];
  lib.indexing = { id: one.id, started: Date.now() };
  const png = 'data:image/jpeg;base64,' + Buffer.from('DIFFERENT-COVER-BYTES').toString('base64');
  await lib.onIndexResult(one.id, { metadata: { title: 'Titel aus der Datei', author: 'Jemand Anderes', language: 'fr', publisher: 'Anderer Verlag', year: 1950 }, textSample: 'Text '.repeat(50), pageCount: 12, cover: png, coverColor: '#123456', coverGenerated: false });
  assert.strictEqual(one.title, 'Der Zauberlehrling'); assert.strictEqual(one.author, 'Anna Autorin');
  assert.strictEqual(one.language, 'de'); assert.strictEqual(one.publisher, 'Nebelverlag'); assert.strictEqual(one.year, 2001);
  assert.ok(fs.readFileSync(lib.coverPath(one.id)).equals(before), 'cover.jpg stays');
  assert.strictEqual(one.coverColor, '#123456');
  assert.strictEqual(one.pageCount, 12);
  assert.strictEqual(one.indexed, true);
  // a book without cover.jpg gets the indexer's cover
  const two = byTitle(lib, 'Ohne Schlagwort');
  lib.indexing = { id: two.id, started: Date.now() };
  await lib.onIndexResult(two.id, { metadata: {}, textSample: 'x', cover: png, coverColor: '#654321', coverGenerated: true });
  assert.ok(two.hasCover && fs.readFileSync(lib.coverPath(two.id)).toString() === 'DIFFERENT-COVER-BYTES');
});

test('a changed cover.jpg is copied again', async () => {
  const { lib, root } = makeLib('cover2');
  await lib.scanAll();
  const one = byTitle(lib, 'Der Zauberlehrling');
  const v = one.coverVersion;
  await lib.scanAll();
  assert.strictEqual(one.coverVersion, v, 'unchanged: not copied again');
  const f = path.join(root, dirOf(BOOKS[0]), 'cover.jpg');
  fs.writeFileSync(f, Buffer.concat([fs.readFileSync(f), Buffer.from('MORE')]));
  await lib.scanAll();
  assert.strictEqual(one.coverVersion, v + 1);
  assert.ok(fs.readFileSync(lib.coverPath(one.id)).equals(fs.readFileSync(f)));
});

test('the watcher picks up a change of metadata.db by itself', async () => {
  const { lib, root } = makeLib('watch');
  await lib.scanAll();
  assert.ok(lib.watchers.length >= 1, 'the library folder is watched');
  assert.strictEqual(byTitle(lib, 'Kochen mit Kräutern').department, 'Kochen');
  const { DatabaseSync } = require('node:sqlite');
  await new Promise((r) => setTimeout(r, 1500));   // the watcher is ready
  const db = new DatabaseSync(path.join(root, 'metadata.db'));
  db.exec("INSERT INTO tags (name) VALUES ('Gewatcht'); UPDATE books_tags_link SET tag = (SELECT id FROM tags WHERE name = 'Gewatcht') WHERE book = 4;");
  db.close();
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) { await new Promise((r) => setTimeout(r, 500)); ok = byTitle(lib, 'Kochen mit Kräutern').department === 'Gewatcht'; }
  for (const w of lib.watchers) { try { await w.close(); } catch { /* closed */ } }
  assert.ok(ok, 'a rescan followed the change of the database');
});

test('the watcher ignores nothing of calibre that matters: metadata.db changes trigger a rescan', () => {
  const { watchIgnored } = require('./library');
  assert.strictEqual(watchIgnored(path.join(g0, 'metadata.db'), { isDirectory: () => false }), false);
  assert.strictEqual(watchIgnored(path.join(g0, '.calnotes'), { isDirectory: () => true }), true);
});

// ---------------------------------------------------------------- other formats through calibre --
/** A fake calibre folder: ebook-convert is a file the finder accepts, the spawn function writes the "EPUB". */
function fakeCalibre(name) {
  const dir = mk(name);
  const exe = path.join(dir, process.platform === 'win32' ? 'ebook-convert.exe' : 'ebook-convert');
  fs.writeFileSync(exe, 'fake');
  const calls = [];
  const spawnFn = (cmd, args, opts) => {
    const { EventEmitter } = require('events');
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {};
    calls.push({ cmd, args, env: opts.env });
    setTimeout(() => {
      child.stdout.emit('data', Buffer.from('1% Converting input to HTML...\n34% Running transforms on e-book...\n'));
      if (!fs.readFileSync(args[0], 'utf8').includes('BROKEN')) fs.writeFileSync(args[1], 'PK' + 'epub '.repeat(300));
      child.emit('close', fs.readFileSync(args[0], 'utf8').includes('BROKEN') ? 1 : 0);
    }, 20);
    return child;
  };
  return { dir, exe, calls, spawnFn };
}

test('calibre is found in the settings path and the usual places, never guessed when the path is wrong', () => {
  const fk = fakeCalibre('fk1');
  assert.strictEqual(findEbookConvert(fk.dir), fk.exe, 'a folder');
  assert.strictEqual(findEbookConvert(fk.exe), fk.exe, 'the program itself');
  assert.strictEqual(findEbookConvert(path.join(fk.dir, 'nope')), null, 'a set path that is wrong: not found');
  const dirs = (p) => standardDirs({ ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, p);
  assert.ok(dirs('win32').some((d) => /Program Files.Calibre2$/.test(d)) && dirs('win32').some((d) => /Program Files \(x86\).Calibre2$/.test(d)));
  assert.ok(dirs('linux').includes('/usr/bin') && dirs('linux').includes('/opt/calibre'));
  assert.deepStrictEqual(dirs('darwin'), ['/Applications/calibre.app/Contents/MacOS']);
  for (const e of ['.lit', '.pdb', '.lrf', '.odt', '.cbr', '.cb7', '.snb', '.tcr', '.pml', '.rb', '.htmlz', '.txtz']) assert.ok(CONVERTIBLE.has(e), e);
  for (const e of ['.epub', '.pdf', '.mobi', '.cbz', '.docx', '.rtf', '.txt']) assert.ok(!CONVERTIBLE.has(e), e + ' the app reads itself');
});

test('without calibre a .lit is not listed, with calibre it is and opens after a conversion', async () => {
  const books = mk('lits'); const ud = mk('lits-ud');
  fs.writeFileSync(path.join(books, 'Altes Buch.lit'), 'LIT-BOOK '.repeat(100));
  fs.writeFileSync(path.join(books, 'Ein Buch.epub'), 'PK' + 'x'.repeat(2000));
  const fk = fakeCalibre('fk2');
  let calibrePath = 'Z:\\no\\calibre';
  const events = [];
  const settings = { get: (k) => (k === 'folders' ? [{ path: books, mode: 'auto' }] : k === 'calibre' ? { path: calibrePath } : null) };
  const lib = new Library({ userData: ud, settings, emit: (ch, p) => events.push([ch, p]), getIndexer: () => null, calibreSpawn: fk.spawnFn });
  await lib.scanAll();
  assert.deepStrictEqual(live(lib).map((b) => path.basename(b.path)), ['Ein Buch.epub'], 'not listed without calibre');
  calibrePath = fk.dir; lib.converter.found = undefined;
  await lib.scanAll();
  const lit = live(lib).find((b) => b.path.endsWith('.lit'));
  assert.ok(lit, 'listed with calibre');
  assert.strictEqual(lit.format, 'epub', 'the reader gets an EPUB'); assert.strictEqual(lit.sourceFormat, 'lit');
  assert.strictEqual(lib.getBookPath(lit.id), null, 'nothing to open before the conversion');
  assert.strictEqual(lib.getSourcePath(lit.id), lit.path);
  assert.strictEqual(lib.publicBook(lit).sourceFormat, 'lit');
  lib.queue = lib.queue.filter((id) => id === lit.id); lib.pumpIndex();
  assert.ok(lit.indexed, 'the indexer cannot read it yet: it waits for the first opening');
  const orig = fs.readFileSync(lit.path);
  const p = await lib.ensureReadable(lit.id);
  assert.strictEqual(p, true);
  const file = lib.getBookPath(lit.id);
  assert.ok(file && file.startsWith(path.join(ud, 'calibre-convert', 'cache')) && file.endsWith('.epub'), file);
  assert.ok(fs.readFileSync(file).toString().startsWith('PK'));
  assert.strictEqual(fk.calls.length, 1);
  const env = fk.calls[0].env;
  assert.strictEqual(env.CALIBRE_CONFIG_DIRECTORY, path.join(ud, 'calibre-convert', 'config'), 'calibre\'s configuration is the app\'s own, never the user\'s');
  assert.ok(!/AppData[\\/]Roaming[\\/]calibre/i.test(JSON.stringify(fk.calls[0].args)));
  assert.ok(fk.calls[0].args[0] === lit.path && fk.calls[0].args[1].startsWith(path.join(ud, 'calibre-convert')), 'the original is the input, the output is in the cache');
  assert.ok(fs.readFileSync(lit.path).equals(orig), 'the original is never touched');
  assert.ok(events.some(([ch, m]) => ch === 'library:convert' && m.state === 'progress' && m.percent === 34), 'progress is reported');
  assert.ok(events.some(([ch, m]) => ch === 'library:convert' && m.state === 'done'));
  assert.ok(lib.queue.includes(lit.id) || lit.indexed === false, 'the converted book goes to the indexer');
  await lib.ensureReadable(lit.id);
  assert.strictEqual(fk.calls.length, 1, 'converted once, the cache answers the next time');
  // the file changes: converted again, the old cache file goes
  fs.writeFileSync(lit.path, 'LIT-BOOK CHANGED '.repeat(100));
  await lib.scanAll();
  assert.strictEqual(lib.getBookPath(lit.id), null);
  await lib.ensureReadable(lit.id);
  assert.strictEqual(fk.calls.length, 2);
  assert.strictEqual(fs.readdirSync(path.join(ud, 'calibre-convert', 'cache')).filter((f) => f.endsWith('.epub')).length, 1, 'the cache keeps only what is used');
  // calibre removed: the file is no book any more, the state stays in the record
  calibrePath = 'Z:\\no\\calibre'; lib.converter.found = undefined;
  await lib.scanAll();
  assert.ok(lib.books[lit.id].missing);
});

test('a failed or too slow conversion is an error, not a half book', async () => {
  const books = mk('lits2'); const ud = mk('lits2-ud');
  fs.writeFileSync(path.join(books, 'Kaputt.lit'), 'BROKEN '.repeat(200));
  const fk = fakeCalibre('fk3');
  const lib = new Library({ userData: ud, settings: { get: (k) => (k === 'folders' ? [{ path: books, mode: 'auto' }] : k === 'calibre' ? { path: fk.dir } : null) }, emit: () => {}, getIndexer: () => null, calibreSpawn: fk.spawnFn });
  await lib.scanAll();
  const b = live(lib)[0];
  await assert.rejects(() => lib.ensureReadable(b.id), /calibre konnte die Datei nicht umwandeln/);
  assert.strictEqual(lib.getBookPath(b.id), null);
  assert.deepStrictEqual(fs.readdirSync(path.join(ud, 'calibre-convert', 'cache')), [], 'no partial file is left');
  // the time limit: a child that never ends is killed
  const { EventEmitter } = require('events');
  let killed = 0;
  const hang = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => { killed++; }; return c; };
  const conv = new Converter({ userData: mk('conv-ud'), getPath: () => fk.dir, spawnFn: hang });
  const budget = require('./calibre-tools').budgetMs;
  assert.ok(budget(1e3) >= 120000 && budget(1e12) <= 15 * 60000 && budget(200 * 1048576) > budget(1e6), 'two minutes at least, scaled by size, a quarter of an hour at most');
  const origSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...a) => origSetTimeout(fn, ms >= 120000 ? 30 : ms, ...a);   // the limit, shortened for the test
  try {
    await assert.rejects(() => conv.ensure({ id: 'x', path: path.join(books, 'Kaputt.lit'), size: 1400, mtime: 1, convertFrom: 'lit' }), /zu lange/);
  } finally { global.setTimeout = origSetTimeout; }
  assert.ok(killed >= 1);
});

// ---------------------------------------------------------------- columns, ratings, trees, read or not --
/** Columns of the user's own and the tree setting, as calibre stores them. */
function addColumns(root) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(root, 'metadata.db'));
  const col = (id, label, name, type, multiple, normalized) => db.prepare('INSERT INTO custom_columns (id, label, name, datatype, is_multiple, normalized) VALUES (?, ?, ?, ?, ?, ?)').run(id, label, name, type, multiple, normalized);
  col(1, 'genre', 'Genre', 'text', 1, 1); col(2, 'gelesen', 'Gelesen', 'bool', 0, 0); col(3, 'notiz', 'Notiz', 'comments', 0, 0); col(4, 'wann', 'Lesedatum', 'datetime', 0, 0);
  db.exec(`CREATE TABLE custom_column_1 (id INTEGER PRIMARY KEY, value TEXT); CREATE TABLE books_custom_column_1_link (id INTEGER PRIMARY KEY, book INTEGER, value INTEGER);
    CREATE TABLE custom_column_2 (id INTEGER PRIMARY KEY, book INTEGER, value BOOL); CREATE TABLE custom_column_3 (id INTEGER PRIMARY KEY, book INTEGER, value TEXT);
    CREATE TABLE custom_column_4 (id INTEGER PRIMARY KEY, book INTEGER, value TIMESTAMP);
    INSERT INTO custom_column_1 VALUES (1, 'Belletristik.Fantasy.Magie'), (2, 'Sachbuch.Kochen'); INSERT INTO books_custom_column_1_link VALUES (1, 1, 1), (2, 4, 2), (3, 4, 1);
    INSERT INTO custom_column_2 VALUES (1, 1, 1), (2, 4, 0); INSERT INTO custom_column_4 VALUES (1, 4, '2024-03-02 11:00:00+00:00'), (2, 1, '0101-01-01 00:00:00+00:00');
    INSERT INTO preferences (key, val) VALUES ('categories_using_hierarchy', '["#genre"]');`);
  db.close();
}

test('columns of the user: read from the database, a tree column makes the department and its shelf', async () => {
  const { lib, root, folders } = makeLib('columns', {}, { calibreBy: '#genre' });
  addColumns(root);
  await lib.scanAll();
  assert.deepStrictEqual(lib.calibreLibs[0].columns.map((c) => c.key), ['#genre', '#gelesen', '#wann'], 'a comments column is no department');
  const one = byTitle(lib, 'Der Zauberlehrling'), four = byTitle(lib, 'Kochen mit Kräutern');
  assert.strictEqual(one.department, 'Belletristik'); assert.strictEqual(one.shelf, 'Fantasy › Magie');
  assert.strictEqual(four.department, 'Sachbuch', 'the first value counts'); assert.strictEqual(four.shelf, 'Kochen');
  assert.deepStrictEqual(lib.getState().departments.map((d) => d.name), ['Belletristik', 'Sachbuch', 'Ohne Angabe']);
  // a column that is gone: the default, and no error
  folders[0].calibreBy = '#weg';
  await lib.rescanQuiet();
  assert.strictEqual(lib.calibreLibs[0].by, 'tags'); assert.strictEqual(byTitle(lib, 'Der Zauberlehrling').department, 'Fantasy');
  assert.ok(lib.setCalibreGroup(root, '#genre') && !lib.setCalibreGroup(root, 'x; DROP'));
  await lib.rescanQuiet();
  assert.strictEqual(lib.calibreLibs[0].by, '#genre');
});

test('"Gelesen" from calibre: the column is found by its name, only a change in calibre counts', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const { lib, root, folders } = makeLib('readcol');
  addColumns(root);
  await lib.scanAll();
  assert.strictEqual(lib.calibreLibs[0].read, '#gelesen');
  const one = byTitle(lib, 'Der Zauberlehrling'), four = byTitle(lib, 'Kochen mit Kräutern');
  assert.ok(one.finishedAt && !four.finishedAt);
  lib.markRead(one.id, false);
  await lib.rescanQuiet();
  assert.ok(!one.finishedAt, 'what the reader says here stays');
  const db = new DatabaseSync(path.join(root, 'metadata.db')); db.exec('UPDATE custom_column_2 SET value = 1 WHERE book = 4'); db.close();
  await lib.rescanQuiet();
  assert.ok(four.finishedAt, 'changed in calibre');
  // a date column: the day it was read
  const d = makeLib('readdate', {}, { calibreRead: '#wann' }); addColumns(d.root);
  await d.lib.scanAll();
  assert.strictEqual(byTitle(d.lib, 'Kochen mit Kräutern').finishedAt, Date.parse('2024-03-02T11:00:00Z'));
  assert.ok(!byTitle(d.lib, 'Der Zauberlehrling').finishedAt, 'the year 101 is no date');
  const n = makeLib('readnone', {}, { calibreRead: 'none' }); addColumns(n.root);
  await n.lib.scanAll();
  assert.ok(!byTitle(n.lib, 'Der Zauberlehrling').finishedAt);
  assert.ok(folders.length === 1);
});

test('stars and the first letter of the author as departments; the stars reach the shelves', async () => {
  assert.strictEqual(Cal.departmentOf({ rating: 10 }, 'rating').name, '5 Sterne');
  assert.strictEqual(Cal.departmentOf({ rating: 7 }, 'rating').name, '3,5 Sterne'); assert.strictEqual(Cal.departmentOf({ rating: 2 }, 'rating').nameEn, '1 star');
  assert.strictEqual(Cal.departmentOf({ rating: 0 }, 'rating').name, 'Ohne Bewertung');
  assert.ok(Cal.departmentOf({ rating: 10 }, 'rating').key < Cal.departmentOf({ rating: 9 }, 'rating').key && Cal.departmentOf({ rating: 9 }, 'rating').key < Cal.departmentOf({ rating: 8 }, 'rating').key, 'the best first');
  const letter = (authors, authorSort) => Cal.departmentOf({ authors, authorSort }, 'letter').name;
  assert.strictEqual(letter(['Heinrich Böll'], 'Böll, Heinrich'), 'B'); assert.strictEqual(letter(['Émile Zola'], ''), 'Z');
  assert.strictEqual(letter(['Ödön'], 'Ödön'), 'O'); assert.strictEqual(letter(['50 Cent'], '50 Cent'), '#'); assert.strictEqual(letter(['Unknown'], 'Unknown'), 'Ohne Autor');
  const { lib, root } = makeLib('stars');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(root, 'metadata.db')); db.exec('INSERT OR IGNORE INTO ratings (rating) VALUES (7); INSERT INTO books_ratings_link (book, rating) SELECT 9, id FROM ratings WHERE rating = 7'); db.close();
  await lib.scanAll();
  assert.strictEqual(lib.getState().books.find((b) => b.title === 'Another Tale').rating, 7);
});

test('the libraries of the installed calibre are offered, a book links back to calibre', async () => {
  const cfg = mk('cal-config');
  const other = path.join(tmp, 'andere Bücher'); generate(other);
  const { lib, root } = makeLib('known');
  fs.writeFileSync(path.join(cfg, 'global.py.json'), JSON.stringify({ library_path: root }));
  fs.writeFileSync(path.join(cfg, 'gui.json'), JSON.stringify({ library_usage_stats: { [root]: 9, [other]: 3, [path.join(tmp, 'weg')]: 5, 'relative/path': 1 } }));
  assert.deepStrictEqual(Cal.findLibraries([cfg]), [root, other]);
  lib.calibreConfig = [cfg];
  assert.deepStrictEqual(lib.calibreInfo().known, [other], 'the one on the shelves is not offered again');
  await lib.scanAll();
  const one = byTitle(lib, 'Der Zauberlehrling');
  assert.strictEqual(lib.calibreLink(one.id), `calibre://show-book/_hex_-${Buffer.from('calibre').toString('hex')}/1`);
  assert.strictEqual(lib.calibreLink('nope'), null);
});



(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('  ok   ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e.stack || e).toString().split('\n').slice(0, 5).join('\n       ')); }
  }
})().then(() => {
  console.log(`\ncalibre: ${passed} passed, ${failed} failed`);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* the OS cleans up */ }
  process.exit(failed ? 1 : 0);
});
