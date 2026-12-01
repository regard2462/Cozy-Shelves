// Audiobooks: bookmarks (B and the button set one at the current place, the list in the panel, a click jumps there,
// the note, delete, kept in the main process) and the filter above the chapters of a long audiobook (none for a short
// one). Uses its own small test folder: a long audiobook of 40 WAV files and a short one of 5.
//   COZYSHELVES_AUDIOBOOKS=<folder> COZYSHELVES_USERDATA=<fresh folder> COZYSHELVES_BOOKS=<test library> SHOT_DIR=<folder>
//   node build/screenshot.js audiobooks-bookmarks-check
// The folder has to exist before the app starts: node -e "require('./build/scripts/audiobooks-bookmarks-check').makeLib('<folder>')"
// (AB_LIB = the same folder, default <SHOT_DIR>/ab-bm-lib)
const fs = require('fs');
const path = require('path');

/** The two audiobooks: <dir>/Langes Hörbuch/01 …wav … 40, <dir>/Kurzes Hörbuch/1 …wav … 5. */
function makeLib(dir) {
  const W = require('../testlib/audiobook-writer');
  const put = (rel, buf) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, buf); };
  const names = ['Anfang', 'Der Sturm', 'Die Reise', 'Nachtwache', 'Ein Brief', 'Das Haus', 'Der Wald', 'Zwischenspiel'];
  for (let i = 1; i <= 40; i++) put(`Langes Hörbuch/${String(i).padStart(2, '0')} ${i === 12 ? 'Der Sturm kehrt zurück' : names[i % names.length]}.wav`, W.wavFile({ seconds: 4, seed: i, info: {} }));
  for (let i = 1; i <= 5; i++) put(`Kurzes Hörbuch/${i} ${names[i]}.wav`, W.wavFile({ seconds: 4, seed: 50 + i, info: {} }));
}

const run = async ({ page, shot, sleep }) => {
  const results = [];
  const check = (name, ok, detail) => { results.push({ name, ok: !!ok }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' ' + JSON.stringify(detail) : '')); };
  const errors = [];
  page.on('pageerror', (e) => { if (!/pointer lock/i.test(e.message)) errors.push(e.message); });
  page.on('console', (m) => { if (m.type() === 'error' && !/pointer lock|ERR_|net::|favicon|Failed to load resource/i.test(m.text())) errors.push('console: ' + m.text().slice(0, 300)); });
  const waitFor = async (fn, arg, ms = 20000) => { try { await page.waitForFunction(fn, arg, { timeout: ms }); return true; } catch { return false; } };
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const lib = path.resolve(process.env.AB_LIB || path.join(process.env.SHOT_DIR || '.', 'ab-bm-lib'));
  if (!fs.existsSync(lib)) console.log('[ab] test audiobooks missing:', lib);

  // ---- boot (the folder comes from COZYSHELVES_AUDIOBOOKS) -------------------------------------------------------
  await page.waitForFunction(() => window.__app && document.querySelector('.menu-btn.primary'), null, { timeout: 240000 });
  await page.evaluate(() => document.querySelector('.menu-btn.primary').click());
  await sleep(2500);
  await ev(() => { window.__app.world.stop(); window.__app.closeAllPanels(); });
  const books = await (async () => {
    for (let i = 0; i < 60; i++) {
      const b = await ev(async () => (await window.__app.ctx.api.invoke('audiobooks:state')).books.map((x) => ({ id: x.id, title: x.title, chapters: x.chapterCount })));
      if (b.length >= 2) return b;
      await sleep(1000);
    }
    return [];
  })();
  const long = books.find((b) => b.title === 'Langes Hörbuch'), short = books.find((b) => b.title === 'Kurzes Hörbuch');
  check('the two test audiobooks are found, 40 and 5 chapters', long?.chapters === 40 && short?.chapters === 5, books);
  if (!long || !short) { console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`); return; }
  await ev(() => {
    window.__ab = {
      P: globalThis.__cozyshelvesAudiobookPlayer,
      key(code, key, target = document) { const o = { code, key, bubbles: true, cancelable: true }; target.dispatchEvent(new KeyboardEvent('keydown', o)); target.dispatchEvent(new KeyboardEvent('keyup', o)); },
      panels() { return [...document.querySelectorAll('.panel-layer:not(.closing)')].map((l) => l.dataset.panel); },
    };
  });
  const bms = (id) => ev(async (i) => (await window.__app.ctx.api.invoke('audiobooks:book', i)).bookmarks.map((m) => ({ id: m.id, track: m.track, offset: m.offset, position: m.position, note: m.note })), id);
  const chapState = () => ev(() => { const all = [...document.querySelectorAll('.ab-chap')]; return { all: all.length, shown: all.filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.querySelector('.ab-chap-n').textContent), none: !!document.querySelector('.ab-none:not(.hidden)'), filter: !!document.querySelector('.ab-chap-filter') }; });
  const typeFilter = async (text) => { await ev((t) => { const i = document.querySelector('.ab-chap-filter'); i.value = t; i.dispatchEvent(new Event('input', { bubbles: true })); }, text); await sleep(150); };

  // ---- the filter ---------------------------------------------------------------------------------------------------
  await ev((id) => window.__app.openPanel('audiobooks', { id }), short.id);
  await waitFor(() => document.querySelectorAll('.ab-chap').length === 5);
  let cs = await chapState();
  check('a short audiobook (5 chapters) has no filter', cs.all === 5 && !cs.filter, cs);
  await ev(() => window.__app.closeAllPanels()); await sleep(400);
  await ev((id) => window.__app.openPanel('audiobooks', { id }), long.id);
  await waitFor(() => document.querySelectorAll('.ab-chap').length === 40);
  cs = await chapState();
  check('a long audiobook (40 chapters) has the filter above the list, all chapters shown', cs.all === 40 && cs.filter && cs.shown.length === 40 && !cs.none, cs);
  await typeFilter('sturm');
  cs = await chapState();
  check('filter by title ("sturm", any case): the chapters with that word', cs.shown.length >= 2 && cs.shown.includes('12') && cs.shown.length < 10, cs);
  await typeFilter('7');
  cs = await chapState();
  check('filter by number ("7"): chapter 7', cs.shown.join(',') === '7', cs);
  await typeFilter('zzzz');
  cs = await chapState();
  check('no match: the list is empty and says so', cs.shown.length === 0 && cs.none, cs);
  await typeFilter('');
  cs = await chapState();
  check('cleared: all 40 chapters again', cs.shown.length === 40 && !cs.none, cs);
  await typeFilter('Nacht');
  await sleep(200);
  await shot('ab-bm-filter');
  const esc = await ev(() => { const i = document.querySelector('.ab-chap-filter'); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true })); return { value: i.value, still: !!document.querySelector('.ab-book') }; });
  check('Esc in the filter clears it and stays on the page', esc.value === '' && esc.still, esc);
  await typeFilter('');

  // ---- bookmarks ----------------------------------------------------------------------------------------------------
  await ev((id) => window.__ab.P.open(id, { at: 22 }), long.id);
  const playing = await waitFor(() => { const a = window.__ab.P.audio; return !a.paused && a.currentTime > 0.5; }, null, 15000);
  check('the long audiobook plays (muted run)', playing);
  const btn = await ev(() => { const b = document.querySelector('.ab-bm-add'); return { there: !!b, disabled: b?.disabled, title: b?.title }; });
  check('the bookmark button is in the player and enabled while it plays', btn.there && btn.disabled === false && /\(B\)/.test(btn.title), btn);
  await ev(() => window.__ab.P.pause());
  await ev(() => window.__ab.key('KeyB', 'b'));
  await waitFor(() => document.querySelectorAll('.ab-bm').length === 1);
  let list = await bms(long.id);
  const st1 = await ev(() => ({ pos: window.__ab.P.state.position, track: window.__ab.P.state.track }));
  check('B sets a bookmark at the current place (track and time), kept in the main process, shown in the list', list.length === 1 && list[0].track === st1.track && Math.abs(list[0].position - st1.pos) < 1.5 && (await ev(() => document.querySelectorAll('.ab-bm').length)) === 1, { list, st1 });
  check('B did not open the basket', !(await ev(() => window.__ab.panels())).includes('basket'));
  await ev(() => window.__ab.P.seek(5, { play: false }));
  await sleep(300);
  await ev(() => document.querySelector('.ab-bm-add').click());
  await waitFor(() => document.querySelectorAll('.ab-bm').length === 2);
  list = await bms(long.id);
  const rows = await ev(() => [...document.querySelectorAll('.ab-bm-time')].map((e) => e.textContent));
  check('the button sets one too; the list is in the order of the book', list.length === 2 && list[0].position < list[1].position && rows.length === 2, { list, rows });
  await sleep(300);
  await shot('ab-bm-list');
  // a click jumps there
  await ev(() => window.__ab.P.seek(36, { play: false }));
  await sleep(300);
  await ev(() => document.querySelectorAll('.ab-bm-go')[1].click());
  await sleep(500);
  const jumped = await ev(() => window.__ab.P.state.position);
  check('a click on a bookmark jumps there', Math.abs(jumped - list[1].position) < 1.5, { jumped, want: list[1].position });
  // the note
  await ev(() => document.querySelectorAll('.ab-bm-edit')[0].click());
  await ev(() => { const i = document.querySelector('.ab-bm-note'); i.value = 'Hier ist der Sturm'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); });
  await waitFor(() => document.querySelector('.ab-bm-text')?.textContent === 'Hier ist der Sturm', null, 5000);
  list = await bms(long.id);
  check('a note can be added; it is stored and shown', list[0].note === 'Hier ist der Sturm' && (await ev(() => document.querySelector('.ab-bm-text').textContent)) === 'Hier ist der Sturm', list);
  // B while the focus is in a text field does nothing
  await ev(() => { const i = document.querySelector('.ab-chap-filter'); i.focus(); i.value = 'b'; i.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB', key: 'b', bubbles: true, cancelable: true })); });
  await sleep(300);
  check('B typed into the chapter filter sets no bookmark', (await bms(long.id)).length === 2);
  await typeFilter('');
  await ev(() => document.activeElement?.blur());
  // delete
  await ev(() => document.querySelectorAll('.ab-bm-del')[0].click());
  await waitFor(() => document.querySelectorAll('.ab-bm').length === 1);
  list = await bms(long.id);
  check('delete removes it from the list and from the store', list.length === 1 && list[0].note === '', list);
  // from the list of audiobooks (the mini bar is shown), B sets one as well
  await ev(() => { document.querySelector('.ab-back')?.click(); });
  await waitFor(() => !!document.querySelector('.ab-library'));
  await ev(() => window.__ab.key('KeyB', 'b'));
  await sleep(500);
  check('B in the list of audiobooks sets a bookmark in the one that plays', (await bms(long.id)).length === 2);
  // without the panel B is still the basket
  await ev(() => window.__app.closeAllPanels()); await sleep(500);
  await ev(() => window.__ab.key('KeyB', 'b'));
  const basket = await waitFor(() => window.__ab.panels().includes('basket'), null, 5000);
  check('without the panel B opens the basket as before and sets no bookmark', basket && (await bms(long.id)).length === 2);
  await ev(() => window.__app.closeAllPanels()); await sleep(300);
  // a bookmark of a book that does not play: the page shows the list, the button is off
  await ev((id) => window.__app.openPanel('audiobooks', { id }), short.id);
  await waitFor(() => document.querySelectorAll('.ab-chap').length === 5);
  const off = await ev(() => ({ disabled: document.querySelector('.ab-bm-add')?.disabled, list: document.querySelectorAll('.ab-bm').length }));
  check('the page of another audiobook: no bookmarks, the button waits for playback', off.disabled === true && off.list === 0, off);
  await ev(() => window.__ab.P.pause());
  check('no renderer errors', errors.length === 0, errors);
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
};
module.exports = run;
module.exports.makeLib = makeLib;
