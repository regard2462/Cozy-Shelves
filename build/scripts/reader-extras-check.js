// Check: the reader's search marks, the notes list and the read-aloud sleep timer (app/src/ui/reader).
//   pdf      the reader's search in a PDF: a click on a hit goes to its page and marks the hit (a frame on the nth hit
//            of the page) in the page view and in the text view; the chip below the top bar and its ✕ remove the marks
//   notes    two highlights in different colours (one with a note, saved with Ctrl+Enter): the colour filter hides and
//            shows them, "Als Markdown kopieren" puts the shown ones on the clipboard with title, quote, note, chapter
//   sleep    read-aloud with a sleep timer of a few seconds (window.__readerTts.testTime): the volume fades, the
//            reading stops; Off and Stop clear the timer; the menu at ☾; "until the end of the chapter" stops there
//
//   python build/testlib/gen_reader_books.py <folder>
//   COZYSHELVES_BOOKS="<folder>/lib|structured" COZYSHELVES_USERDATA=<fresh folder> SHOT_DIR=<folder> \
//     node build/screenshot.js reader-extras-check
// EXTRAS_PARTS=pdf,notes,sleep limits the run. The read-aloud runs "dry" (a quiet tone, no voice, muted by the harness).
const fs = require('fs');
const path = require('path');
const kit = require('./audit-lib');

const PARTS = (process.env.EXTRAS_PARTS || 'pdf,notes,sleep').split(',').map((s) => s.trim());

module.exports = async (env) => {
  const k = kit(env);
  const { page, sleep, log, shot, app } = k;
  let pass = 0, fail = 0;
  const check = (name, ok, info = '') => { if (ok) pass++; else fail++; log(`${ok ? 'PASS' : 'FAIL'} ${name} ${typeof info === 'string' ? info : JSON.stringify(info).slice(0, 600)}`); };
  const waitFor = async (fn, arg, ms = 10000) => { const end = Date.now() + ms; for (;;) { const v = await page.evaluate(fn, arg).catch(() => null); if (v) return v; if (Date.now() > end) return v; await sleep(120); } };

  await k.boot();
  const books = await page.evaluate(() => window.__app.state.library.books.map((b) => ({ id: b.id, t: b.title, f: b.format, rel: (b.relPath || '').replace(/\\/g, '/') })));
  const find = (rel) => books.find((b) => b.rel.endsWith(rel));
  const pdf = find('Sachbuch/Der Fluss im Jahreslauf.pdf'), epub = find('Romane/Am Ufer.epub');
  log('BOOKS ' + JSON.stringify({ pdf: pdf?.t, epub: epub?.t }));
  if (!pdf || !epub) { check('library', false, 'the test books of gen_reader_books.py are missing'); log(`SUMMARY reader-extras-check: ${pass} passed, ${fail} failed`); return; }

  async function openBook(b, wait = 1500) {
    await k.closeAll();
    await k.open('reader', { id: b.id }, wait);
    await page.waitForFunction(() => !document.querySelector('.rd-loading') && document.querySelector('.rd-view')?.renderer, null, { timeout: 60000 }).catch(() => {});
    await sleep(1200);
  }
  const key = async (kk) => { await page.evaluate(() => document.querySelector('.rd-root')?.focus()); await page.keyboard.press(kk); };
  /** the frames of the marks of a search hit in the shown pages or sections: [{ text, w, h }] with the text under them */
  const marks = () => page.evaluate(() => {
    const out = [];
    const r = document.querySelector('.rd-view')?.renderer;
    for (const c of r?.getContents?.() || []) {
      const roots = [c.doc, c.overlayer?.element].filter(Boolean);
      for (const root of roots) for (const g of root.querySelectorAll('.rd-fts-mark')) {
        for (const rect of g.querySelectorAll('rect')) out.push({ w: +rect.getAttribute('width'), h: +rect.getAttribute('height'), x: +rect.getAttribute('x'), y: +rect.getAttribute('y'), framed: rect.hasAttribute('stroke') });
      }
    }
    return out;
  });
  /** the text of the page documents / sections under the frame that is drawn thicker (the hit itself) */
  const hitText = () => page.evaluate(() => {
    const r = document.querySelector('.rd-view')?.renderer;
    for (const c of r?.getContents?.() || []) {
      const roots = [c.doc, c.overlayer?.element].filter(Boolean);
      for (const root of roots) {
        const rect = [...root.querySelectorAll('.rd-fts-mark rect')].find((x) => x.hasAttribute('stroke'));
        if (!rect) continue;
        const x = +rect.getAttribute('x') + +rect.getAttribute('width') / 2, y = +rect.getAttribute('y') + +rect.getAttribute('height') / 2;
        // the word under the middle of the frame, looked up in the document the frame belongs to
        const doc = c.doc;
        const rg = doc.caretRangeFromPoint ? doc.caretRangeFromPoint(x, y) : null;
        const node = rg?.startContainer;
        if (!node || node.nodeType !== 3) return { text: '', x, y };
        const s = node.data, i = Math.min(rg.startOffset, s.length - 1);
        let a = i, b = i;
        while (a > 0 && /[\p{L}­]/u.test(s[a - 1])) a--;
        while (b < s.length && /[\p{L}­]/u.test(s[b])) b++;
        return { text: s.slice(a, b).replace(/­/g, ''), x, y };
      }
    }
    return null;
  });
  const openSidebarTab = async (tab) => { await key(tab === 'search' ? 'f' : 'n'); await waitFor(() => document.querySelector('.rd-sidebar.open'), null, 4000); };
  const searchFor = async (q) => {
    const input = await page.waitForSelector('.rd-sb-search input', { timeout: 5000 });
    await input.fill(q);
    await input.press('Enter');
    return waitFor(() => document.querySelectorAll('.rd-sb-result').length, null, 30000);
  };

  // ---- PDF search ---------------------------------------------------------------------------------------------------
  if (PARTS.includes('pdf')) {
    log('--- pdf');
    const setView = (on) => page.evaluate(([id, on]) => window.api.settings.set({ reader: { textView: { [id]: on } } }), [pdf.id, on]);
    for (const text of [false, true]) {
      await setView(text);
      await openBook(pdf, 2000);
      const tvActive = await page.evaluate(() => !!window.__readerText?.active);
      check(`pdf ${text ? 'text view' : 'page view'}: the view is the expected one`, tvActive === text, { tvActive });
      await openSidebarTab('search');
      const n = await searchFor('treibholz');
      check(`pdf ${text ? 'text view' : 'page view'}: the search finds hits`, n >= 1, { n });
      const before = await marks();
      check(`pdf ${text ? 'text view' : 'page view'}: nothing is marked before a hit is chosen`, before.length === 0, { n: before.length });
      await page.click('.rd-sb-result');
      await waitFor(() => !document.querySelector('.rd-fts-chip')?.classList.contains('hidden'), null, 8000);
      let mk = [];
      for (let i = 0; i < 40; i++) { mk = await marks(); if (mk.length) break; await sleep(200); }
      check(`pdf ${text ? 'text view' : 'page view'}: the hit is marked`, mk.length >= 1 && mk.some((m) => m.framed), { marks: mk.length });
      const ht = await hitText();
      check(`pdf ${text ? 'text view' : 'page view'}: the framed mark lies on the searched word`, /treibholz/i.test(ht?.text || ''), ht);
      const label = await page.evaluate(() => document.querySelector('.rd-page')?.textContent || '');
      check(`pdf ${text ? 'text view' : 'page view'}: the reader shows the page of the hit`, /\b2\b/.test(label), label);
      const chip = await page.evaluate(() => document.querySelector('.rd-fts-q')?.textContent || '');
      check(`pdf ${text ? 'text view' : 'page view'}: the chip names the query`, /treibholz/i.test(chip), chip);
      await shot(`extras-pdf-${text ? 'text' : 'page'}`);
      // a second search drops the marks of the first one
      await page.fill('.rd-sb-search input', 'xyzxyz');
      await page.press('.rd-sb-search input', 'Enter');
      await sleep(2500);
      const gone = await marks();
      check(`pdf ${text ? 'text view' : 'page view'}: a new search removes the old marks`, gone.length === 0, { n: gone.length });
      // ✕ of the chip
      await page.fill('.rd-sb-search input', 'treibholz');
      await page.press('.rd-sb-search input', 'Enter');
      await waitFor(() => document.querySelectorAll('.rd-sb-result').length, null, 20000);
      await page.click('.rd-sb-result');
      for (let i = 0; i < 40; i++) { if ((await marks()).length) break; await sleep(200); }
      // the sidebar lies over the chip: close it first
      await page.click('.rd-sb-head .rd-btn');
      await sleep(400);
      await page.click('.rd-fts-clear');
      await sleep(400);
      check(`pdf ${text ? 'text view' : 'page view'}: the ✕ of the chip removes the marks`, (await marks()).length === 0);
    }
    await setView(false);
  }

  // ---- notes ----------------------------------------------------------------------------------------------------------
  if (PARTS.includes('notes')) {
    log('--- notes');
    await openBook(epub, 2000);
    /** selects the text of the nth paragraph of the section and lets the reader show its toolbar */
    const select = async (n) => {
      const ok = await page.evaluate((n) => {
        const c = document.querySelector('.rd-view').renderer.getContents()[0];
        const doc = c.doc;
        const ps = [...doc.querySelectorAll('p')].filter((p) => p.textContent.trim().length > 40);
        const p = ps[n]; if (!p) return null;
        const rg = doc.createRange(); rg.selectNodeContents(p);
        const sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(rg);
        doc.dispatchEvent(new doc.defaultView.Event('pointerup'));
        return p.textContent.replace(/\s+/g, ' ').trim().slice(0, 40);
      }, n);
      await waitFor(() => !document.querySelector('.rd-seltool')?.classList.contains('hidden'), null, 3000);
      return ok;
    };
    const first = await select(0);
    check('notes: text selected, toolbar shown', !!first, first);
    await page.click('.rd-seltool .rd-tb-color:nth-child(1)');      // yellow
    await sleep(500);
    const second = await select(1);
    check('notes: second paragraph selected', !!second, second);
    await page.click('.rd-seltool .rd-tb:has-text("Notiz"), .rd-seltool .rd-tb:has-text("Note")');
    await waitFor(() => document.querySelector('.rd-card .rd-note-input'), null, 3000);
    await page.click('.rd-card .rd-tb-color:nth-child(3)');          // blue
    await sleep(300);
    await page.click('.rd-card .rd-note-input');
    await page.keyboard.type('Testnotiz eins');
    await page.keyboard.press('Control+Enter');
    await sleep(500);
    const closed = await page.evaluate(() => document.querySelector('.rd-card')?.classList.contains('hidden'));
    check('notes: Ctrl+Enter in the note closes the card', closed === true, { closed });
    const saved = await page.evaluate(() => window.__app.state.library.books.find(Boolean) && true);
    await openSidebarTab('notes');
    const items = () => page.evaluate(() => [...document.querySelectorAll('.rd-sb-note')].map((e) => ({ quote: e.querySelector('.rd-sb-quote')?.textContent, note: e.querySelector('.rd-sb-item-note')?.textContent || '' })));
    let list = await items();
    check('notes: both highlights are listed, the note is saved', list.length === 2 && list.some((x) => x.note === 'Testnotiz eins'), list);
    const dots = await page.evaluate(() => document.querySelectorAll('.rd-sb-cf').length);
    check('notes: a colour filter with the two colours', dots === 2, { dots });
    await sleep(700);
    await shot('extras-notes');
    const clip = () => app.evaluate(({ clipboard }) => clipboard.readText());
    await app.evaluate(({ clipboard }) => clipboard.writeText('leer'));
    await page.click('.rd-sb-md');
    await sleep(500);
    let md = await clip();
    check('notes: Markdown of all highlights on the clipboard', /^# Am Ufer/.test(md) && md.includes('> ') && md.includes('Testnotiz eins') && (md.match(/^> /gm) || []).length >= 2, md.slice(0, 400));
    // blue off: only the yellow highlight is left
    const blueNote = list.find((x) => x.note).quote;
    await page.click('.rd-sb-cf:nth-child(2)');
    await sleep(300);
    list = await items();
    check('notes: the filter hides the blue highlight', list.length === 1 && list[0].note === '', list);
    await shot('extras-notes-filtered');
    await page.click('.rd-sb-md');
    await sleep(500);
    md = await clip();
    check('notes: Markdown of the filtered list only', !md.includes('Testnotiz eins') && (md.match(/^> /gm) || []).length >= 1 && !md.includes(String(blueNote).slice(0, 25)), md.slice(0, 400));
    await page.click('.rd-sb-cf:nth-child(2)');
    await sleep(300);
    check('notes: the filter shows all again', (await items()).length === 2);
    log('MARKDOWN ' + JSON.stringify(md.slice(0, 500)));
    void saved;
  }

  // ---- sleep timer ----------------------------------------------------------------------------------------------------
  if (PARTS.includes('sleep')) {
    log('--- sleep');
    await openBook(epub, 2000);
    // a client that makes no sound and needs no voice: it "speaks" a sentence every 150 ms and records the volume it is given
    await page.evaluate(() => {
      window.__fakeVolumes = [];
      window.__readerTts.testClient = {
        missingVoice: async () => null, voices: async () => [], englishVoices: () => [],
        speak(sentences, opts) {
          let i = -1, stopped = false, paused = false;
          const t = setInterval(() => {
            if (stopped || paused) return;
            i++;
            if (i >= sentences.length) { clearInterval(t); stopped = true; opts.onEnd?.(); return; }
            opts.onSentence?.(i);
          }, 150);
          if (opts.volume != null) window.__fakeVolumes.push(opts.volume);
          return {
            get paused() { return paused; }, get lang() { return opts.lang || 'de'; },
            pause() { paused = true; }, resume() { paused = false; }, stop() { stopped = true; clearInterval(t); },
            skip(d) { i = Math.max(-1, Math.min(sentences.length, i + d - 1)); }, setVolume(v, ramp) { window.__fakeVolumes.push(+v.toFixed(3)); },
          };
        },
      };
      window.__readerTts.testTime = { minute: 3, fade: 1.5 };
    });
    const started = async () => { await page.evaluate(() => window.__readerTts.start()); return waitFor(() => window.__readerTts.active && window.__readerTts.current >= 0, null, 30000); };
    check('sleep: read-aloud runs', !!(await started()), await page.evaluate(() => ({ active: window.__readerTts.active, current: window.__readerTts.current, bar: document.querySelector('.rd-ttsbar')?.textContent })));
    await page.evaluate(() => window.__readerTts.setSleep(1));
    let s = await page.evaluate(() => window.__readerTts.sleep);
    check('sleep: the timer is set', s?.mode === 'minutes' && s.minutes === 1, s);
    check('sleep: the bar shows it', !!(await page.evaluate(() => document.querySelector('.rd-tts-sleep.on')?.textContent)), await page.evaluate(() => document.querySelector('.rd-tts-sleep')?.textContent));
    const fading = await waitFor(() => window.__readerTts.sleep?.fading && window.__readerTts.sleep.level < 1, null, 6000);
    check('sleep: the volume fades before the end', !!fading);
    const stopped = await waitFor(() => !window.__readerTts.active, null, 8000);
    check('sleep: the reading stops at the end', !!stopped);
    const vols = await page.evaluate(() => window.__fakeVolumes);
    check('sleep: the client is given falling volumes down to 0', vols.length >= 3 && vols.some((v) => v > 0 && v < 1) && vols[vols.length - 1] === 0, vols);
    check('sleep: the timer is cleared after it ran', (await page.evaluate(() => window.__readerTts.sleep)) === null);
    check('sleep: the bar is gone', await page.evaluate(() => document.querySelector('.rd-ttsbar')?.classList.contains('hidden')));

    // Off and Stop clear it
    await started();
    await page.evaluate(() => window.__readerTts.setSleep(15));
    await page.evaluate(() => window.__readerTts.setSleep(null));
    check('sleep: Off clears the timer', (await page.evaluate(() => window.__readerTts.sleep)) === null);
    await page.evaluate(() => window.__readerTts.setSleep(30));
    await page.evaluate(() => window.__readerTts.stop());
    check('sleep: Stop clears the timer', (await page.evaluate(() => window.__readerTts.sleep)) === null);

    // the menu
    await started();
    await page.click('.rd-tts-sleep');
    const entries = await waitFor(() => [...document.querySelectorAll('.rd-sleep-item')].map((e) => e.textContent), null, 3000);
    check('sleep: the menu offers 15, 30, 45, 60, chapter end and Off', entries?.length === 6 && /15/.test(entries[0]) && /60/.test(entries[3]) && /Kapitel|chapter/i.test(entries[4]), entries);
    await shot('extras-sleep-menu');
    await page.click('.rd-sleep-item:nth-child(2)');
    await sleep(300);
    s = await page.evaluate(() => window.__readerTts.sleep);
    check('sleep: 30 minutes from the menu', s?.mode === 'minutes' && s.minutes === 30, s);
    check('sleep: the menu closed', !(await page.evaluate(() => document.querySelector('.rd-sleep-menu'))));
    await shot('extras-sleep-bar');

    // the end of the chapter: the reading of the section stops after its last sentence
    await page.evaluate(() => window.__readerTts.stop());
    await started();
    await page.evaluate(() => window.__readerTts.setSleep('chapter'));
    const idx0 = await page.evaluate(() => document.querySelector('.rd-view').renderer.getContents()[0]?.index);
    const endedCh = await waitFor(() => !window.__readerTts.active, null, 120000);
    const idx1 = await page.evaluate(() => document.querySelector('.rd-view').renderer.getContents()[0]?.index);
    check('sleep: "end of chapter" stops the reading at the end of the section', !!endedCh && idx0 === idx1, { idx0, idx1 });
    check('sleep: the chapter timer is cleared', (await page.evaluate(() => window.__readerTts.sleep)) === null);
    await page.evaluate(() => { window.__readerTts.testClient = null; });
  }

  const errs = k.newErrors();
  check('no page errors', errs.length === 0, errs);
  log(`SUMMARY reader-extras-check: ${pass} passed, ${fail} failed`);
};
