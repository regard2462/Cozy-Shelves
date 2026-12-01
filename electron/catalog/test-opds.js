// Tests for the drawer "Eigene Quelle" (OPDS, e.g. the content server of calibre): the Basic and Digest login, an OPDS feed served
// by a small local server that behaves like calibre-server (navigation feed, newest, search template, downloads, Digest login), the
// paging, covers with a login, and that the login never goes to another host.
// Plain Node, only 127.0.0.1.  Run:  node electron/catalog/test-opds.js
'use strict';
const assert = require('assert');
const http = require('http');
const crypto = require('crypto');
const { parseChallenge, digestHeader, basicHeader, AuthCache } = require('./http-auth');
const { createNet } = require('./net');
const opds = require('./sources/opds');
const sources = require('./sources');

let passed = 0, failed = 0;
const queue = [];
const test = (name, fn) => queue.push([name, fn]);

test('the challenge of a server is read, the Digest answer matches the RFC example', () => {
  const ch = parseChallenge('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  assert.strictEqual(ch.scheme, 'digest'); assert.strictEqual(ch.nonce, 'dcd98b7102dd2f0e8b11d0f600bfb0c093');
  const h = digestHeader({ user: 'Mufasa', password: 'Circle Of Life' }, ch, 'GET', '/dir/index.html', 1, '0a4f113b');
  assert.ok(h.includes('response="6629fae49393a05397450978507c4ef1"'), h);
  assert.ok(h.includes('nc=00000001') && h.includes('qop=auth') && h.includes('opaque="5ccc069c403ebaf9f0171e9517f40e41"'));
  assert.strictEqual(parseChallenge('Basic realm="x"').scheme, 'basic');
  assert.strictEqual(parseChallenge('Bearer abc'), null);
  assert.strictEqual(basicHeader({ user: 'a', password: 'b' }), 'Basic YTpi');
  const c = new AuthCache();
  assert.ok(c.learn('http://h:1/x', 'Digest realm="calibre", nonce="n1", algorithm="MD5", qop="auth"'));
  const a = c.header('http://h:1/y?q=1', 'GET', { user: 'u', password: 'p' }), b = c.header('http://h:1/y?q=1', 'GET', { user: 'u', password: 'p' });
  assert.ok(/nc=00000001/.test(a) && /nc=00000002/.test(b), 'the counter goes up');
  assert.ok(/uri="\/y\?q=1"/.test(a));
  assert.strictEqual(c.header('http://other:1/', 'GET', { user: 'u', password: 'p' }), null, 'nothing is known about another origin');
});

// ------------------------------------------------------------ a server that behaves like calibre-server
const FEED = (title, body, extra = '') => `<?xml version='1.0' encoding='utf-8'?>\n<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/"><title>${title}</title><id>x</id>${extra}${body}</feed>`;
const BOOK = (n, formats = ['epub']) => `<entry><title>Buch ${n}</title><author><name>Autor ${n}</name></author><id>urn:uuid:${n}</id><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">SCHLAGWÖRTER: Test<br/></div></content>`
  + formats.map((f) => `<link type="${f === 'epub' ? 'application/epub+zip' : 'application/pdf'}" href="/get/${f}/${n}/lib" rel="http://opds-spec.org/acquisition"/>`).join('')
  + `<link type="image/jpeg" href="/get/thumb/${n}/lib" rel="http://opds-spec.org/thumbnail"/></entry>`;

/** mode: 'none' | 'digest' | 'basic'. Records every request. */
function server(mode, creds = { user: 'reader', password: 'secret' }) {
  const seen = [];
  const nonces = new Set();
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization || null, host: req.headers.host });
    const challenge = () => {
      const nonce = crypto.randomBytes(8).toString('hex'); nonces.add(nonce);
      res.writeHead(401, { 'WWW-Authenticate': mode === 'basic' ? 'Basic realm="calibre"' : `Digest realm="calibre", nonce="${nonce}", algorithm="MD5", qop="auth"` }); res.end();
    };
    if (mode !== 'none') {
      const a = req.headers.authorization || '';
      if (mode === 'basic') { if (a !== basicHeader(creds)) return challenge(); }
      else {
        const f = (k) => (new RegExp(`${k}=(?:"([^"]*)"|([^,\\s]*))`).exec(a) || [])[1] ?? (new RegExp(`${k}=([^,\\s]*)`).exec(a) || [])[1];
        if (!/^Digest /.test(a) || !nonces.has(f('nonce')) || f('username') !== creds.user) return challenge();
        const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
        const ha1 = md5(`${creds.user}:calibre:${creds.password}`), ha2 = md5(`GET:${f('uri')}`);
        if (f('uri') !== req.url || f('response') !== md5(`${ha1}:${f('nonce')}:${f('nc')}:${f('cnonce')}:auth:${ha2}`)) return challenge();
      }
    }
    const u = new URL(req.url, 'http://x');
    const send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
    const atom = (b) => send('application/atom+xml; charset=UTF-8', b);
    if (u.pathname === '/opds') return atom(FEED('calibre', `<link rel="search" type="application/atom+xml" href="/opds/search/{searchTerms}?library_id=lib"/><link rel="start" href="/opds"/>`
      + `<entry><title>Von Neue</title><id>n</id><content type="text">nach Datum</content><link type="application/atom+xml;type=feed;profile=opds-catalog" href="/opds/navcatalog/new?library_id=lib"/></entry>`
      + `<entry><title>Von Titel</title><id>t</id><link type="application/atom+xml;type=feed;profile=opds-catalog" href="/opds/navcatalog/title?library_id=lib"/></entry>`
      + `<entry><title>Von Autoren</title><id>a</id><link type="application/atom+xml;type=feed;profile=opds-catalog" href="/opds/navcatalog/authors?library_id=lib"/></entry>`));
    if (u.pathname === '/opds/navcatalog/new') return atom(FEED('Neue', BOOK(3, ['epub', 'pdf']) + BOOK(2) + BOOK(1)));
    if (u.pathname === '/opds/navcatalog/title') {
      const off = Number(u.searchParams.get('offset') || 0);
      const next = off === 0 ? `<link rel="next" type="application/atom+xml" href="/opds/navcatalog/title?offset=2"/>` : '';
      return atom(FEED('Titel', off === 0 ? BOOK(1) + BOOK(2) : BOOK(3) + BOOK(4), next));
    }
    if (u.pathname.startsWith('/opds/search/')) { const q = decodeURIComponent(u.pathname.slice(13)); return atom(FEED('Suche', q === 'Buch 2' ? BOOK(2) : '')); }
    if (u.pathname.startsWith('/get/thumb/')) return send('image/jpeg', Buffer.from('JPEGDATA'.repeat(10)));
    if (u.pathname.startsWith('/get/epub/')) return send('application/epub+zip', Buffer.from('PK' + 'epub'.repeat(500)));
    res.writeHead(404); res.end('no');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, port: srv.address().port, close: () => new Promise((r) => srv.close(r)) })));
}
const settingsFor = (cfg) => ({ get: (k) => (k === 'catalogOpds' ? cfg : null) });
const netFor = (settings) => createNet({ credentials: (u) => { const c = opds.configOf(settings); return c.user && new URL(u).origin === opds.originOf(settings) ? { user: c.user, password: c.password } : null; } });

test('the drawer is registered and says it needs settings', () => {
  const d = sources.describe().find((s) => s.id === 'opds');
  assert.ok(d && d.config === 'opds' && d.canSearch && d.browse.map((b) => b.id).join() === 'new,all');
  assert.strictEqual(opds.normalizeUrl('192.168.0.5:8080/opds'), 'http://192.168.0.5:8080/opds');
  assert.strictEqual(opds.normalizeUrl('https://x.org/opds'), 'https://x.org/opds');
  assert.strictEqual(opds.normalizeUrl('ftp://x'), ''); assert.strictEqual(opds.normalizeUrl(''), '');
});

test('without an address the drawer asks for one', async () => {
  const r = await opds.browse('new', { page: 1 }, { net: netFor(settingsFor({})), settings: settingsFor({}) });
  assert.deepStrictEqual(r.items, []); assert.ok(/Adresse/.test(r.note));
});

test('a server without a login: newest, all books with paging, search, download', async () => {
  const s = await server('none');
  try {
    const settings = settingsFor({ url: `http://127.0.0.1:${s.port}/opds` }), deps = { net: netFor(settings), settings };
    const n = await opds.browse('new', { page: 1 }, deps);
    assert.deepStrictEqual(n.items.map((i) => i.title), ['Buch 3', 'Buch 2', 'Buch 1']);
    assert.deepStrictEqual(n.items[0].formats.map((f) => f.type), ['epub', 'pdf']);
    assert.strictEqual(n.items[0].formats[0].url, `http://127.0.0.1:${s.port}/get/epub/3/lib`);
    assert.strictEqual(n.items[0].author, 'Autor 3'); assert.ok(/Test/.test(n.items[0].description));
    assert.strictEqual(n.items[0].cover, `http://127.0.0.1:${s.port}/get/thumb/3/lib`, 'no login: the page loads the cover itself');
    assert.strictEqual(n.hasMore, false);
    const a1 = await opds.browse('all', { page: 1 }, deps);
    assert.deepStrictEqual(a1.items.map((i) => i.title), ['Buch 1', 'Buch 2']); assert.strictEqual(a1.hasMore, true);
    const a2 = await opds.browse('all', { page: 2 }, deps);
    assert.deepStrictEqual(a2.items.map((i) => i.title), ['Buch 3', 'Buch 4']); assert.strictEqual(a2.hasMore, false);
    const f = await opds.search('Buch 2', { page: 1 }, deps);
    assert.deepStrictEqual(f.items.map((i) => i.title), ['Buch 2']);
    assert.ok(s.seen.some((r) => r.url.startsWith('/opds/search/Buch%202')), 'the search template is filled');
    assert.deepStrictEqual((await opds.search('nichts', { page: 1 }, deps)).items, []);
    const dl = await deps.net.raw(f.items[0].formats[0].url);
    assert.strictEqual(dl.status, 200); assert.ok(dl.buffer.toString().startsWith('PK'));
    assert.ok(s.seen.every((r) => !r.auth), 'no login was sent to a server that did not ask');
  } finally { await s.close(); }
});

for (const mode of ['digest', 'basic']) {
  test(`a server with ${mode} login: browse, search and download work, covers come embedded`, async () => {
    const s = await server(mode);
    try {
      const url = `http://127.0.0.1:${s.port}/opds`;
      const settings = settingsFor({ url, user: 'reader', password: 'secret' }), deps = { net: netFor(settings), settings };
      const n = await opds.browse('new', { page: 1 }, deps);
      assert.strictEqual(n.items.length, 3);
      assert.ok(/^data:image\/jpeg;base64,/.test(n.items[0].cover), 'covers are fetched with the login and embedded');
      assert.strictEqual((await opds.search('Buch 2', { page: 1 }, deps)).items.length, 1);
      const dl = await deps.net.raw(n.items[0].formats[0].url);
      assert.strictEqual(dl.status, 200); assert.ok(dl.buffer.length > 1000);
      const bad = settingsFor({ url, user: 'reader', password: 'wrong' });
      await assert.rejects(() => opds.browse('new', { page: 1 }, { net: netFor(bad), settings: bad }), /Anmeldung/);
      const none = settingsFor({ url });
      await assert.rejects(() => opds.browse('new', { page: 1 }, { net: netFor(none), settings: none }), /Anmeldung/);
    } finally { await s.close(); }
  });
}

test('the login goes only to the server of the entered address', async () => {
  const a = await server('digest'), b = await server('none');
  try {
    const settings = settingsFor({ url: `http://127.0.0.1:${a.port}/opds`, user: 'reader', password: 'secret' });
    const net = netFor(settings);
    await opds.browse('new', { page: 1 }, { net, settings });
    const r = await net.raw(`http://127.0.0.1:${b.port}/get/epub/1/lib`);
    assert.strictEqual(r.status, 200);
    assert.ok(b.seen.length === 1 && !b.seen[0].auth, 'another port is another origin: no login');
  } finally { await a.close(); await b.close(); }
});

test('a feed that only lists other feeds gives the books of the first of them; a wrong address says so', async () => {
  const s = await server('none');
  try {
    // /opds/navcatalog/authors does not exist (404): the start feed has navigation only, "all" takes the title feed
    const settings = settingsFor({ url: `http://127.0.0.1:${s.port}/opds` }), deps = { net: netFor(settings), settings };
    assert.ok((await opds.browse('all', { page: 1 }, deps)).items.length >= 1);
    const wrong = settingsFor({ url: `http://127.0.0.1:${s.port}/get/thumb/1/lib` });
    await assert.rejects(() => opds.browse('new', { page: 1 }, { net: netFor(wrong), settings: wrong }), /OPDS/);
  } finally { await s.close(); }
});

(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('  ok   ' + name); }
    catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e.stack || e).toString().split('\n').slice(0, 14).join('\n       ')); }
  }
  console.log(`\nopds: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
