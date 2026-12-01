// The animals are heard from where they are: a frog that jumps into the lake plops at the splash (soft, spatial, through the
// soundscape's voice chain), and the croaks and bird songs of the garden come from a frog or bird that really sits there.
//   node build/screenshot.js fauna-sound-check      (muted and hidden like every harness script)
module.exports = async ({ page, sleep }) => {
  let fails = 0;
  const check = (name, ok, info) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info !== undefined ? ' ' + JSON.stringify(info) : ''}`); };
  await page.waitForFunction(() => window.__app && document.querySelector('.menu-btn.primary'), null, { timeout: 240000 });
  await page.evaluate(() => document.querySelector('.menu-btn.primary').click());
  for (let i = 0; i < 60; i++) {
    const st = await page.evaluate(() => ({ n: window.__app.state.library.books.length, active: !!window.__app.state.library.scan?.active }));
    if (!st.active && st.n > 0) break;
    await sleep(2000);
  }
  await sleep(1500);
  await page.evaluate(() => { window.__app.closeAllPanels(); window.__app.world.stop(); });
  const frames = async (n) => { for (let i = 0; i < n; i++) { await page.evaluate(() => window.__app.world.frame()); await sleep(30); } };
  const setup = (hour, season, weather) => page.evaluate(([h, s, wx]) => {
    const w = window.__app.world;
    w.applySettings({ ...w.settings, timeMode: 'fixed', fixedHour: h, season: s, weather: wx, fauna: true });
    w.env?.set({ hour: h });
  }, [hour, season, weather]);

  // ---- the splash: a frog jumping in reaches the audio engine with the position of the splash
  await setup(20.6, 'summer', 'clear');
  await frames(20);
  const sp = await page.evaluate(() => {
    const w = window.__app.world, F = w.fauna, audio = window.__app.ctx.audio, sc = audio.scape, p = w.player;
    p.transition = null; p.setPose(0.6, 8.7, Math.PI, 0); p.update(0.001);
    for (let i = 0; i < 60 * 8; i++) F.update(1 / 60, false);
    const calls = [];
    const origSplash = audio.splash.bind(audio); audio.splash = (x, z, s) => { calls.push({ x, z, s }); return origSplash(x, z, s); };
    const f = F.frogs.frogs.find((q) => q.state === 'sit');
    if (!f) return { error: 'no sitting frog' };
    // small splashes (a koi at the surface, a swallow drinking) stay silent
    F.splash(0, 0, 0.25, true);
    const quiet = calls.length;
    // the player stands on the shore close to it: it dives
    F.frogs.tame = false;
    p.setPose(f.pos.x + 1.8, f.pos.z + 1.8, 0, 0); p.update(0.001);
    for (let i = 0; i < 120 && !calls.length; i++) F.update(1 / 60, false);
    F.update(1 / 60, false);   // (other frogs near it may dive in the same moment: the last call is the one looked at)
    sc.update();
    const log = sc.log.filter((e) => e.type === 'splash');
    return { quiet, calls, entry: log[log.length - 1] || null, ctx: audio.ctx.state };
  });
  console.log('SPLASH ' + JSON.stringify(sp));
  check('a frog diving calls the audio engine with the splash position; a small splash is silent', !sp.error && sp.quiet === 0 && sp.calls.length >= 1 && Number.isFinite(sp.calls[0].x) && Number.isFinite(sp.calls[0].z), sp);
  check('the soundscape placed the plop at that position (distance, gain, low pass), not muted close by', !!sp.entry && Math.abs(sp.entry.x - sp.calls[sp.calls.length - 1].x) < 0.06 && Math.abs(sp.entry.z - sp.calls[sp.calls.length - 1].z) < 0.06 && !sp.entry.muted && sp.entry.lp > 200, sp.entry);

  // ---- the plop is soft: render it offline, look at the level and how much sound lies above 3 kHz
  const spec = await page.evaluate(async () => {
    const audio = window.__app.ctx.audio;
    const d = await audio.renderOffline('sfx', 'splash', 1.0);
    const sr = audio.ctx.sampleRate;
    const N = 16384, re = new Float32Array(N), im = new Float32Array(N);
    let peak = 0, start = 0;
    for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > 0.003) { start = i; break; }
    for (let i = 0; i < N; i++) { re[i] = (d[start + i] || 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); }
    for (const x of d) peak = Math.max(peak, Math.abs(x));
    // radix-2 FFT
    for (let i = 1, j = 0; i < N; i++) { let bit = N >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; } }
    for (let len = 2; len <= N; len <<= 1) {
      const ang = -2 * Math.PI / len;
      for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k), a = i + k, b = i + k + len / 2;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
    let tot = 0, hi = 0;
    for (let k = 1; k < N / 2; k++) { const e = re[k] * re[k] + im[k] * im[k], f = k * sr / N; tot += e; if (f > 3000) hi += e; }
    return { peak: +peak.toFixed(4), above3k: +(hi / tot).toExponential(2), sr };
  });
  console.log('SPLASH-RENDER ' + JSON.stringify(spec));
  check('the plop is quiet (peak under 0.25) and has under 0.5 percent of its energy above 3 kHz', spec.peak > 0.01 && spec.peak < 0.25 && +spec.above3k < 0.005, spec);

  // ---- the croaks come from frogs that sit there
  const cr = await page.evaluate(() => {
    const w = window.__app.world, F = w.fauna, sc = window.__app.ctx.audio.scape, p = w.player;
    F.frogs.clear(); F.frogs.homes = null; F.frogs.prepare();
    const placed = [];
    for (const [x, z] of [[-30, 40], [-36, 47], [-42, 42], [-36, 36]]) { const f = F.frogs.placeNear(x, z); if (f) placed.push([+f.pos.x.toFixed(1), +f.pos.z.toFixed(1)]); }
    p.transition = null; p.setPose(0.6, 8.7, Math.PI, 0); p.update(0.001);
    sc.seed(4); sc.update();
    const run = sc.simulate(600, 0.25, { events: true });
    const ev = (run.events || []).filter((e) => e.type === 'frog');
    const near = (e) => placed.some(([x, z]) => Math.hypot(e.x - x, e.z - z) < 0.25);
    const real = ev.filter(near).length;
    // with no frog sitting there the old places play
    F.frogs.clear();
    sc.seed(4); sc.update();
    const run2 = sc.simulate(600, 0.25, { events: true });
    const ev2 = (run2.events || []).filter((e) => e.type === 'frog');
    return { placed, n: ev.length, real, fallbackN: ev2.length, fallbackNearReal: ev2.filter(near).length, rate: sc.rates?.frogs };
  });
  console.log('CROAKS ' + JSON.stringify(cr));
  check('frogs sit at the lake: every croak comes from the position of one of them', cr.placed.length >= 2 && cr.n > 3 && cr.real === cr.n, cr);
  check('with no frog sitting there the croaks keep the old places (events, none at the real frogs)', cr.fallbackN > 3 && cr.fallbackNearReal === 0, { n: cr.fallbackN, nearReal: cr.fallbackNearReal });

  // ---- bird songs from a bird that really sits there
  await setup(8, 'spring', 'clear');
  await frames(20);
  const bs = await page.evaluate(() => {
    const w = window.__app.world, F = w.fauna, sc = window.__app.ctx.audio.scape, p = w.player;
    p.transition = null; p.setPose(0.6, 8.7, Math.PI, 0); p.update(0.001);
    for (let i = 0; i < 60 * 20; i++) F.update(1 / 60, false);
    // (nobody flies while the simulation runs: the birds' state is frozen for it)
    const sitting = F.birds.list.filter((b) => b.state === 'perch' || b.state === 'ground').map((b) => ({ kind: b.kind, x: b.pos.x, z: b.pos.z }));
    sc.seed(11); sc.update();
    const run = sc.simulate(300, 0.25, { events: true });
    const ev = (run.events || []).filter((e) => e.type === 'song');
    const atBird = (e) => sitting.some((b) => b.kind.startsWith(e.species) && Math.hypot(e.x - b.x, e.z - b.z) < 0.25);
    const bySpecies = {};
    for (const e of ev) { bySpecies[e.species] ||= { n: 0, real: 0 }; bySpecies[e.species].n++; if (atBird(e)) bySpecies[e.species].real++; }
    return { sitting: sitting.length, songs: ev.length, bySpecies, kinds: [...new Set(sitting.map((b) => b.kind))], at: sitting, me: [p.position.x, p.position.z] };
  });
  console.log('SONGS ' + JSON.stringify(bs));
  const total = Object.values(bs.bySpecies).reduce((a, v) => a + v.n, 0), real = Object.values(bs.bySpecies).reduce((a, v) => a + v.real, 0);
  // a kind counts only when one of its sitting birds is within its reach (soundscape.js REACH, the far value): a sparrow at
  // the feeder 40 m away is out of reach and the song keeps its perch, as it should
  const FAR = { blackbird: 45, robin: 35, greattit: 35, chaffinch: 45, chiffchaff: 45, wren: 40, pigeon: 60, sparrow: 25, crow: 80, cuckoo: 110 };
  const reach = (k) => bs.at.some((b) => b.kind.startsWith(k) && Math.hypot(b.x - bs.me[0], b.z - bs.me[1]) <= (FAR[k] || 45) * 0.8);
  const sits = Object.entries(bs.bySpecies).filter(([k]) => reach(k));
  check('songs of a kind that sits in the garden come from one of those birds (at least 80 percent: one out of reach keeps its perch), the other kinds keep their perches', bs.songs > 5 && real > 0 && sits.length > 0 && sits.every(([, v]) => v.real >= v.n * 0.8), { total, real, ...bs });
  console.log(fails ? `FAUNA-SOUND-CHECK FAILED ${fails}` : 'FAUNA-SOUND-CHECK OK');
};
