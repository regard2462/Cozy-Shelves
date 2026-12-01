// Unit tests of electron/net-util.js and electron/shutdown.js against a local http server. Plain node, no Electron.
'use strict';
const http = require('http');
const assert = require('assert');
const NU = require('./net-util');
const shutdown = require('./shutdown');

let passed = 0, failed = 0;
async function t(name, fn) {
  try { await fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + (e && e.stack || e)); }
}
const rejects = async (p, check) => { let err; try { await p; } catch (e) { err = e; } assert(err, 'expected a rejection'); check(err); };

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/ok') { res.setHeader('content-type', 'text/plain; charset=utf-8'); res.end('hello ' + (req.headers['user-agent'] || '')); }
  else if (u.pathname === '/json') { res.setHeader('content-type', 'application/json'); res.end('{"a":1}'); }
  else if (u.pathname === '/badjson') res.end('nope');
  else if (u.pathname === '/404') { res.statusCode = 404; res.end('missing'); }
  else if (u.pathname === '/big') { res.end(Buffer.alloc(5000, 97)); }
  else if (u.pathname === '/bigchunked') { res.write(Buffer.alloc(3000, 97)); setTimeout(() => res.end(Buffer.alloc(3000, 97)), 20); }
  else if (u.pathname === '/slow') { setTimeout(() => res.end('late'), 600); }
  else if (u.pathname === '/slowbody') { res.write('start'); setTimeout(() => res.end('late'), 600); }
  else if (u.pathname === '/redir') { const n = +u.searchParams.get('n') || 0; res.statusCode = 302; res.setHeader('location', n > 1 ? '/ok' : '/redir?n=' + (n + 1)); res.end(); }
  else if (u.pathname === '/loop') { res.statusCode = 302; res.setHeader('location', '/loop'); res.end(); }
  else if (u.pathname === '/post303') { res.statusCode = 303; res.setHeader('location', '/method'); res.end(); }
  else if (u.pathname === '/method') res.end(req.method);
  else { res.statusCode = 500; res.end(); }
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;

  await t('text, json and buffer helpers; the default user agent has no personal data', async () => {
    const r = await NU.fetchText(base + '/ok', { ua: NU.APP_UA });
    assert.strictEqual(r.ok, true); assert.strictEqual(r.status, 200);
    assert.strictEqual(r.text, 'hello ' + NU.APP_UA);
    assert.deepStrictEqual(await NU.fetchJson(base + '/json'), { a: 1 });
    assert.strictEqual((await NU.fetchBuffer(base + '/ok')).toString().startsWith('hello Mozilla/5.0'), true);
    for (const ua of [NU.BROWSER_UA, NU.WIKI_UA, NU.APP_UA]) assert(!/@|Users|mail/i.test(ua), ua);
  });

  await t('http status: fetchRaw returns it, fetchJson throws kind http with the old message', async () => {
    const r = await NU.fetchRaw(base + '/404');
    assert.strictEqual(r.ok, false); assert.strictEqual(r.status, 404);
    await rejects(NU.fetchJson(base + '/404'), (e) => { assert(e instanceof NU.NetError); assert.strictEqual(e.kind, 'http'); assert.strictEqual(e.status, 404); assert.strictEqual(e.message, `HTTP 404 for ${base}/404`); });
    await rejects(NU.fetchJson(base + '/badjson'), (e) => { assert.strictEqual(e.kind, 'parse'); assert.strictEqual(e.message, `invalid JSON from ${base}/badjson`); });
  });

  await t('size cap: declared length and a streamed body both throw too-large; truncate cuts instead', async () => {
    await rejects(NU.fetchRaw(base + '/big', { maxBytes: 1000 }), (e) => { assert.strictEqual(e.kind, 'too-large'); assert(/^response too large \(5000 > 1000 bytes\) for /.test(e.message), e.message); });
    await rejects(NU.fetchRaw(base + '/bigchunked', { maxBytes: 4000 }), (e) => { assert.strictEqual(e.kind, 'too-large'); assert(/^response too large \(> 4000 bytes\) for /.test(e.message), e.message); });
    await rejects(NU.fetchRaw(base + '/big', { maxBytes: 1000, terse: true }), (e) => assert.strictEqual(e.message, 'response too large'));
    const r = await NU.fetchRaw(base + '/big', { maxBytes: 1000, truncate: true });
    assert.strictEqual(r.buffer.length, 1000); assert.strictEqual(r.truncated, true);
    assert.strictEqual((await NU.fetchRaw(base + '/big', { maxBytes: 5000 })).buffer.length, 5000);
  });

  await t('timeout covers the headers and the body; message is the old one', async () => {
    await rejects(NU.fetchRaw(base + '/slow', { timeout: 150 }), (e) => { assert.strictEqual(e.kind, 'timeout'); assert.strictEqual(e.message, 'timeout after 150 ms'); });
    await rejects(NU.fetchRaw(base + '/slowbody', { timeout: 150 }), (e) => { assert.strictEqual(e.kind, 'timeout'); assert.strictEqual(e.message, 'timeout after 150 ms'); });
    assert.strictEqual((await NU.fetchText(base + '/slow', { timeout: 2000 })).text, 'late');
  });

  await t('redirects are followed by hand, the limit returns the last redirect answer, a 303 becomes GET', async () => {
    const r = await NU.fetchRaw(base + '/redir');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.redirects, 3); assert.strictEqual(r.url, base + '/ok');
    const l = await NU.fetchRaw(base + '/loop', { maxRedirects: 3 });
    assert.strictEqual(l.status, 302); assert.strictEqual(l.redirects, 3); assert.strictEqual(l.redirectLimit, true); assert.strictEqual(l.ok, false);
    const none = await NU.fetchRaw(base + '/redir', { maxRedirects: 0 });
    assert.strictEqual(none.status, 302); assert.strictEqual(none.redirectLimit, true);
    const p = await NU.fetchText(base + '/post303', { method: 'POST', body: 'x' });
    assert.strictEqual(p.text, 'GET');
  });

  await t('abort: a signal aborted before or during the request gives kind aborted', async () => {
    const pre = new AbortController(); pre.abort();
    await rejects(NU.fetchRaw(base + '/ok', { signal: pre.signal }), (e) => assert.strictEqual(e.kind, 'aborted'));
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 100);
    const t0 = Date.now();
    await rejects(NU.fetchRaw(base + '/slow', { timeout: 5000, signal: ctrl.signal }), (e) => { assert.strictEqual(e.kind, 'aborted'); assert.strictEqual(e.message, 'aborted'); });
    assert(Date.now() - t0 < 500, 'abort must not wait for the server');
    const ctrl2 = new AbortController();
    setTimeout(() => ctrl2.abort(), 100);
    await rejects(NU.fetchRaw(base + '/slowbody', { timeout: 5000, signal: ctrl2.signal }), (e) => assert.strictEqual(e.kind, 'aborted'));
  });

  await t('network errors keep their message and get kind network; only web addresses are fetched', async () => {
    const dead = http.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r));
    const port = dead.address().port; await new Promise((r) => dead.close(r));
    await rejects(NU.fetchRaw(`http://127.0.0.1:${port}/`, { timeout: 2000 }), (e) => { assert(e instanceof NU.NetError); assert.strictEqual(e.kind, 'network'); assert(e.message.length > 0); assert(e.cause); });
    await rejects(NU.fetchRaw('file:///etc/passwd'), (e) => { assert.strictEqual(e.kind, 'network'); assert(/^not a web address: /.test(e.message)); });
    await rejects(NU.fetchRaw('app://lesesaal/x'), (e) => assert(/^not a web address: /.test(e.message)));
  });

  await t('fetchImpl: an injected fetch is used, opaque redirects fall back to follow', async () => {
    let seen = [];
    const fake = async (url, init) => { seen.push(init.redirect); return init.redirect === 'manual' ? { type: 'opaqueredirect', status: 0, headers: new Headers(), body: null } : new Response('done', { status: 200 }); };
    const r = await NU.fetchText('https://example.test/a', { fetchImpl: fake });
    assert.strictEqual(r.text, 'done'); assert.deepStrictEqual(seen, ['manual', 'follow']);
  });

  await t('withDeadline: result, timeout message, caller signal, timer cleaned up', async () => {
    assert.strictEqual(await NU.withDeadline(500, async () => 7), 7);
    await rejects(NU.withDeadline(50, (s) => new Promise((_, rej) => s.addEventListener('abort', () => rej(s.reason)))), (e) => assert.strictEqual(e.message, 'timeout'));
    await rejects(NU.withDeadline(50, (s) => new Promise((_, rej) => s.addEventListener('abort', () => rej(s.reason))), { message: 'Zeitüberschreitung' }), (e) => assert.strictEqual(e.message, 'Zeitüberschreitung'));
    const c = new AbortController();
    setTimeout(() => c.abort(new Error('mine')), 20);
    await rejects(NU.withDeadline(5000, (s) => new Promise((_, rej) => s.addEventListener('abort', () => rej(s.reason))), { signal: c.signal }), (e) => assert.strictEqual(e.message, 'mine'));
  });

  // ---- shutdown registry ----
  await t('shutdown: steps run by order, then registration; a failing step does not stop the rest', () => {
    shutdown._reset();
    const log = []; const logs = { error: (...a) => log.push(['e', ...a]), warn: (...a) => log.push(['w', ...a]) };
    const seq = [];
    shutdown.register('flush-b', () => seq.push('flush-b'), { order: shutdown.ORDER.FLUSH });
    shutdown.register('db', () => seq.push('db'), { order: shutdown.ORDER.DB });
    shutdown.register('boom', () => { throw new Error('bad'); }, { order: shutdown.ORDER.NETWORK });
    shutdown.register('work', () => seq.push('work'), { order: shutdown.ORDER.WORK });
    shutdown.register('net', () => seq.push('net'), { order: shutdown.ORDER.NETWORK });
    shutdown.register('flush-a', () => seq.push('flush-a'), { order: shutdown.ORDER.FLUSH });
    assert.deepStrictEqual(shutdown.plan(), ['boom', 'net', 'work', 'flush-b', 'flush-a', 'db']);
    const rep = shutdown.run({ log: logs });
    assert.deepStrictEqual(seq, ['net', 'work', 'flush-b', 'flush-a', 'db']);
    assert.strictEqual(rep.ran.find((s) => s.name === 'boom').ok, false);
    assert(log.some((l) => l[0] === 'e' && l[2] === 'boom'), 'failure is logged');
    seq.length = 0; shutdown.run({ log: logs });          // a second quit request runs the steps again
    assert.strictEqual(seq.length, 5);
  });

  await t('shutdown: over-budget step is logged, async rejection is logged, runAsync waits up to the budget', async () => {
    shutdown._reset();
    const log = []; const logs = { error: (...a) => log.push(['e', ...a]), warn: (...a) => log.push(['w', ...a]) };
    shutdown.register('slow', () => { const t0 = Date.now(); while (Date.now() - t0 < 30); }, { budgetMs: 5 });
    shutdown.register('rej', () => Promise.reject(new Error('async bad')), { order: 11 });
    shutdown.run({ log: logs });
    await new Promise((r) => setTimeout(r, 20));
    assert(log.some((l) => l[0] === 'w' && /slow took/.test(l[1])));
    assert(log.some((l) => l[0] === 'e' && l[2] === 'rej'));
    shutdown._reset(); log.length = 0;
    const seq = [];
    shutdown.register('hang', () => new Promise(() => {}), { order: 1, budgetMs: 40 });
    shutdown.register('after', () => seq.push('after'), { order: 2 });
    const t0 = Date.now();
    await shutdown.runAsync({ log: logs });
    assert(Date.now() - t0 < 400); assert.deepStrictEqual(seq, ['after']);
    assert(log.some((l) => l[0] === 'w' && /did not finish/.test(l[1])));
  });

  await t('shutdown.hook: without a registry the module falls back to the app before-quit event', () => {
    const handlers = []; const app = { on: (ev, fn) => { if (ev === 'before-quit') handlers.push(fn); } };
    let n = 0;
    shutdown.hook(null, app)('x', () => { n++; throw new Error('ignored'); });
    const ce = console.error; console.error = () => {};
    try { handlers[0](); } finally { console.error = ce; }
    assert.strictEqual(n, 1);
    const own = () => 'own'; assert.strictEqual(shutdown.hook(own, app), own);
  });

  server.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
