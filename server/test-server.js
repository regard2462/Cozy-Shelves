#!/usr/bin/env node
// Tests of the self-hosted server and of the merging of two devices. Run: node server/test-server.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');
const origEmit = process.emit;   // (Node 22 announces node:sqlite on every run, and the modules of the page)
process.emit = function (name, data, ...rest) { return name === 'warning' && /ExperimentalWarning|MODULE_TYPELESS/.test(`${data?.name} ${data?.code}`) ? false : origEmit.call(process, name, data, ...rest); };
const { createServer } = require('./index');
const { State } = require('./state');
const { parseFolders } = require('./books');
const { generate } = require('../build/testlib/gen_calibre_lib');

let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { failed++; console.log('  FAIL', name, '\n', e?.stack || e); } }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cozy-server-'));
const put = (p, data) => { const f = path.join(tmp, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };

(async () => {
  const { merge3, mergeDoc, equal } = await import(pathToFileURL(path.join(__dirname, '../app/src/web/sync-merge.js')).href);
  const big = Buffer.from(Array.from({ length: 60000 }, (_, i) => i % 251));
  put('books/Romane/Klassiker/Größe & Maß #1.epub', big);
  put('books/Romane/notes.xyz', big); put('books/.hidden/x.epub', big); put('books/Seite.html', '<script>1</script>'.repeat(200));
  put('outside/secret.epub', big);
  fs.symlinkSync(path.join(tmp, 'outside'), path.join(tmp, 'books', 'link'));
  put('web/index.html', '<!doctype html><html><head><title>x</title></head><body>' + 'lorem '.repeat(400) + '</body></html>');
  put('web/dist/chunk-ABCDEFGH.js', 'export{};'.repeat(300)); put('web/build-info.json', '{"version":"9.9.9"}');
  const start = async (o = {}) => {
    const server = createServer({ web: path.join(tmp, 'web'), data: path.join(tmp, o.data || 'data'), folders: parseFolders(`Bücher=${path.join(tmp, 'books')}`), log() {}, ...o, ...{ data: path.join(tmp, o.data || 'data') } });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/`;
    return { server, base, get: (p, h) => fetch(base + p, { headers: h }), post: (p, json, h) => fetch(base + p, { method: 'POST', body: JSON.stringify(json), headers: { 'X-Cozy-Shelves': '1', ...h } }) };
  };
  const A = await start();

  console.log('the page');
  await test('the page carries the mark of the server, compressed, 304 the second time', async () => {
    const r = await A.get('', { 'Accept-Encoding': 'gzip, br' }); const text = await r.text();
    assert(text.includes('name="cozy-server"')); assert.strictEqual(r.headers.get('content-encoding'), 'br');
    assert.strictEqual((await A.get('', { 'If-None-Match': r.headers.get('etag') })).status, 304);
    assert(/immutable/.test((await A.get('dist/chunk-ABCDEFGH.js')).headers.get('cache-control')));
  });
  await test('nothing outside the page is served', async () => {
    for (const p of ['..%2fdata%2fsecret', '%2e%2e/data/secret', 'dist/..%2f..%2fdata%2fsecret', 'data/secret', '%00']) assert.strictEqual((await A.get(p)).status, 404, p);
    assert.strictEqual((await A.get('%zz')).status, 400);
  });

  console.log('the books');
  await test('the listing: the rules of the desktop, no hidden folders, no links', async () => {
    const info = await (await A.get('api/info')).json();
    assert.deepStrictEqual(info, { server: 1, version: '9.9.9', login: false, password: false, folders: [{ key: 'bucher', name: 'Bücher', mode: 'structured' }] });
    const { files } = await (await A.get('api/folders/bucher')).json();
    assert.deepStrictEqual(files.map((f) => f.relPath).sort(), ['Romane/Klassiker/Größe & Maß #1.epub', 'Seite.html']);
  });
  const addr = 'books/bucher/' + 'Romane/Klassiker/Größe & Maß #1.epub'.split('/').map(encodeURIComponent).join('/');
  await test('a book: whole, a range, the end, 304, 416', async () => {
    const r = await A.get(addr); assert.strictEqual(r.status, 200); assert(big.equals(Buffer.from(await r.arrayBuffer())));
    const part = await A.get(addr, { Range: 'bytes=100-199' });
    assert.strictEqual(part.status, 206); assert.strictEqual(part.headers.get('content-range'), 'bytes 100-199/60000'); assert(big.subarray(100, 200).equals(Buffer.from(await part.arrayBuffer())));
    assert(big.subarray(-50).equals(Buffer.from(await (await A.get(addr, { Range: 'bytes=-50' })).arrayBuffer())));
    assert.strictEqual((await A.get(addr, { 'If-None-Match': r.headers.get('etag') })).status, 304);
    assert.strictEqual((await A.get(addr, { Range: 'bytes=70000-' })).status, 416);
  });
  await test('no way out of the folder, no other files, no scripts', async () => {
    for (const p of ['link/secret.epub', '..%2foutside/secret.epub', '%2e%2e/outside/secret.epub', 'Romane/notes.xyz', '.hidden/x.epub', '']) assert.strictEqual((await A.get('books/bucher/' + p)).status, 404, p);
    assert(/sandbox/.test((await A.get('books/bucher/Seite.html')).headers.get('content-security-policy')));
  });
  await test('COZY_BOOKS: names, several folders, options', () => {
    const f = parseFolders('/a/Romane; Fach=/b/c?auto ;/x/Romane?calibre=#genre&read=#gelesen');
    assert.deepStrictEqual(f.map((x) => [x.key, x.name, x.path, x.mode, x.calibreBy, x.calibreRead]), [['romane', 'Romane', path.resolve('/a/Romane'), 'structured', undefined, undefined], ['fach', 'Fach', path.resolve('/b/c'), 'auto', undefined, undefined], ['romane-2', 'Romane', path.resolve('/x/Romane'), 'structured', '#genre', '#gelesen']]);
  });
  await test('a calibre library: titles, shelves, covers from calibre', async () => {
    const lib = path.join(tmp, 'cal', 'Bibliothek'); fs.mkdirSync(path.dirname(lib), { recursive: true });
    generate(lib);
    const C = await start({ data: 'data-c', folders: parseFolders(`Cal=${path.join(tmp, 'cal')}?calibre=authors`) });
    const { files } = await (await C.get('api/folders/cal')).json();
    assert(files.length > 3 && files.every((f) => f.cal && f.relPath.startsWith('Bibliothek/')), JSON.stringify(files[0]));
    assert(files.every((f) => f.cal.department && f.cal.meta.title));
    const withCover = files.find((f) => f.cal.cover);
    assert(withCover, 'no cover'); assert.strictEqual((await C.get('books/cal/' + withCover.cal.cover.split('/').map(encodeURIComponent).join('/'))).status, 200);
    assert.strictEqual((await C.get('books/cal/Bibliothek/metadata.db')).status, 404);
    await C.server.shutdown();
  });

  console.log('the password');
  await test('without it: the page yes, books and memory no; wrong ones are slowed down', async () => {
    const P = await start({ data: 'data-p', password: 'geheim' });
    assert.strictEqual((await P.get('')).status, 200); assert.strictEqual((await P.get('api/health')).status, 200);
    assert.deepStrictEqual(await (await P.get('api/info')).json(), { server: 1, login: true });
    for (const p of [addr, 'api/folders/bucher', 'api/blob/covers', 'api/events', 'api/search-text?q=a']) assert.strictEqual((await P.get(p)).status, 401, p);
    assert.strictEqual((await P.post('api/sync', {})).status, 401);
    const ok = await P.post('api/login', { password: 'geheim' }); assert.strictEqual(ok.status, 200);
    const set = ok.headers.get('set-cookie'); assert(/HttpOnly/.test(set) && /SameSite=Strict/.test(set));
    const c = set.split(';')[0];
    assert.strictEqual((await P.get(addr, { Cookie: c })).status, 200);
    assert.strictEqual((await P.get(addr, { Cookie: c.replace(/=\d+/, '=99999999999999') })).status, 401, 'a longer time needs a new signature');
    const tries = []; for (let i = 0; i < 6; i++) tries.push((await P.post('api/login', { password: 'x' + i })).status);
    assert.deepStrictEqual(tries, [401, 401, 401, 401, 401, 429]);
    // opened together, their bodies held back: only one more is looked at
    await new Promise((r) => setTimeout(r, 2100));
    const late = Array.from({ length: 12 }, (_, i) => { let go; const body = new ReadableStream({ start(c) { go = () => { c.enqueue(new TextEncoder().encode(`{"password":"y${i}"}`)); c.close(); }; } }); return { go, r: fetch(P.base + 'api/login', { method: 'POST', body, duplex: 'half', headers: { 'X-Cozy-Shelves': '1' } }) }; });
    await new Promise((r) => setTimeout(r, 150)); for (const l of late) l.go();
    assert.strictEqual((await Promise.all(late.map((l) => l.r))).filter((r) => r.status === 401).length, 1);
    await P.server.shutdown();
    const Q = await start({ data: 'data-p', password: 'neu' });
    assert.strictEqual((await Q.get(addr, { Cookie: c })).status, 401, 'a new password logs out'); await Q.server.shutdown();
  });
  await test('a form of another site cannot write', async () => { assert.strictEqual((await fetch(A.base + 'api/sync', { method: 'POST', body: '{}' })).status, 403); });

  console.log('the memory');
  const x = async (epoch, since, changes, h) => (await A.post('api/sync', { epoch, since, changes }, h)).json();
  await test('two devices: what one writes the other gets, an outdated change is refused', async () => {
    const a = await x(null, 0, [{ c: 'book', k: 'b1', v: { progress: 0.1 } }, { c: 'nonsense', k: 'x', v: 1 }]);
    assert.strictEqual(a.accepted.length, 1);
    const b = await x(null, 0, []); assert.deepStrictEqual(b.changes.map((d) => d.v), [{ progress: 0.1 }]);
    const b2 = await x(b.epoch, b.rev, [{ c: 'book', k: 'b1', base: b.changes[0].rev, v: { progress: 0.5 } }]); assert.strictEqual(b2.accepted.length, 1);
    const a2 = await x(a.epoch, a.rev, [{ c: 'book', k: 'b1', base: a.accepted[0][2], v: { progress: 0.2 } }]);
    assert.strictEqual(a2.accepted.length, 0); assert.strictEqual(a2.changes[0].v.progress, 0.5);
  });
  await test('gzip on the way up, files, the word in the text samples', async () => {
    const r = await fetch(A.base + 'api/sync', { method: 'POST', headers: { 'X-Cozy-Shelves': '1', 'Content-Encoding': 'gzip' }, body: zlib.gzipSync('{"since":0}') }); assert.strictEqual(r.status, 200);
    const w = (p, body) => fetch(A.base + p, { method: 'PUT', body, headers: { 'X-Cozy-Shelves': '1' } });
    assert.strictEqual((await w('api/blob/text/b1', 'Im Anfang war der Leuchtturm am Meer')).status, 200);
    assert.strictEqual((await w('api/blob/covers/' + encodeURIComponent('../../x'), Buffer.from([0xff, 0xd8, 0xff, 0]))).status, 200);
    assert.strictEqual((await w('api/blob/nowhere/x', 'x')).status, 404);
    assert.deepStrictEqual((await (await A.get('api/blob/covers')).json()).map((f) => f.key), ['../../x']); assert(!fs.existsSync(path.join(tmp, 'x')));
    const img = await A.get('api/blob/covers/' + encodeURIComponent('../../x') + '?v=1'); assert.strictEqual(img.headers.get('content-type'), 'image/jpeg'); assert(/immutable/.test(img.headers.get('cache-control')));
    assert.deepStrictEqual((await (await A.get('api/search-text?q=leuchtturm')).json()).map((h) => h.id), ['b1']);
    assert.strictEqual((await w('api/blob/text/big', Buffer.alloc(3 * 1048576))).status, 413);
  });
  await test('deleted is remembered, a long name in any script has its place', async () => {
    const w = (p, o) => fetch(A.base + p, { headers: { 'X-Cozy-Shelves': '1' }, ...o }), list = async () => (await A.get('api/blob/paintings')).json();
    const name = 'Мой_длинный_вечер_у_маяка_на_берегу_северного_моря_зимой.png', at = 'api/blob/paintings/' + encodeURIComponent(name);
    assert.strictEqual((await w(at, { method: 'PUT', body: 'x' })).status, 200); assert.deepStrictEqual((await list()).map((f) => [f.key, f.gone]), [[name, undefined]]);
    await w(at, { method: 'DELETE' }); assert.deepStrictEqual((await list()).map((f) => [f.key, f.gone]), [[name, true]]);
    await w(at, { method: 'PUT', body: 'y' }); assert.deepStrictEqual((await list()).map((f) => f.gone), [undefined], 'painted again');
  });
  await test('an older copy of the data folder is noticed, a full disk promises nothing', async () => {
    const dir = path.join(tmp, 'data-old'), s = new State(dir).load();
    const one = await s.exchange({ changes: [{ c: 'book', k: 'b', v: { progress: 0.1 } }] }); fs.cpSync(dir, dir + '-copy', { recursive: true });
    const two = await s.exchange({ epoch: one.epoch, since: one.rev, changes: [{ c: 'book', k: 'b', base: 1, v: { progress: 0.9 } }] });
    const old = new State(dir + '-copy').load(), r = await old.exchange({ epoch: two.epoch, since: two.rev });
    assert.notStrictEqual(r.epoch, two.epoch); assert.strictEqual(r.changes.length, 1); assert.strictEqual(new State(dir + '-copy').load().epoch, r.epoch);
    const file = s.file; s.file = path.join(dir, 'nowhere', 'x'); const err = console.error; console.error = () => {};
    const ask = { epoch: two.epoch, since: two.rev, changes: [{ c: 'day', k: 'd', v: { seconds: 5 } }] };
    await assert.rejects(s.exchange(ask), { status: 503 }); s.file = file; console.error = err;
    await s.exchange(ask); assert.strictEqual(new State(dir).load().docs.get('day/d').v.seconds, 5, 'written once there is room again');
  });
  await test('a device (app/src/web/sync.js): a lost answer counts nothing twice, deletions wait for the server', async () => {
    const D = await start({ data: 'data-d' }), kept = new Map();
    globalThis.document = { baseURI: D.base }; globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
    const { Sync, remote } = await import(pathToFileURL(path.join(__dirname, '../app/src/web/sync.js')).href);
    const store = (data) => ({ data, get: (k) => data[k], save() {}, settled: async () => true });
    const device = () => { const lib = { books: {}, db: store({ history: [] }), stats: store({ days: {} }), notify() {}, notifyBook() {} }; const s = new Sync({ lib, settings: store({}), onSettings() {} }); s.soon = () => {}; return s; };
    const a = device(), b = device(), real = globalThis.fetch, warn = console.warn;
    a.lib.books.x = { id: 'x', folderId: 'srv-b', readingSeconds: 100, progress: 0.1 }; a.lib.stats.data.days.d = { seconds: 100, books: {} };
    assert(await a.run());
    a.lib.books.x.readingSeconds = 160; a.lib.stats.data.days.d.seconds = 160;
    globalThis.fetch = async (...x) => { await real(...x); throw new Error('the answer is lost'); }; console.warn = () => {};
    assert.strictEqual(await a.run(), false); await remote.del('posters', 'p1');
    globalThis.fetch = real; console.warn = warn;
    a.lib.books.x.readingSeconds = 170; a.lib.stats.data.days.d.seconds = 170;
    assert(await a.run()); assert(await b.run());
    assert.deepStrictEqual([a, b].map((s) => [s.lib.books.x.readingSeconds, s.lib.stats.data.days.d.seconds]), [[170, 170], [170, 170]]);
    assert(kept.has('cozy.deleted')); assert((await remote.list('posters')).gone.has('p1')); assert(!kept.has('cozy.deleted'));
    delete globalThis.document; delete globalThis.localStorage; await D.server.shutdown();
  });
  await test('a restart keeps everything, half a line at the end costs nothing', async () => {
    await A.server.shutdown();
    const file = path.join(tmp, 'data', 'state.jsonl'); fs.appendFileSync(file, '{"c":"book","k":"b2","re');
    const s = new State(path.join(tmp, 'data')).load(); assert.strictEqual(s.docs.get('book/b1').v.progress, 0.5);
    for (let i = 0; i < 2500; i++) { const rev = s.docs.get('book/b1').rev; await s.exchange({ epoch: s.epoch, since: s.rev, changes: [{ c: 'book', k: 'b1', base: rev, v: { progress: i } }] }); }
    await s.flush();
    assert(fs.readFileSync(file, 'utf8').split('\n').length < 1500, 'written new when it has grown');
    const t = new State(path.join(tmp, 'data')).load(); assert.strictEqual(t.docs.get('book/b1').v.progress, 2499); assert.strictEqual(t.rev, s.rev); assert.strictEqual(t.epoch, s.epoch);
  });

  console.log('merging two devices (app/src/web/sync-merge.js)');
  await test('fields, counters, lists with ids', () => {
    const base = { title: 'T', progress: 0.1, lastRead: 1, readingSeconds: 100, bookmarks: [{ id: 'a' }, { id: 'b' }, { id: 'c', note: '' }] };
    const mine = { ...base, progress: 0.3, lastRead: 5, readingSeconds: 160, bookmarks: [{ id: 'a' }, { id: 'c', note: '' }, { id: 'm' }] };
    const theirs = { ...base, title: 'Neu', progress: 0.2, lastRead: 3, readingSeconds: 130, bookmarks: [{ id: 'a' }, { id: 'b' }, { id: 'c', note: 'x' }, { id: 't' }] };
    const m = mergeDoc('book', base, mine, theirs);
    assert.strictEqual(m.title, 'Neu'); assert.strictEqual(m.progress, 0.3); assert.strictEqual(m.lastRead, 5); assert.strictEqual(m.readingSeconds, 190);
    assert.deepStrictEqual(m.bookmarks.map((x) => x.id).sort(), ['a', 'c', 'm', 't']); assert.strictEqual(m.bookmarks.find((x) => x.id === 'c').note, 'x');
    assert(equal(mergeDoc('book', base, theirs, mine), { ...m, bookmarks: mergeDoc('book', base, theirs, mine).bookmarks }), 'the same from the other side');
  });
  await test('a day counts up on both, not twice when the server had lost its memory', () => {
    const base = { seconds: 60, books: { x: 60 } }, a = { seconds: 90, books: { x: 90 } }, b = { seconds: 80, books: { x: 60, y: 20 } };
    assert.deepStrictEqual(mergeDoc('day', base, a, b), { seconds: 110, books: { x: 90, y: 20 } });
    assert.deepStrictEqual(mergeDoc('day', undefined, { seconds: 5, books: { x: 5 } }, { seconds: 7, books: { x: 7 } }), { seconds: 12, books: { x: 12 } });
    assert.strictEqual(mergeDoc('day', undefined, { seconds: 5, books: {} }, { seconds: 7, books: {} }, { reset: true }).seconds, 7);
  });
  await test('the history of both, the newest first; a new device takes the settings of the house', () => {
    const h = mergeDoc('history', undefined, [{ id: 'x', at: 5, type: 'open' }], [{ id: 'x', at: 9, type: 'open' }, { id: 'x', at: 5, type: 'open' }]);
    assert.deepStrictEqual(h.map((e) => e.at), [9, 5]);
    assert.strictEqual(mergeDoc('set', undefined, 'oak', 'marble'), 'marble'); assert.strictEqual(mergeDoc('set', 'oak', 'walnut', 'marble'), 'walnut');
    assert.deepStrictEqual(merge3({}, JSON.parse('{"__proto__":{"x":1},"a":1}'), { b: 2 }), { b: 2, a: 1 });
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
