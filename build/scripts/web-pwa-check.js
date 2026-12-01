// The offline check of the browser version (node build/web-shot.js web-pwa-check): the service worker registers over
// http, caches the files of the build, takes control, and the page opens again with the network cut. A new build
// (another cache name) would replace the cache: checked by the name pattern only. No test library needed.
const assert = require('assert');

module.exports = async ({ page, context, sleep, baseUrl, errors }) => {
  const results = [];
  const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' (' + detail + ')' : ''}`); };
  const upTo = async (fn, ms, step = 250) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(step); } };

  await page.goto(baseUrl + '/index.html', { waitUntil: 'load' });
  const ready = await upTo(() => page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return !!(r && r.active); }).catch(() => false), 60000);
  check('service worker registered and active', !!ready);
  const info = await page.evaluate(async () => {
    const names = (await caches.keys()).filter((k) => k.startsWith('cozy-shelves-'));
    const n = names.length ? (await (await caches.open(names[0])).keys()).length : 0;
    return { names, n };
  });
  check('one versioned cache', info.names.length === 1 && /^cozy-shelves-[\w.]+-[0-9a-f]{12}$/.test(info.names[0]), info.names.join(','));
  const expected = await page.evaluate(async () => { const t = await (await fetch('./sw.js', { cache: 'no-store' })).text(); const m = t.match(/const FILES = (\[.*\]);/); return m ? JSON.parse(m[1]).length : 0; });
  check('every built file is cached', expected > 50 && info.n === expected, `${info.n} of ${expected}`);
  const controlled = await upTo(() => page.evaluate(() => !!navigator.serviceWorker.controller), 10000);
  check('worker controls the page', !!controlled);
  await page.evaluate(() => window.__cozyshelvesWeb && window.__cozyshelvesWeb.flush && window.__cozyshelvesWeb.flush()).catch(() => {});

  await context.setOffline(true);
  let reloaded = true;
  try { await page.reload({ waitUntil: 'load', timeout: 30000 }); } catch (e) { reloaded = false; console.log('reload failed:', e.message.slice(0, 200)); }
  check('page reloads offline', reloaded);
  const started = await upTo(() => page.evaluate(() => !!(window.__cozyshelvesWeb && window.api && document.querySelector('canvas'))).catch(() => false), 60000);
  check('app starts offline (backend and world canvas)', !!started);
  const via = await page.evaluate(() => !!navigator.serviceWorker.controller);
  check('offline page came through the worker', via);
  // a page with a query (the app's ?platform= switch) is the same shell
  let query = true;
  try { await page.goto(baseUrl + '/index.html?x=1', { waitUntil: 'load', timeout: 30000 }); } catch { query = false; }
  check('page with a query opens offline', query);
  await context.setOffline(false);

  const bad = errors.filter((e) => !/net::ERR_INTERNET_DISCONNECTED|Failed to fetch|NetworkError|request failed/i.test(e));
  check('no console errors', bad.length === 0, bad.slice(0, 3).join(' | '));
  const pass = results.filter(Boolean).length;
  console.log(`web-pwa-check: ${pass}/${results.length}`);
  assert.strictEqual(pass, results.length, 'some checks failed');
};
