#!/usr/bin/env node
// Unit tests of small pieces of the interface that run without Electron (Cozy Shelves 0.8). Run: node app/src/ui/__tests__/run.js
//   the placeholders of the texts (core/i18n.js): a book title with a dollar sign in it stays as it is
//   numbers and dates in the language of the interface (reading browser, Fernleihe)
//   the German texts of the interface: no dash as punctuation (the style rule of the project)
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const importApp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok  ', name); }
  catch (e) { failed++; console.log('  FAIL', name, '\n', e?.stack || e); }
}
// the modules only need the document when a language is set
globalThis.document = globalThis.document || { documentElement: {} };

(async () => {
  const I = await importApp('app/src/core/i18n.js');
  const U = await importApp('app/src/ui/browser/util.js');
  const R = await importApp('app/src/ui/browser/reader.js');

  console.log('placeholders of the texts (core/i18n.js)');
  await test('a value with "$&", "$\'", "$$" and "$1" is put in as it is', () => {
    const title = 'Rock $& Roll $\' and $$ $1 $<x>';
    const s = I.t('hud.inBasket', { title });
    assert(s.includes(title), s);
    assert.strictEqual(s, `„${title}“ liegt im Korb. <kbd>B</kbd> öffnet den Korb.`);
    assert.strictEqual(I.tr({ de: 'Hallo {x}', en: 'Hello {x}' }, { x: 'A$&B' }), 'Hallo A$&B');
  });
  await test('a value that contains the placeholder itself is not filled twice', () => {
    assert.strictEqual(I.tr({ de: '{a} und {b}' }, { a: '{b}', b: 'B' }), '{b} und B');
  });
  await test('every occurrence of a placeholder is filled, numbers and missing values included', () => {
    assert.strictEqual(I.tr({ de: '{n} von {n}, {m}' }, { n: 3, m: undefined }), '3 von 3, undefined');
    assert.strictEqual(I.t('hud.scanning', { done: 1, total: 20 }), 'Bücher werden einsortiert: 1 / 20');
    assert.strictEqual(I.t('unknown.key'), 'unknown.key');
  });

  console.log('numbers and dates in the language of the interface');
  await test('reading browser: file sizes with the decimal separator of the language', () => {
    assert.strictEqual(U.formatBytes(2.4 * 1048576), '2,4 MB');
    assert.strictEqual(U.formatBytes(2.4 * 1048576, 'en'), '2.4 MB');
    assert.strictEqual(U.formatBytes(24 * 1048576, 'en'), '24 MB');
    assert.strictEqual(U.formatBytes(512 * 1024, 'en'), '512 KB');
    assert.strictEqual(U.decimal('de'), ','); assert.strictEqual(U.decimal('en'), '.');
  });
  await test('reader mode: the date of an article in German and in English', () => {
    const d = new Date(2026, 9, 14, 12).toISOString();
    assert.strictEqual(R.formatDate(d), '14. Oktober 2026');
    assert.strictEqual(R.formatDate(d, 'en'), '14 October 2026');
    assert.strictEqual(R.formatDate('not a date', 'en'), '');
  });

  console.log('finding a book without typing (core/facets.js)');
  const F = await importApp('app/src/core/facets.js');
  await test('the name an author is filed under', () => {
    const is = (a, b) => assert.strictEqual(F.surnameFirst(a), b);
    is('Thomas Mann', 'Mann, Thomas'); is('Mann, Thomas', 'Mann, Thomas'); is('García Márquez, Gabriel', 'García Márquez, Gabriel');
    is('Thomas Mann, Heinrich Mann', 'Mann, Thomas'); is('Terry Pratchett & Neil Gaiman', 'Pratchett, Terry'); is('Homer', 'Homer'); is('', '');
    is('Martin Luther King, Jr.', 'King, Martin Luther'); is('van Gogh, Vincent', 'van Gogh, Vincent');
  });
  await test('the letters of titles: articles, accents, digits', () => {
    const l = (t) => F.lettersOf(F.titleKey(t));
    assert.deepStrictEqual(['Der Zauberberg', 'The Hobbit', 'Ödipus', '„Effi Briest“', '1984', 'Война и мир', 'Die', "L'Étranger"].map(l), ['za', 'ho', 'od', 'ef', '#', '#', 'di', 'le']);
  });
  await test('ten thousand books narrowed down, the numbers add up', () => {
    const books = [];
    for (let i = 0; i < 10000; i++) books.push({ id: 'b' + i, title: `Buch ${i}`, author: `Vor ${String.fromCharCode(65 + i % 26)}${String.fromCharCode(97 + i % 7)}name`, department: 'D' + i % 12, shelf: 'S' + i % 5, language: i % 3 ? 'de' : 'en', year: 1900 + i % 120, progress: i % 50 ? 0 : 1 });
    const index = F.indexBooks(books), all = F.narrow(index);
    assert.strictEqual(all.hits.length, 10000);
    assert.strictEqual([...all.letters.values()].reduce((a, b) => a + b, 0), 10000);
    for (const f of ['department', 'language', 'decade', 'status']) assert.strictEqual(all.facets[f].reduce((a, x) => a + x[1], 0), 10000, f);
    const t = performance.now();
    const one = F.narrow(index, { department: 'D3', letter: 'd' }), two = F.narrow(index, { department: 'D3', letter: 'dd' });
    assert(performance.now() - t < 250, 'slow');
    assert(one.hits.every((e) => e.department === 'D3' && e.byAuthor[0] === 'd') && one.hits.length > 0);
    // the promise of a number is kept: choosing a value leaves exactly as many books as it said
    for (const [v, n] of one.facets.language) assert.strictEqual(F.narrow(index, { department: 'D3', letter: 'd', language: v }).hits.length, n);
    for (const [v, n] of one.facets.department) assert.strictEqual(F.narrow(index, { department: v, letter: 'd' }).hits.length, n);
    assert.strictEqual(one.second.get('dd') || 0, two.hits.length);
    assert.strictEqual(one.facets.department.length > 1, true);
    assert.strictEqual(new Set(F.order(one.hits, 'chance', 5)).size, one.hits.length);
  });

  console.log('the quality "Automatisch" (core/graphics-auto.js)');
  const G = await importApp('app/src/core/graphics-auto.js');
  await test('the first guess by the name of the chip', () => {
    const is = (g, t, c) => assert.strictEqual(G.guessTier(g, c), t, g);
    is('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11)', 'high'); is('ANGLE (Intel, Intel(R) UHD Graphics 620)', 'low'); is('Apple M2', 'medium'); is('Apple M3 Pro', 'high');
    is('ANGLE (AMD, AMD Radeon RX 6600)', 'high'); is('Google SwiftShader', 'low'); is('', 'medium'); is('Something New 9000', 'medium');
  });
  await test('slow frames: fewer pixels first, then a preset lower, never below the last one', () => {
    let a = { tier: 'high', scale: 1 };
    const slow = { median: 26, work: 5, n: 100, cap: 60 }, seen = [];
    for (let i = 0; i < 20; i++) { const n = G.nextAuto(a, slow); if (!n) break; a = n; seen.push(`${a.tier} ${a.scale}`); }
    assert.deepStrictEqual(seen, ['high 0.85', 'high 0.7', 'high 0.6', 'medium 1', 'medium 0.85', 'medium 0.7', 'medium 0.6', 'low 1', 'low 0.85', 'low 0.7', 'low 0.6']);
    assert.strictEqual(G.nextAuto({ tier: 'high', scale: 1 }, { median: 17, work: 5, n: 100, cap: 60 }), null, 'fast enough');
    assert.strictEqual(G.nextAuto({ tier: 'high', scale: 1 }, { median: 34, work: 5, n: 100, cap: 30 }), null, 'a cap of 30 is no slowness');
    assert.strictEqual(G.nextAuto({ tier: 'high', scale: 1 }, { ...slow, n: 10 }), null, 'too little to say');
    assert.strictEqual(G.nextAuto({ tier: 'high', scale: 1 }, { median: 26, work: 24, n: 100, cap: 60 }).tier, 'medium', 'the processor is the brake');
  });
  await test('better only at a start, after three easy sessions, and not to a preset that failed', () => {
    assert.strictEqual(G.startAuto({ tier: 'medium', scale: 0.7, gpu: 'x', wins: 3 }, 'x').scale, 0.85);
    assert.strictEqual(G.startAuto({ tier: 'medium', scale: 1, gpu: 'x', wins: 3 }, 'x').tier, 'high');
    assert.strictEqual(G.startAuto({ tier: 'medium', scale: 1, gpu: 'x', wins: 3, failed: ['high'] }, 'x').tier, 'medium');
    assert.strictEqual(G.startAuto({ tier: 'low', scale: 0.6, gpu: 'x', wins: 0 }, 'NVIDIA RTX 4070').tier, 'high', 'another chip');
    const fixed = { graphics: { quality: 'low' } }; assert.strictEqual(G.effectiveSettings(fixed), fixed);
    assert.strictEqual(G.effectiveSettings({ graphics: { quality: 'auto', auto: { tier: 'low', scale: 0.7 }, resolutionScale: 1 } }).graphics.quality, 'low');
  });

  console.log('posters on the walls (core/poster-math.js)');
  const M = await importApp('app/src/core/poster-math.js');
  const poster = (id, u, more = {}) => ({ id, img: 'i', wall: 'w', u, y: 2, w: 1, ratio: 1, rot: 0, ...more });
  await test('turning and overlapping, also at 45 degrees', () => {
    assert.strictEqual(M.turn(270), -90); assert.strictEqual(M.nextEighth(10), 45); assert.strictEqual(M.nextEighth(45), 90); assert.strictEqual(M.nextEighth(45, -1), 0);
    assert(M.overlap(poster('a', 1), poster('b', 1.9))); assert(!M.overlap(poster('a', 1), poster('b', 2.1)));
    // a square on its corner reaches further to the side, but not into the corner of its neighbour
    assert(M.overlap(poster('a', 1, { rot: 45 }), poster('b', 2.1))); assert(!M.overlap(poster('a', 1, { rot: 45 }), poster('b', 1.95, { y: 2.95 })));
    assert(!M.overlap(poster('a', 1), poster('b', 1, { wall: 'other' })));
  });
  await test('above and below: one step passes the next sheet that touches', () => {
    const list = [poster('a', 1), poster('far', 9), poster('b', 1.5), poster('c', 1.2)], ids = (l) => l.map((p) => p.id).join(' ');
    assert.strictEqual(ids(M.restack(list, 'a', 1)), 'far b a c'); assert.strictEqual(ids(M.restack(list, 'a', Infinity)), 'far b c a'); assert.strictEqual(ids(M.restack(list, 'c', -1)), 'a far c b');
    assert.strictEqual(M.restack(list, 'far', 1), list); assert.deepStrictEqual(M.canRestack(list, 'a'), { up: true, down: false });
    assert.deepStrictEqual([...M.layersOf(list).values()], [0, 0, 1, 2]);
  });
  await test('a bare wall: no poster, no lamp, no furniture and no door where the sheet would hang', () => {
    const wall = { len: 10, y0: 1, y1: 4, parts: [{ u0: 0, u1: 6, y0: 1, y1: 4 }], blocks: [{ u0: 3, u1: 3.4, y0: 1.8, y1: 2.2 }] }, sheet = (u) => poster('n', u, { w: 0.45, ratio: 1.4 });
    assert(M.bare(sheet(1), wall, [])); assert(!M.bare(sheet(3), wall, []), 'a lamp'); assert(!M.bare(sheet(6.1), wall, []), 'a window');
    assert(!M.bare(sheet(1), wall, [poster('a', 1.5)]), 'a poster'); assert(M.bare(sheet(1), wall, [poster('a', 2.5), poster('b', 1, { wall: 'other' })]));
  });
  await test('what the settings hold is checked', () => {
    assert.deepStrictEqual(M.cleanPosters('x'), []);
    assert.strictEqual(M.cleanPosters([poster('a', 1), poster('a', 2), poster('b', NaN), null, poster('c', 1, { w: 99, rot: 725 })]).map((p) => `${p.id} ${p.w} ${p.rot}`).join(), 'a 1 0,c 4 5');
  });

  console.log('a library larger than the room (world/halls.js)');
  const H = await importApp('app/src/world/halls.js');
  await test('every book stands in exactly one hall, small departments share a case', () => {
    const PER = 6, CAP = 16;
    for (const [n, per] of [[3, 3000], [40, 250], [900, 11]]) {
      const deps = Array.from({ length: n }, (_, d) => ({ id: 'd' + d, name: 'Abt ' + d, nameEn: 'Dep ' + d, count: per, shelves: [{ name: 'S', bookIds: Array.from({ length: per }, (_, i) => `${d}-${i}`) }] }));
      const rows = (d) => d.shelves.flatMap((s) => { const out = []; for (let i = 0; i < s.bookIds.length; i += 30) out.push({ shelf: s.name, first: !i, ids: s.bookIds.slice(i, i + 30) }); return out; });
      const merged = H.mergeSmall(deps, (d) => rows(d).length, PER);
      const plans = H.splitLarge(merged.map((dep) => { const r = rows(dep); return { dep, rows: r, cases: Math.ceil(r.length / PER) }; }), CAP, PER);
      const halls = H.describe(H.divide(plans, CAP)), all = halls.flatMap((h) => h.ids());
      assert.strictEqual(all.length, n * per); assert.strictEqual(new Set(all).size, n * per);
      assert(H.divide(plans, CAP).every((h) => h.reduce((a, p) => a + p.cases, 0) <= CAP));
      const last = 'Abt ' + (n - 1), at = H.hallOf(halls, last);
      assert(halls[at].ids().some((id) => id.startsWith(`${n - 1}-`)), 'the way to a department');
    }
  });

  console.log('DjVu (vendor-src/foliate-js/djvu.js)');
  const D = await importApp('vendor-src/foliate-js/djvu.js');
  await test('words become lines, columns stay apart', () => {
    const w = (t, x, y) => ({ t, x, y, w: t.length * 10, h: 12 });
    assert.deepStrictEqual(D.linesOf([w('Der', 0, 0), w('Turm', 40, 1), w('rechts', 300, 0), w('steht', 0, 20), { t: ' ', x: 0, y: 40, w: 5, h: 5 }]).map((l) => l.t), ['Der Turm', 'rechts', 'steht']);
  });

  console.log('the detailed world map (ui/worldmap/vector-style.js)');
  const V = await importApp('app/src/ui/worldmap/vector-style.js');
  const { validateStyleMin } = await import('@maplibre/maplibre-gl-style-spec');
  await test('the style is valid in every theme and language, one bad layer would leave no map at all', () => {
    for (const theme of ['light', 'sepia', 'dark']) for (const lang of ['de', 'en']) {
      const s = V.vectorStyle(theme, lang);
      assert.deepStrictEqual(validateStyleMin(s).map((e) => e.message), [], theme + ' ' + lang);
      assert(!/undefined/.test(JSON.stringify(s)) && s.layers.every((l) => Object.values({ ...l.paint, ...l.layout }).every((v) => v !== undefined)));
      assert(JSON.stringify(s).includes('name:' + lang) && !JSON.stringify(s).includes(lang === 'de' ? 'name:en' : 'name:de'));
    }
  });

  console.log('the German texts of the interface');
  await test('no dash as punctuation in a German text of the panels', () => {
    const dirs = [path.join(ROOT, 'app', 'src', 'ui'), path.join(ROOT, 'app', 'src', 'i18n'), path.join(ROOT, 'app', 'src', 'input')];
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'tests') walk(p); } else if (p.endsWith('.js')) files.push(p); } };
    for (const d of dirs) walk(d);
    const bad = [];
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      // the German text is the first argument of T('…', '…') and tr({ de: '…' }), or the value of a key in i18n/de.js
      for (const m of src.matchAll(/(?:\bT\(|\bde:\s*)(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
        if (/\s[–—]\s/.test(m[2])) bad.push(path.relative(ROOT, f) + ': ' + m[2].slice(0, 80));
      }
    }
    assert.deepStrictEqual(bad, []);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
