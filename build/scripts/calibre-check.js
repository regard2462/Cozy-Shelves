// calibre in the app: a library made by calibre as a books folder (departments from the tags, one entry per book although
// there are several formats, the covers from cover.jpg, the series in order, the department source as a setting), a
// .pdb / .htmlz / .lrf converted through an installed calibre on the first opening (progress, cache, the original untouched),
// and the content server of calibre in the catalogue (the drawer "Eigene Quelle": newest, search, download, with and without a
// Digest login). calibre is only started with its own configuration folder and on libraries under the scratch folder.
// Env (all paths of the scratch folder; see the README of the check in the report):
//   COZYSHELVES_BOOKS      "<calibre library>|structured;<folder with .pdb/.htmlz/.lrf>|auto"
//   COZYSHELVES_USERDATA   the app's data folder (fresh)
//   CALCHECK_LIB           the calibre library as the app sees it
//   CALCHECK_CONV          the folder with the other formats
//   CALCHECK_SRV_LIB, CALCHECK_SRV_LIB2   short paths of two copies of the library for calibre-server (calibre wants < 75 characters)
//   CALCHECK_USERDB        the user database of the server with the login (made with calibre-server --manage-users)
//   CALCHECK_CFG           an empty folder for calibre's own configuration (CALIBRE_CONFIG_DIRECTORY)
//   CALCHECK_USER, CALCHECK_PASS   the login in that user database
// SHOT_TAG prefixes the screenshot names.
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');

module.exports = async ({ page, shot, sleep }) => {
  const E = process.env;
  const tag = E.SHOT_TAG || 'cal';
  const log = (k, v) => console.log(k + ' ' + JSON.stringify(v));
  let failures = 0;
  const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info !== undefined ? ' ' + JSON.stringify(info) : ''}`); if (!ok) failures++; };
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  const userData = E.COZYSHELVES_USERDATA;
  const LIB = path.normalize(E.CALCHECK_LIB), CONV = path.normalize(E.CALCHECK_CONV);

  await page.waitForFunction(() => window.__app && document.querySelector('.menu-btn.primary'), null, { timeout: 240000 });
  await page.evaluate(() => { window.__app.world.stop(); document.querySelector('.menu-btn.primary').click(); });
  const state = () => page.evaluate(() => window.api.library.getState());
  const waitIdle = async () => {
    let quiet = 0;
    for (let i = 0; i < 200 && quiet < 4; i++) {
      const st = await state();
      quiet = st.books.length > 0 && !st.scan.active && st.books.every((b) => b.indexed !== false) ? quiet + 1 : 0;
      await sleep(1500);
    }
  };
  await waitIdle();
  await sleep(6000);
  // record the conversion events for the whole run
  await page.evaluate(() => { window.__conv = []; window.api.on('library:convert', (m) => window.__conv.push(m)); });

  const parts = (E.CALCHECK_PARTS || 'lib,conv,catalog,settings,save').split(',');
  let st = await state();
  const snap = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((n) => !/\.calnotes/.test(n)).map((n) => { try { const s = fs.statSync(path.join(dir, n)); return s.isFile() ? `${n}:${s.size}:${Math.round(s.mtimeMs)}` : n; } catch { return n; } }).sort().join('|');
  const before = snap(LIB);
  const SO = require(path.join(__dirname, '..', '..', 'electron', 'library', 'shelf-order.js'));
  if (parts.includes('lib')) {
  // ------------------------------------------------------------------ the calibre library ----

  const cal = st.books.filter((b) => b.calibreId != null);
  log('CALIBRE-BOOKS', cal.map((b) => [b.calibreId, b.title, b.format, b.altFormats, b.department, b.shelf, b.series, b.seriesIndex]));
  check('one entry per calibre book, although book 4 has an EPUB and a PDF', cal.length === 7 && new Set(cal.map((b) => b.calibreId)).size === 7, cal.length);
  const four = cal.find((b) => b.calibreId === 4);
  check('the EPUB is chosen, the PDF is a known alternate', four && four.format === 'epub' && (four.altFormats || []).join() === 'pdf', four && [four.format, four.altFormats]);
  const names = st.departments.map((d) => d.name);
  log('DEPARTMENTS', st.departments.map((d) => `${d.name}:${d.count}:${d.kind}`));
  check('the departments come from the tags (first tag), the books without a tag in a department of their own at the end of the calibre ones',
    ['Backen', 'Geschichte', 'Kochen'].every((n) => names.includes(n)) && names.indexOf('Ohne Schlagwort') > names.indexOf('Kochen') && !names.includes('Ruth Abendroth') && !names.includes('Marta Feldhaus'), names);
  const dep = (n) => st.departments.find((d) => d.name === n);
  check('Kochen holds the two books with that first tag, Geschichte two, Backen one, Ohne Schlagwort two', dep('Kochen')?.count === 2 && dep('Geschichte')?.count === 2 && dep('Backen')?.count === 1 && dep('Ohne Schlagwort')?.count === 2, st.departments.map((d) => [d.name, d.count]));
  const one = cal.find((b) => b.calibreId === 1);
  check('title, author, series, language, publisher, year, ISBN and description come from calibre', one.title === 'Kochen für jeden Tag' && one.author === 'Ruth Abendroth' && one.series === 'Kochschule' && one.seriesIndex === 1
    && one.language === 'de' && one.publisher === 'Harbour Lane' && one.year === 2021 && one.isbn === '9783161484100' && one.description === 'Ein Kochbuch für jeden Tag.', { t: one.title, s: one.series, l: one.language, p: one.publisher, y: one.year, i: one.isbn, d: one.description });
  // the covers: the file of the covers folder is cover.jpg byte for byte, also after the indexer has read the book
  let same = 0, withCover = 0;
  for (const b of cal) {
    const cj = path.join(path.dirname(b.path), 'cover.jpg');
    if (!fs.existsSync(cj)) continue;
    withCover++;
    const mine = path.join(userData, 'covers', b.id + '.jpg');
    if (fs.existsSync(mine) && fs.readFileSync(mine).equals(fs.readFileSync(cj))) same++;
  }
  check('every cover is the cover.jpg of calibre, the web cover search leaves them alone', withCover === 7 && same === 7 && cal.every((b) => b.coverChoice === 'book' || b.coverSource === 'web'), { withCover, same });
  check('the books were indexed (page count, text) without losing calibre\'s data', cal.every((b) => b.indexed && b.title && b.department), cal.map((b) => b.indexed));
  // series order inside a shelf

  const kochen = dep('Kochen');
  const sh = kochen.shelves.find((s) => s.name === 'Kochschule');
  const byId = Object.fromEntries(st.books.map((b) => [b.id, b]));
  const ord = sh ? SO.sortIds(sh.bookIds, byId, 'series').map((id) => byId[id].title) : null;
  check('the series is a shelf of its own and its volumes stand in order', !!sh && sh.seriesShelf === true && ord.join('|') === 'Kochen für jeden Tag|Sauerteig', ord);
  // screenshots of the shelves
  const settle = async (n = 8) => { for (let i = 0; i < n; i++) { await page.evaluate(() => window.__app.world.frame()); await sleep(40); } };
  const pose = async (x, z, yaw, pitch) => page.evaluate(([x, z, yaw, pitch]) => { const w = window.__app.world; if (w.actions.seatedId) w.actions.leaveSeat(); w.player.transition = null; w.player.setPose(x, z, yaw, pitch); w.frame(); }, [x, z, yaw, pitch]);
  async function shelfShots(suffix) {
    const views = await page.evaluate(() => {
      const w = window.__app.world, L = w.layout, out = [];
      const cases = L.bookcases.filter((b) => !b.recent && b.rows.some((r) => r.items.length));
      for (const [ci, bc] of cases.slice(0, 3).entries()) {
        const fx = Math.sin(bc.rot), fz = Math.cos(bc.rot);
        out.push([`case${ci}`, bc.x + fx * 1.5, bc.z + fz * 1.5, Math.atan2(fx, fz), 0.02]);
        out.push([`sign${ci}`, bc.x + fx * 2.4, bc.z + fz * 2.4, Math.atan2(fx, fz), 0.4]);
      }
      return out;
    });
    for (const [name, x, z, yaw, pitch] of views) { await pose(x, z, yaw, pitch); await settle(10); await shot(`${tag}-${suffix}-${name}`); }
  }
  await shelfShots('tags');

  // ------------------------------------------------------------------ the department source ----
  await page.evaluate((p) => window.api.invoke('calibre:setGroup', p, 'series'), LIB);
  await sleep(3000); await waitIdle();
  st = await state();
  const sdep = st.departments.find((d) => d.name === 'Kochschule');
  const sord = sdep ? SO.sortIds(sdep.shelves.flatMap((s) => s.bookIds), Object.fromEntries(st.books.map((b) => [b.id, b])), 'series').map((id) => st.books.find((b) => b.id === id).title) : null;
  check('grouped by series: the department "Kochschule" with its three volumes in order, the rest in "Ohne Reihe" at the end', !!sdep && sord.join('|') === 'Kochen für jeden Tag|Brot backen: Für Fortgeschrittene|Sauerteig' && st.departments.some((d) => d.name === 'Ohne Reihe'), { sord, names: st.departments.map((d) => d.name) });
  await sleep(1500);
  // what the room really shows: the books of the series on the cases of the department, with the shelves sorted by title (the default)
  let seq = [];
  for (let i = 0; i < 40; i++) {
    seq = await page.evaluate(() => {
      const w = window.__app.world, L = w.layout;
      if (!(L.departments || []).some((d) => d.name === 'Kochschule')) return [];
      const title = Object.fromEntries(window.__app.state.library.books.map((b) => [b.id, b.title]));
      const out = [];
      for (const bc of L.bookcases) for (const r of bc.rows) for (const it of r.items) if (/^(Kochen für jeden Tag|Brot backen: Für Fortgeschrittene|Sauerteig)$/.test(title[it.id] || '')) out.push(title[it.id]);
      return out;
    });
    if (seq.length >= 3) break;
    await sleep(1500);
  }
  const sortSetting = (await page.evaluate(() => window.api.settings.get())).shelves?.sort;
  check('in the room the volumes of the series stand in the order of the series, not in title order (sort setting: title)', sortSetting === 'title' && seq.join('|') === 'Kochen für jeden Tag|Brot backen: Für Fortgeschrittene|Sauerteig', { sortSetting, seq });
  await shelfShots('series');
  await page.evaluate((p) => window.api.invoke('calibre:setGroup', p, 'authors'), LIB);
  await sleep(3000); await waitIdle();
  st = await state();
  check('grouped by authors: one department per author (the first author of a book)', ['Ruth Abendroth', 'Marta Feldhaus', 'George Hartley'].every((n) => st.departments.some((d) => d.name === n)), st.departments.map((d) => d.name));
  await page.evaluate((p) => window.api.invoke('calibre:setGroup', p, 'tags'), LIB);
  await sleep(3000); await waitIdle();
  st = await state();
  check('back to tags', st.departments.some((d) => d.name === 'Kochen') && !st.departments.some((d) => d.name === 'Ruth Abendroth'));
  // calibre is only read


  await page.evaluate(() => window.api.library.rescan()); await sleep(3000); await waitIdle();
  check('the calibre library is not changed by reading it', snap(LIB) === before);

  }
  if (parts.includes('conv')) {
  // ------------------------------------------------------------------ other formats through calibre ----
  const conv = st.books.filter((b) => b.sourceFormat);
  log('CONVERTIBLE', conv.map((b) => [b.title, b.sourceFormat, b.format, b.department]));
  check('.pdb, .htmlz and .lrf are listed as books (calibre is installed), once each', conv.length === 3 && new Set(conv.map((b) => b.sourceFormat)).size === 3 && conv.every((b) => b.format === 'epub'), conv.map((b) => b.sourceFormat));
  const pdb = conv.find((b) => b.sourceFormat === 'pdb');
  const origBefore = fs.readFileSync(path.join(CONV, 'Dampf und Stahl.pdb'));
  await page.evaluate(() => { window.__conv.length = 0; });
  const t0 = Date.now();
  const url = await page.evaluate((id) => window.api.library.bookUrl(id), pdb.id);
  log('CONVERT-MS', Date.now() - t0);
  check('opening the .pdb converts it: a book:// address comes back', /^book:\/\//.test(url || ''), url);
  const events = await page.evaluate(() => window.__conv.map((m) => `${m.state}:${m.percent ?? ''}`));
  check('progress was reported: start, steps, done', events[0]?.startsWith('start') && events.some((e) => e.startsWith('progress')) && events.at(-1)?.startsWith('done'), events.slice(0, 8));
  const head = await page.evaluate(async (u) => { const r = await fetch(u); const b = new Uint8Array(await r.arrayBuffer()); return { status: r.status, size: b.length, magic: String.fromCharCode(b[0], b[1]) }; }, url);
  check('the converted book is an EPUB (a zip) served to the reader', head.status === 200 && head.magic === 'PK' && head.size > 2000, head);
  const cacheDir = path.join(userData, 'calibre-convert', 'cache');
  const cached = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir) : [];
  check('the EPUB lies in the cache folder under userData, the original is untouched', cached.some((f) => f.endsWith('.epub')) && fs.readFileSync(path.join(CONV, 'Dampf und Stahl.pdb')).equals(origBefore) && !fs.readdirSync(CONV).some((f) => /\.epub$/i.test(f)), cached);
  check('calibre ran with the app\'s own configuration folder', fs.existsSync(path.join(userData, 'calibre-convert', 'config')));
  const t1 = Date.now();
  await page.evaluate((id) => window.api.library.bookUrl(id), pdb.id);
  check('the second opening comes from the cache (no new conversion)', Date.now() - t1 < 1500, Date.now() - t1);
  await sleep(2000); await waitIdle();
  st = await state();
  const pdbNow = st.books.find((b) => b.id === pdb.id);
  check('after the conversion the indexer read the book (pages, text, cover)', pdbNow.indexed && pdbNow.pageCount > 0 && pdbNow.hasCover, { pc: pdbNow.pageCount, cover: pdbNow.hasCover });
  // the reader opens it
  await page.evaluate((id) => window.__app.ctx.openPanel('reader', { id }), pdb.id);
  await sleep(6000);
  const rd = await page.evaluate(() => ({ err: !!document.querySelector('.rd-error'), title: document.querySelector('.rd-title')?.textContent || '', stage: !!document.querySelector('.rd-stage') }));
  check('the reader shows the converted book', !rd.err && rd.stage, rd);
  await shot(`${tag}-reader-pdb`);
  await page.evaluate(() => window.__app.closeAllPanels?.());
  // the second and the third formats convert as well
  for (const f of ['htmlz', 'lrf']) {
    const b = conv.find((x) => x.sourceFormat === f);
    const u = await page.evaluate((id) => window.api.library.bookUrl(id), b.id).catch((e) => 'ERR ' + e.message);
    const h = /^book:/.test(u) ? await page.evaluate(async (x) => { const r = await fetch(x); const a = new Uint8Array(await r.arrayBuffer()); return { s: r.status, m: String.fromCharCode(a[0], a[1]), n: a.length }; }, u) : { s: 0, u };
    check(`.${f} converts and opens`, h.s === 200 && h.m === 'PK', h);
  }

  }
  if (parts.includes('catalog')) {
  // ------------------------------------------------------------------ calibre's content server in the catalogue ----
  const free = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const exe = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Calibre2', 'calibre-server.exe');
  const procs = [];
  const start = async (libPath, extra, fixed) => {
    const port = fixed || await free();
    const child = spawn(exe, ['--listen-on', '127.0.0.1', '--port', String(port), '--disable-use-bonjour', ...extra, libPath], { env: { ...process.env, CALIBRE_CONFIG_DIRECTORY: E.CALCHECK_CFG }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    procs.push(child);
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    for (let i = 0; i < 60 && !/listening/.test(out); i++) await sleep(500);
    return { port, child, out: () => out };
  };
  const stopAll = () => { for (const c of procs) { try { c.kill(); } catch { /* gone */ } try { spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { windowsHide: true }); } catch { /* gone */ } } };
  try {
    const A = await start(E.CALCHECK_SRV_LIB, ['--disable-auth']);
    check('calibre-server (without a login) is up', /listening/.test(A.out()), A.out().slice(0, 120));
    const setOpds = (cfg) => page.evaluate((c) => window.api.settings.set({ catalogOpds: c }), cfg);
    await setOpds({ url: `http://127.0.0.1:${A.port}/opds`, user: '', password: '' });
    const sources = await page.evaluate(() => window.api.invoke('catalog:sources'));
    check('the drawer "Eigene Quelle" is among the sources', sources.some((s) => s.id === 'opds' && s.config === 'opds'));
    const nw = await page.evaluate(() => window.api.invoke('catalog:browse', 'opds', 'new', {}));
    check('the newest books of the server are listed', nw.items.length === 7 && nw.items.some((i) => i.title === 'Die Pharaonen am Nil' && i.formats.map((f) => f.type).join() === 'epub,pdf'), nw.items.map((i) => i.title));
    const all = await page.evaluate(() => window.api.invoke('catalog:browse', 'opds', 'all', {}));
    check('"Alle Bücher" lists them as well', all.items.length === 7, all.items.length);
    const found = await page.evaluate(() => window.api.invoke('catalog:search', 'opds', 'Sauerteig', {}));
    check('the search of the server finds a book', found.items.length === 1 && found.items[0].title === 'Sauerteig', found.items.map((i) => i.title));
    // download into the library: the first folder that is no calibre library
    const item = found.items[0];
    const before2 = (await state()).books.length;
    const dl = await page.evaluate((it) => window.api.invoke('catalog:download', it, 0), item);
    log('DOWNLOAD', dl);
    check('the download lands in the books folder that is no calibre library, not in the calibre library', !!dl.path && dl.path.startsWith(CONV) && fs.existsSync(dl.path) && fs.statSync(dl.path).size > 1000 && !dl.path.startsWith(LIB), dl.path);
    check('the calibre library got no new file', snap(LIB) === before);
    await sleep(3000); await waitIdle();
    check('the downloaded book is on the shelves', (await state()).books.length > before2, before2);
    await page.evaluate(() => window.__app.openPanel('catalog', { source: 'opds' }));
    await sleep(2500);
    await shot(`${tag}-catalog-opds`);
    await page.evaluate(() => window.__app.closeAllPanels?.());
    // the server with a Digest login (calibre's default over http); calibre does not run two servers of one configuration at once
    stopAll(); procs.length = 0; await sleep(2500);
    const B = await start(E.CALCHECK_SRV_LIB2, ['--enable-auth', '--userdb', E.CALCHECK_USERDB]);
    check('calibre-server (with a login) is up', /listening/.test(B.out()), B.out().slice(0, 120));
    await setOpds({ url: `http://127.0.0.1:${B.port}/opds`, user: '', password: '' });
    const noLogin = await page.evaluate(() => window.api.invoke('catalog:browse', 'opds', 'new', {}).then(() => 'ok', (e) => e.message));
    check('without the login the drawer says so', /Anmeldung/.test(noLogin), noLogin);
    await setOpds({ url: `http://127.0.0.1:${B.port}/opds`, user: E.CALCHECK_USER, password: E.CALCHECK_PASS });
    const nw2 = await page.evaluate(() => window.api.invoke('catalog:browse', 'opds', 'new', {}));
    check('with the login (Digest) the books are listed', nw2.items.length === 7, nw2.items.length);
    check('covers come embedded (the page cannot send a login with an image)', nw2.items.every((i) => /^data:image\//.test(i.cover || '')), nw2.items.map((i) => String(i.cover).slice(0, 20)));
    const s2 = await page.evaluate(() => window.api.invoke('catalog:search', 'opds', 'Licht', {}));
    check('search with the login', s2.items.length >= 1, s2.items.map((i) => i.title));
    const dl2 = await page.evaluate((it) => window.api.invoke('catalog:download', it, 0), s2.items[0]);
    check('download with the login', !!dl2.path && fs.existsSync(dl2.path) && fs.statSync(dl2.path).size > 1000, dl2.path);
    await setOpds({ url: `http://127.0.0.1:${B.port}/opds`, user: E.CALCHECK_USER, password: 'wrong' });
    const bad = await page.evaluate(() => window.api.invoke('catalog:browse', 'opds', 'new', {}).then(() => 'ok', (e) => e.message));
    check('a wrong password is reported', /Anmeldung/.test(bad), bad);
    await setOpds({ url: '', user: '', password: '' });
  } finally { stopAll(); await sleep(500); }

  }
  // a saved login survives a restart: 'save' stores it through the page (run 1), 'restart' browses without setting anything (run 2, same userData)
  const sealed = async (portB) => {
    const stl = await page.evaluate(() => window.api.settings.get());
    return stl.catalogOpds;
  };
  const procs2 = [];
  const stopB = () => { for (const c of procs2) { try { c.kill(); } catch {} try { spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { windowsHide: true }); } catch {} } };
  const startB = async () => {
    const child = spawn(path.join(process.env.ProgramFiles || 'C:\Program Files', 'Calibre2', 'calibre-server.exe'), ['--listen-on', '127.0.0.1', '--port', E.CALCHECK_PORT, '--disable-use-bonjour', '--enable-auth', '--userdb', E.CALCHECK_USERDB, E.CALCHECK_SRV_LIB2], { env: { ...process.env, CALIBRE_CONFIG_DIRECTORY: E.CALCHECK_CFG }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    procs2.push(child); let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    for (let i = 0; i < 60 && !/listening/.test(out); i++) await sleep(500);
    return /listening/.test(out);
  };
  if (parts.includes('save')) {
    try {
      check('server with login up (fixed port)', await startB());
      await page.evaluate(([u, usr, pw]) => window.api.settings.set({ catalogOpds: { url: u, user: usr, password: pw } }), [`http://127.0.0.1:${E.CALCHECK_PORT}/opds`, E.CALCHECK_USER, E.CALCHECK_PASS]);
      const c = await sealed();
      check('the page gets no password back, only hasPassword', c.password === '' && c.hasPassword === true && !JSON.stringify(c).includes(E.CALCHECK_PASS), c);
      const raw = fs.readFileSync(path.join(userData, 'settings.json'), 'utf8');
      check('the password is not in settings.json as plain text', !raw.includes(E.CALCHECK_PASS), raw.includes('passwordEnc'));
      const r = await page.evaluate(() => window.api.invoke('catalog:browse', 'opds', 'new', {}));
      check('browse works with the stored login', r.items.length === 7, r.items.length);
      // the drawer's form with an empty password field sends the keep marker
      await page.evaluate(([u, usr]) => window.api.settings.set({ catalogOpds: { url: u, user: usr, password: '\u0000keep' } }), [`http://127.0.0.1:${E.CALCHECK_PORT}/opds`, E.CALCHECK_USER]);
      const r2 = await page.evaluate(() => window.api.invoke('catalog:browse', 'opds', 'all', {}));
      check('an empty password field keeps the stored password', r2.items.length === 7, r2.items.length);   // gitleaks:allow (a test label, no key)
    } finally { stopB(); await sleep(500); }
  }
  if (parts.includes('restart')) {
    try {
      check('server with login up again', await startB());
      const c = await sealed();
      check('after the restart the login is still stored (hasPassword)', c.hasPassword === true && c.user === E.CALCHECK_USER, c);
      const r = await page.evaluate(() => window.api.invoke('catalog:browse', 'opds', 'new', {}));
      check('after the restart the Digest server is browsed without retyping the password', r.items.length === 7, r.items.length);
      const d = await page.evaluate((it) => window.api.invoke('catalog:download', it, 0), r.items[1]);
      check('and a download works', !!d.path && fs.existsSync(d.path), d.path);
      await page.evaluate(() => window.api.settings.set({ catalogOpds: { url: '', user: '', password: '' } }));
    } finally { stopB(); await sleep(500); }
  }
  if (parts.includes('settings')) {
  // ------------------------------------------------------------------ settings ----
  await page.evaluate(() => window.__app.openPanel('settings', { section: 'library' }));
  await sleep(2500);
  const ui = await page.evaluate(() => ({ text: document.querySelector('.calibre-set')?.textContent || '', select: document.querySelector('.calibre-set select')?.value || null }));
  check('the settings show the calibre library, its department source and the installed calibre', /calibre/.test(ui.text) && ui.select === 'tags' && /Calibre2/i.test(ui.text), ui);
  await page.evaluate(() => document.querySelector('.calibre-set')?.scrollIntoView());
  await sleep(500);
  await shot(`${tag}-settings`);
  await page.evaluate(() => window.__app.closeAllPanels?.());
  }
  check('no page errors', errors.length === 0, errors.slice(0, 4));
  console.log(failures ? `CALIBRE-CHECK FAILED ${failures}` : 'CALIBRE-CHECK OK');
};
