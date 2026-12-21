#!/usr/bin/env node
// Tests of what keeps ten thousand books light: scale.js and the background writes of store.js. Run: node electron/library/test-scale.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IdQueue, Notifier, Breather, IndexBy, pool, lazyWait } = require('./scale');
const { Store } = require('../store');
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { failed++; console.log('  FAIL', name, '\n', e?.stack || e); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await test('the queue: in order, twice the same id, a hundred thousand at once', () => {
    const q = new IdQueue(['a', 'b', 'a']);
    assert.strictEqual(q.shift(), 'a'); assert(q.includes('a')); q.unshift('z');
    assert.deepStrictEqual([...q], ['z', 'b', 'a']); assert.strictEqual(q.length, 3);
    assert.deepStrictEqual([q.shift(), q.shift(), q.shift(), q.shift()], ['z', 'b', 'a', undefined]); assert(!q.includes('a'));
    const t = Date.now();
    for (let i = 0; i < 100000; i++) q.push('x' + i);
    for (let i = 0; i < 100000; i++) { assert(q.includes('x' + i)); if (q.shift() !== 'x' + i) throw new Error('order'); }
    assert(Date.now() - t < 2000);
  });
  await test('updates: soon for the reader, seldom while thousands are read in', async () => {
    assert.strictEqual(lazyWait(10), 250); assert.strictEqual(lazyWait(1e6), 15000);
    let n = 0; const big = new Notifier(() => n++, { max: 2000, count: () => 10000 });
    for (let i = 0; i < 20; i++) { big.change(true); await sleep(15); }
    assert.strictEqual(n, 0, 'a lazy change waits'); big.change(); await sleep(330); assert.strictEqual(n, 1, 'one that matters does not');
    big.change(true); big.settle(); await sleep(330); assert.strictEqual(n, 2, 'at the end the rest goes out'); big.stop();
  });
  await test('a pool keeps the order and its size; a breath lets timers run', async () => {
    let now = 0, most = 0;
    const out = await pool([5, 1, 4, 2, 3], 2, async (x) => { most = Math.max(most, ++now); await sleep(x); now--; return x * 2; });
    assert.deepStrictEqual(out, [10, 2, 8, 4, 6]); assert.strictEqual(most, 2);
    let ticks = 0; const timer = setInterval(() => ticks++, 1), b = new Breather(3), end = Date.now() + 60;
    while (Date.now() < end) await b.turn();
    clearInterval(timer); assert(ticks > 5, 'ticks ' + ticks);
  });
  await test('the index finds by its key and learns new records', () => {
    const list = [{ id: 1, s: 'a' }, { id: 2, s: 'b' }], ix = new IndexBy(() => list, (b) => b.s);
    assert.deepStrictEqual([...ix.ids({ s: 'a' })], [1]); ix.add({ id: 3, s: 'a' }); assert.deepStrictEqual([...ix.ids({ s: 'a' })], [1, 3]); assert.strictEqual(ix.ids({ s: 'zz' }).length, 0);
  });
  await test('a store: written in the background, and the flush at the end always wins', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cozy-store-')), file = path.join(dir, 's.json'), read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
    const s = new Store(file, { a: 0 }), big = 'x'.repeat(3e6);
    s.set('big', big); s.set('a', 1);
    const end = Date.now() + 5000; while (!fs.existsSync(file) && Date.now() < end) await sleep(20);
    assert.strictEqual(read().a, 1);
    for (let i = 0; i < 8; i++) { s.set('a', 10 + i); await sleep(60 + i * 60); s.data.a = 100 + i; s.flush(); assert.strictEqual(read().a, 100 + i); }
    await sleep(900);
    assert.strictEqual(read().a, 107, 'a write that was under way does not bring the old state back');
    assert.deepStrictEqual(fs.readdirSync(dir), ['s.json'], 'nothing is left lying about'); fs.rmSync(dir, { recursive: true });
  });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
