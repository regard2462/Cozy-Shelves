// A lightning flash also lights the garden (environment.js #gardenFlash): the same impulse that brightens the sky and
// the rooms raises the garden's sky and ground light for a moment, and is gone again outside storms.
//   node build/screenshot.js flash-check      (SHOT_DIR for the pictures; prints PASS/FAIL and the garden's mean brightness)
const fs = require('fs');
const path = require('path');
const { decode } = require('./png-lite.js');

module.exports = async ({ page, shot, sleep }) => {
  const dir = process.env.SHOT_DIR || path.join(__dirname, '..', '..', 'shots');
  let fails = 0;
  const check = (name, ok, info) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info !== undefined ? ' ' + JSON.stringify(info) : ''}`); };
  await page.waitForFunction(() => window.__app && document.querySelector('.menu-btn.primary'), null, { timeout: 240000 });
  await page.evaluate(() => { window.__app.world.stop(); document.querySelector('.menu-btn.primary').click(); });
  await sleep(1500);
  const frames = async (n) => { for (let i = 0; i < n; i++) { await page.evaluate(() => window.__app.world.frame()); await sleep(40); } };
  const garden = (name) => {
    const img = decode(fs.readFileSync(path.join(dir, name + '.png')));
    // the garden: the lower two thirds of the picture seen from the terrace (lawn, trees, lake, jetty)
    let sum = 0, n = 0;
    for (let y = Math.floor(img.height * 0.35); y < img.height; y += 2) for (let x = 0; x < img.width; x += 2) { const i = (y * img.width + x) * 4; sum += 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2]; n++; }
    return sum / n;
  };
  for (const hour of [13, 23]) {
    await page.evaluate((h) => {
      const wo = window.__app.world;
      // autumn, settled at once: the calendar's winter lays snow that keeps brightening the night garden for a while
      wo.applySettings({ ...wo.settings, season: 'autumn', weather: 'storm', timeMode: 'fixed', fixedHour: h, sky: { mode: 'fixed', base: 'storm', fog: false } });
      wo.env?.garden?.seasons?.settle();
      wo.player.transition = null; wo.player.setPose(0.6, 8.7, Math.PI + 0.15, 0.0);
    }, hour);
    await frames(14);
    const set = (v) => page.evaluate((l) => { const e = window.__app.world.env; e.nextLightning = 1e9; e.lightning = l; }, v);
    await set(0); await frames(2);
    await shot(`flash-${hour}-off`);
    await set(1); await frames(1);
    const lit = await page.evaluate(() => { const e = window.__app.world.env; return e.lightning; });
    await shot(`flash-${hour}-on`);
    await set(0); await frames(30);
    await shot(`flash-${hour}-after`);
    const off = garden(`flash-${hour}-off`), on = garden(`flash-${hour}-on`), after = garden(`flash-${hour}-after`);
    console.log(`GARDEN-MEAN hour ${hour}: off ${off.toFixed(1)} on ${on.toFixed(1)} after ${after.toFixed(1)} (lightning at the shot ${lit.toFixed(2)})`);
    check(`storm ${hour}h: the flash lights the garden`, on > off + 4, { off, on });
    check(`storm ${hour}h: the garden is back to plain after the flash (no ratchet)`, Math.abs(after - off) < 3, { off, after });
  }
  // zero outside storms: a clear day never shows the impulse, even with the flash value forced
  await page.evaluate(() => { const wo = window.__app.world; wo.applySettings({ ...wo.settings, weather: 'clear', timeMode: 'fixed', fixedHour: 13, sky: { mode: 'fixed', base: 'clear', fog: false } }); });
  await frames(14);
  await page.evaluate(() => { window.__app.world.env.lightning = 1; });
  await frames(1);
  const clear = await page.evaluate(() => ({ l: window.__app.world.env.lightning, f: window.__app.world.env._gardenFlash?.on }));
  check('clear weather: no lightning, no garden impulse', clear.l === 0 && !clear.f, clear);
  console.log(fails ? `FLASH-CHECK FAILED ${fails}` : 'FLASH-CHECK OK');
};
