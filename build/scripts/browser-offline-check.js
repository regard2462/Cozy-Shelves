// Electron test of the reader's table of contents and of the offline copies of the reading list, with local pages
// only (a small http server inside this script, no real web site).
//   COZYSHELVES_BOOKS=<test library> COZYSHELVES_USERDATA=<dir> SHOT_DIR=<dir> node build/screenshot.js browser-offline-check
// Checks: TOC button for a long article and not for a short one, a click on an entry scrolls and marks the section,
// saving in reader mode and from the reading list writes the copy under <userData>/offline-articles, the copy opens
// with its note when the server is gone (reader and web mode), and removing the entry deletes the copy.
const path = require('path');
const fs = require('fs');
const http = require('http');

// 1x1 px PNG (the image of the long article, to see it inlined as a data URL)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const lorem = (n, seed) => {
  const w = ['Bibliothek', 'Regal', 'Buch', 'Lesesaal', 'Licht', 'Seite', 'Papier', 'Schrift', 'Stille', 'Abend', 'Kapitel', 'Wort', 'Lampe', 'Tisch', 'Leser', 'Satz'];
  let s = '';
  for (let i = 0; i < n; i++) s += w[(i * 7 + seed * 3) % w.length] + (i % 11 === 10 ? '. ' : ' ');
  return s.trim() + '.';
};
function longPage() {
  let body = '<p>Quokka-Marker-4711 steht im ersten Absatz dieses langen Testartikels. ' + lorem(90, 1) + '</p><img src="/pic.png" width="300" height="200" alt="Testbild">';
  for (let i = 1; i <= 12; i++) {
    body += `<h2>Abschnitt ${i}: Titel zum Springen</h2><p>${lorem(150, i)}</p><p>${lorem(130, i + 3)}</p>`;
    if (i % 3 === 0) body += `<h3>Unterabschnitt ${i}.1</h3><p>${lorem(140, i + 5)}</p>`;
  }
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Langer Testartikel</title></head><body><article><h1>Langer Testartikel</h1>${body}</article></body></html>`;
}
const shortPage = () => `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Kurzer Testartikel</title></head><body><article><h1>Kurzer Testartikel</h1><p>${lorem(120, 2)}</p><h2>Nur eine Zwischenueberschrift</h2><p>${lorem(120, 4)}</p></article></body></html>`;

module.exports = async ({ app, page, sleep }) => {
  const dir = process.env.SHOT_DIR || path.join(__dirname, '..', '..', 'shots');
  const results = [];
  const ok = (name, cond, detail = '') => { results.push({ name, ok: !!cond }); console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`); return !!cond; };
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 240)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 240)));

  const server = http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/pic.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
    const html = u === '/long' ? longPage() : u === '/short' ? shortPage() : null;
    if (!html) { res.writeHead(404); return res.end('nope'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const LONG = base + '/long', SHORT = base + '/short';

  const snap = async (name) => {
    try {
      const b64 = await app.evaluate(async ({ BrowserWindow, webContents }) => {
        const w = BrowserWindow.getAllWindows().find((x) => /index\.html/.test(x.webContents.getURL()));
        const all = [w.webContents, ...webContents.getAllWebContents().filter((x) => x.getType() === 'webview')];
        for (const c of all) { try { c.incrementCapturerCount(undefined, false, false); } catch {} }
        try {
          w.webContents.invalidate();
          await new Promise((r) => setTimeout(r, 700));
          return (await w.webContents.capturePage()).toPNG().toString('base64');
        } finally { for (const c of all) { try { if (!c.isDestroyed()) c.decrementCapturerCount(false, false); } catch {} } }
      });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(b64, 'base64'));
      console.log('shot', name);
    } catch (e) { console.log('shot failed', name, e.message); }
  };
  const ev = (fn, arg) => page.evaluate(fn, arg);
    const until = async (label, fn, timeout = 30000, step = 300) => {
    const t0 = Date.now();
    let last = null;
    while (Date.now() - t0 < timeout) {
      try { last = await fn(); if (last) return last; } catch (e) { last = null; }
      await sleep(step);
    }
    console.log(`  (timeout waiting for ${label})`);
    return null;
  };
  const tabState = () => ev(() => { const b = document.querySelector('.br-panel').__br; const t = b.activeTab(); return { mode: t.mode, url: t.url, domReady: t.domReady, loading: t.loading, reader: b.reader.visible, title: t.article?.title || '', error: !!t.error, offlineAt: t.article?.offlineAt || 0 }; });
  const readerShown = (title) => until('reader ' + title, async () => { const s = await tabState(); return s.mode === 'reader' && s.reader && (!title || s.title === title) ? s : null; }, 30000);
  const navigate = (url, opts) => ev(({ url, opts }) => document.querySelector('.br-panel').__br.navigate(url, opts), { url, opts });
  const userData = await app.evaluate(({ app: a }) => a.getPath('userData'));
  const offDir = path.join(userData, 'offline-articles');
  const copies = () => { try { return fs.readdirSync(offDir).filter((n) => /^[0-9a-f]{32}\.json$/.test(n)); } catch { return []; } };

  // ---- start the panel ----------------------------------------------------------------------------------------------
  await page.waitForFunction(() => window.__app && document.querySelector('.menu-btn.primary'), null, { timeout: 240000 });
  await ev(() => { window.__app.world.stop(); document.querySelector('.menu-btn.primary').click(); });
  await sleep(1000);
  for (let i = 0; i < 30; i++) { const s = await ev(() => ({ n: window.__app.state.library.books.length, active: !!window.__app.state.library.scan?.active })); if (!s.active && s.n > 0) break; await sleep(1500); }
  await ev(() => window.__app.ctx.openPanel('browser', {}));
  await page.waitForSelector('.br-panel', { timeout: 30000 });
  await until('boot', async () => (await tabState()).mode, 20000);
  await ev(() => { const b = document.querySelector('.br-panel').__br; b.setPrefs({ paging: 'scroll' }); });
  ok('Anfangszustand ohne Offline-Kopien', copies().length === 0, offDir);

  // ---- table of contents: long article ------------------------------------------------------------------------------
  await navigate(LONG);
  await until('long page', async () => { const s = await tabState(); return s.url === LONG && s.domReady && !s.loading ? s : null; }, 30000);
  await ev(() => document.querySelector('.br-panel').__br.openReader());
  let s = await readerShown('Langer Testartikel');
  ok('Langer Artikel im Lesemodus', !!s, JSON.stringify(s));
  await sleep(800);
  const tocBtn = () => ev(() => { const b = document.querySelector('.br-tocbtn'); return b ? { hidden: b.hidden, shown: b.offsetParent !== null } : null; });
  const tb = await tocBtn();
  ok('Inhaltsverzeichnis-Knopf bei langem Artikel sichtbar', tb && !tb.hidden && tb.shown, JSON.stringify(tb));
  await snap('bo-01-long-reader');
  await ev(() => document.querySelector('.br-tocbtn').click());
  await sleep(500);
  const toc = await ev(() => [...document.querySelectorAll('.br-toc-item')].map((b) => ({ t: b.textContent, on: b.classList.contains('on'), l3: b.classList.contains('l3') })));
  ok('Liste enthält alle 12 Abschnitte und 4 Unterabschnitte', toc.length === 16 && toc.filter((x) => x.l3).length === 4, `${toc.length} Einträge`);
  ok('Am Anfang ist kein Abschnitt markiert', toc.every((x) => !x.on));
  await snap('bo-02-toc-open');
  const top0 = await ev(() => document.querySelector('.br-rd-viewport').scrollTop);
  await ev(() => document.querySelectorAll('.br-toc-item')[6].click());   // "Abschnitt 6" (sections 3 and 6 have a subsection)
  await sleep(700);
  const jump = await ev(() => {
    const vp = document.querySelector('.br-rd-viewport');
    const hs = [...document.querySelectorAll('.br-rd-body h2, .br-rd-body h3')];
    const hd = hs.find((x) => /^Abschnitt 6:/.test(x.textContent));
    return { top: vp.scrollTop, delta: hd ? Math.round(hd.getBoundingClientRect().top - vp.getBoundingClientRect().top) : null, sheetOpen: !!document.querySelector('.br-toc') };
  });
  ok('Klick auf einen Eintrag scrollt zur Überschrift', jump.top > top0 + 500 && jump.delta !== null && Math.abs(jump.delta) < 60 && !jump.sheetOpen, JSON.stringify(jump));
  await snap('bo-03-after-jump');
  await ev(() => document.querySelector('.br-tocbtn').click());
  await sleep(500);
  const marked = await ev(() => [...document.querySelectorAll('.br-toc-item')].findIndex((b) => b.classList.contains('on')));
  ok('Der aktuelle Abschnitt ist markiert', marked === 6, 'Index ' + marked);
  await snap('bo-04-toc-marked');
  // scrolling moves the mark (the open list follows)
  await ev(() => { const vp = document.querySelector('.br-rd-viewport'); vp.scrollTop = vp.scrollHeight; vp.dispatchEvent(new Event('scroll')); });
  await sleep(500);
  const marked2 = await ev(() => [...document.querySelectorAll('.br-toc-item')].findIndex((b) => b.classList.contains('on')));
  ok('Beim Scrollen wandert die Markierung', marked2 > marked, `${marked} → ${marked2}`);
  await ev(() => document.querySelector('.br-panel').__br.closeSheet());
  // paged mode: an entry turns to the page of the heading
  await ev(() => document.querySelector('.br-panel').__br.setPrefs({ paging: 'pages' }));
  await sleep(900);
  const p0 = await ev(() => document.querySelector('.br-panel').__br.reader.pos().page);
  await ev(() => document.querySelector('.br-tocbtn').click());
  await sleep(400);
  await ev(() => document.querySelectorAll('.br-toc-item')[10].click());
  await sleep(600);
  const p1 = await ev(() => document.querySelector('.br-panel').__br.reader.pos().page);
  ok('Im Blättermodus springt der Eintrag auf die Seite', p1 !== p0, `${p0} → ${p1}`);
  await snap('bo-05-paged-jump');
  await ev(() => document.querySelector('.br-panel').__br.setPrefs({ paging: 'scroll' }));
  await sleep(700);

  // ---- short article: no table of contents --------------------------------------------------------------------------
  await navigate(SHORT, { newTab: true, reader: true });
  s = await readerShown('Kurzer Testartikel');
  await sleep(600);
  const tb2 = await tocBtn();
  ok('Kurzer Artikel ohne Inhaltsverzeichnis-Knopf', !!s && tb2 && (tb2.hidden || !tb2.shown), JSON.stringify(tb2));
  await snap('bo-06-short-reader');

  // ---- offline copy: save in reader mode ----------------------------------------------------------------------------
  await navigate(LONG, { newTab: true, reader: true });
  s = await readerShown('Langer Testartikel');
  await sleep(500);
  await ev(() => document.querySelector('.br-panel').__br.toggleLater());
  const got = await until('copy file', async () => copies().length === 1, 20000);
  ok('Später lesen im Lesemodus legt eine Offline-Kopie an', !!got, copies().join());
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(path.join(offDir, copies()[0]), 'utf8')); } catch {}
  ok('Kopie enthält Titel, Text und Bild als Daten-URL', rec && rec.title === 'Langer Testartikel' && rec.text.includes('Quokka-Marker-4711') && /<img[^>]+src="data:image\/png;base64,/.test(rec.html) && rec.url === LONG, rec ? `${Math.round(fs.statSync(path.join(offDir, copies()[0])).size / 1024)} KB` : 'nicht lesbar');
  ok('Kopie liegt unter userData', path.resolve(offDir).startsWith(path.resolve(userData) + path.sep));
  ok('Größenbegrenzung pro Artikel (5 MB) im Hauptprozess', copies().length === 1 && fs.statSync(path.join(offDir, copies()[0])).size < 5 * 1024 * 1024);

  // ---- save from the reading list (page in web mode, copy fetched by the main process) --------------------------------
  await ev((u) => { const b = document.querySelector('.br-panel').__br; b.store.addLater(u, 'Kurzer Testartikel', 'web', 0); }, SHORT);
  await ev(() => document.querySelector('.br-panel').__br.openSheet('library', { tab: 'later' }));
  await sleep(600);
  const rows = await ev(() => [...document.querySelectorAll('.br-lrow')].map((r) => ({ t: r.querySelector('.br-lrow-title').textContent, mark: !!r.querySelector('.br-off-mark'), btn: !!r.querySelector('.br-lrow-acts button[aria-label*="ffline"]') })));
  ok('Leseliste zeigt die Marke nur beim Eintrag mit Kopie', rows.some((r) => r.t === 'Langer Testartikel' && r.mark) && rows.some((r) => r.t === 'Kurzer Testartikel' && !r.mark && r.btn), JSON.stringify(rows));
  await snap('bo-07-list-marker');
  await ev(() => { const r = [...document.querySelectorAll('.br-lrow')].find((x) => x.querySelector('.br-lrow-title').textContent === 'Kurzer Testartikel'); r.querySelector('.br-lrow-acts button[aria-label*="ffline"]').click(); });
  const got2 = await until('second copy', async () => copies().length === 2, 20000);
  ok('„Offline speichern“ in der Leseliste legt die Kopie an', !!got2, String(copies().length));
  await sleep(500);
  await snap('bo-08-list-two-copies');
  await ev(() => document.querySelector('.br-panel').__br.closeSheet());

  // ---- server gone: the copy opens ----------------------------------------------------------------------------------
  await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
  await navigate(LONG, { newTab: true, reader: true });
  s = await readerShown('Langer Testartikel');
  ok('Ohne Netz (Lesemodus-Eintrag) öffnet sich die Offline-Kopie', !!s && s.offlineAt > 0, JSON.stringify(s));
  await sleep(900);
  const note = await ev(() => ({ note: document.querySelector('.br-rd-offline')?.textContent || '', text: document.querySelector('.br-rd-body')?.textContent.replaceAll('\u00ad', '').includes('Quokka-Marker-4711'), img: (() => { const i = document.querySelector('.br-rd-body img'); return i ? i.naturalWidth : -1; })() }));
  ok('Hinweis „Offline-Kopie vom …“ und Text sichtbar', /^Offline-Kopie vom \d{1,2}\. \p{L}+ \d{4}$/u.test(note.note) && note.text, JSON.stringify(note));
  ok('Bild der Kopie wird angezeigt', note.img > 0, String(note.img));
  const tbOff = await tocBtn();
  ok('Inhaltsverzeichnis auch in der Offline-Kopie', tbOff && !tbOff.hidden && tbOff.shown);
  await snap('bo-09-offline-reader');

  await navigate(SHORT, { newTab: true });       // web mode: the failed page falls back to the copy
  s = await readerShown('Kurzer Testartikel');
  ok('Ohne Netz (Webseite) öffnet sich die Offline-Kopie statt der Fehlerseite', !!s && s.offlineAt > 0, JSON.stringify(s));
  await snap('bo-10-offline-from-web');

  await navigate(base + '/unknown-page', { newTab: true });   // no copy: the normal error card
  const err = await until('error card', async () => ev(() => { const e = document.querySelector('.br-error'); return e && !e.hidden ? e.textContent : ''; }), 20000);
  ok('Ohne Kopie bleibt die Fehlerseite', !!err && !/Offline-Kopie öffnen/.test(err), String(err).slice(0, 80));

  // ---- removing the entry removes the copy ---------------------------------------------------------------------------
  await ev((u) => document.querySelector('.br-panel').__br.store.removeLater(u), LONG);
  const gone = await until('copy removed', async () => copies().length === 1, 15000);
  ok('Eintrag entfernen löscht die Offline-Kopie', !!gone, String(copies().length));
  const idx = JSON.parse(fs.readFileSync(path.join(offDir, 'index.json'), 'utf8'));
  ok('Index passt zu den Dateien', Object.keys(idx.copies).length === copies().length);
  await ev(() => document.querySelector('.br-panel').__br.openSheet('library', { tab: 'later' }));
  await sleep(500);
  const marks = await ev(() => document.querySelectorAll('.br-off-mark').length);
  ok('Marke nur noch beim verbliebenen Eintrag', marks === 1, String(marks));
  await ev(() => document.querySelector('.br-panel').__br.closeSheet());

  // ---- caps and the guard in the main process -------------------------------------------------------------------------
  // the store module itself (a temporary folder): per-article cap, total cap, path guard
  const os = require('os');
  const { createOfflineStore, MAX_ARTICLE_BYTES } = require('../../electron/browser/offline');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-store-'));
  const isInside = (p, root) => { const rel = path.relative(path.normalize(root), path.normalize(p)); return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)); };
  const st = createOfflineStore({ userData: tmpRoot, isInside });
  let tooBig = '';
  try { st.save({ url: 'http://x.test/a', title: 'a', html: 'x'.repeat(MAX_ARTICLE_BYTES + 10), text: '' }); } catch (e) { tooBig = e.message; }
  ok('Artikel über 5 MB wird abgelehnt', /zu groß/.test(tooBig) && st.list().length === 0, tooBig);
  let n = 0, full = '';
  try { for (; n < 60; n++) st.save({ url: 'http://x.test/' + n, title: 'n' + n, html: 'x'.repeat(4.5 * 1024 * 1024), text: '' }); } catch (e) { full = e.message; }
  ok('Gesamtgrenze stoppt das Speichern', /voll/.test(full) && n >= 25 && n < 40, `${n} Kopien, ${full}`);
  ok('Löschen und Aufräumen über die Liste', st.remove('http://x.test/0') && st.keepOnly(['http://x.test/1']) === n - 2 && st.list().length === 1);
  let bad = false;
  try { st.get('http://x.test/1'); const f = path.join(st.dir, '..', 'evil.json'); bad = fs.existsSync(f); } catch {}
  ok('Dateien nur im eigenen Ordner unter userData', !bad && st.dir === path.join(tmpRoot, 'offline-articles') && fs.readdirSync(tmpRoot).join() === 'offline-articles');
  fs.rmSync(tmpRoot, { recursive: true, force: true });

  server.close();
  const known = /Invalid guestInstanceId|status of 404|pointer lock|THREE\.Clock|ERR_CONNECTION_REFUSED|Failed to load resource/;
  const errs = errors.filter((e) => !known.test(e));
  console.log(`\nKonsole: ${errs.length} Fehler${errs.length ? '\n  ' + errs.slice(0, 15).join('\n  ') : ''}`);
  const failed = results.filter((r) => !r.ok);
  console.log(`\nBROWSER-OFFLINE-CHECK ${results.length - failed.length}/${results.length} bestanden${failed.length ? '; fehlgeschlagen: ' + failed.map((f) => f.name).join(' | ') : ''}`);
};
