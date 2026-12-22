// The streets and towns of the world map from vector tiles (app/src/ui/worldmap/vector-layer.js) in the real app, with
// OpenFreeMap's tiles: a few views only, as a person would look. OpenStreetMap's picture tiles are answered by the check.
//   COZYSHELVES_BOOKS=<library>|structured COZYSHELVES_USERDATA=<dir> SHOT_DIR=<dir> node build/screenshot.js worldmap-vector-check
const { serveTiles } = require('./osm-tiles.js');

module.exports = async ({ app, page, shot, sleep }) => {
  let failed = 0;
  const ok = (name, cond, detail) => { if (!cond) failed++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(detail ?? '')}`); };
  await serveTiles({ page, app, vector: true });
  const wm = (fn, arg) => page.evaluate(([f, a]) => { const w = document.querySelector('.wm-panel')?.__wm; return w ? new Function('w', 'a', `return (${f})(w, a)`)(w, a) : null; }, [fn.toString(), arg ?? null]);
  const until = async (fn, ms = 25000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };
  const drawn = () => until(() => wm((w) => w.view.vector?.ready && w.view.vector._gl.areTilesLoaded() && w.view.vector._gl.isStyleLoaded()));
  const look = (lat, lon, z) => wm((w, a) => { w.view.map.setView([a[0], a[1]], a[2], { animate: false }); }, [lat, lon, z]);
  const names = () => wm((w) => [...new Set(w.view.vector._gl.queryRenderedFeatures({ layers: ['city-name', 'town-name'] }).map((f) => f.layer.layout['text-field'].toString()))]);
  /** how far apart Leaflet and MapLibre put the same place (px) */
  const apart = () => wm((w) => {
    const m = w.view.map, v = w.view.vector, er = w.view.el.getBoundingClientRect(), vr = v._el.getBoundingClientRect(), b = m.getBounds();
    return Math.max(...[b.getCenter(), b.getNorthWest(), b.getSouthEast()].map((p) => { const a = m.latLngToContainerPoint(p), q = v._gl.project([p.lng, p.lat]); return Math.hypot(a.x + er.left - q.x - vr.left, a.y + er.top - q.y - vr.top); }));
  });

  await page.waitForFunction(() => window.__app?.world?.running && document.querySelector('.menu-btn.primary'), null, { timeout: 90000 });
  await page.evaluate(() => { window.__app.closeAllPanels(); window.__app.openPanel('worldmap', {}); });
  await until(() => wm((w) => !!w.view));
  await sleep(1000);
  ok('the overview needs no vector map', (await wm((w) => w.stats())).detail === 'image' && !(await wm((w) => !!w.view.vector)));
  await look(41.9, 12.48, 9);
  ok('zoomed in, the vector map comes', await drawn(), await wm((w) => w.stats()));
  ok('the names are in the language of the interface', (await names()).some((n) => /^(Rom|Rome)$/.test(n)), (await names()).slice(0, 8));
  ok('it lies on Leaflet\'s map', (await apart()) < 1.5, await apart());
  await sleep(500); await shot('vector-rome');
  await wm((w) => { w.view.map.panBy([240, -130], { animate: false }); w.view.map.setZoom(10.25, { animate: false }); });
  await drawn();
  ok('and stays there after a drag and a zoom', (await apart()) < 1.5, await apart());
  await page.evaluate(async () => { await window.api.settings.set({ ui: { ...(window.__app.state.settings.ui || {}), theme: 'dark' } }); });
  await sleep(600); await drawn();
  const land = await wm((w) => w.view.vector._gl.getPaintProperty('land', 'background-color'));
  ok('the dark theme has a dark map', land === '#23262a', land);
  await sleep(500); await shot('vector-dark');
  await page.evaluate(() => document.querySelector('.wm-zdetail').click());
  ok('the switch shows the picture tiles', await until(() => wm((w) => w.stats().detail === 'image' && w.stats().tiles > 3)), await wm((w) => w.stats()));
  await page.evaluate(() => document.querySelector('.wm-zdetail').click());
  ok('and the vector map again', await drawn(), await wm((w) => w.stats()));
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
  await wm((w) => { w.view.reload(); });
  ok('without vector tiles the pictures take over', await until(() => wm((w) => w.stats().detail === 'image' && w.stats().tiles > 3)), await wm((w) => w.stats()));
  await page.evaluate(() => window.__app.closeAllPanels());
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  if (failed) process.exitCode = 1;
};
