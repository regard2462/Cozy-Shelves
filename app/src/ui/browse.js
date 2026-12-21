// "Stöbern" (key U, the menu, the card of a book): a book found without typing a word. A wall of covers and, beside it,
// what the library can be narrowed down by; every choice shows how many books it leaves and the rest follows at once
// (core/facets.js). The strip of letters works twice: M, then Ma, Me, Mi …
import { h, clear } from '../core/dom.js';
import { tr, i18n } from '../core/i18n.js';
import { coverSrc } from '../core/cover-art.js';
import { hasCoverImage } from '../world/book-art.js';
import { FACETS, indexBooks, narrow, order, tells } from '../core/facets.js';

const PAGE = 72;      // covers made at a time
const SHORT = 7;      // values of a facet before "alle zeigen"
const LONG = 300;     // and after it
const LETTERS = [...'abcdefghijklmnopqrstuvwxyz', '#'];
const NAMES = {
  department: { de: 'Abteilung', en: 'Department' }, shelf: { de: 'Regal', en: 'Shelf' }, author: { de: 'Autor', en: 'Author' }, series: { de: 'Reihe', en: 'Series' },
  language: { de: 'Sprache', en: 'Language' }, format: { de: 'Format', en: 'Format' }, decade: { de: 'Erschienen', en: 'Published' }, status: { de: 'Gelesen?', en: 'Read?' },
};
const STATUS = { unread: { de: 'Ungelesen', en: 'Unread' }, reading: { de: 'Angefangen', en: 'In progress' }, finished: { de: 'Gelesen', en: 'Finished' } };
// kept while the app runs: closed and opened again, the search goes on where it was
let last = { sel: {}, sort: 'author' };

export async function mount(container, ctx, params = {}) {
  let sel = params.sel ? { ...params.sel } : { ...last.sel }, sort = params.sel ? 'author' : last.sort, seed = Date.now() | 0;
  let source = null, index = [], shown = [], made = 0;
  const wide = new Set();   // the facets shown in full
  const num = (n) => n.toLocaleString(i18n.lang);
  let langName; try { langName = new Intl.DisplayNames([i18n.lang], { type: 'language' }); } catch { /* the code does */ }
  const label = (f, v) => (f === 'status' ? tr(STATUS[v]) : f === 'format' ? v.toUpperCase() : f === 'decade' ? tr({ de: `${v} bis ${+v + 9}`, en: `${v} to ${+v + 9}` })
    : f === 'language' ? (() => { try { return langName?.of(v) || v; } catch { return v; } })()
      : f === 'department' && i18n.lang === 'en' ? (ctx.state.library.departments.find((d) => d.name === v)?.nameEn || v) : v);

  const panel = h('div.panel.browse-panel'); container.appendChild(panel);
  const side = h('div.stb-side'), chips = h('div.stb-chips'), strip = h('div.stb-letters'), grid = h('div.stb-grid'), end = h('div.stb-end'), wall = h('div.stb-wall', grid, end), count = h('span.stb-count');
  const by = h('div.seg.small', [['author', tr({ de: 'Autor', en: 'Author' })], ['title', tr({ de: 'Titel', en: 'Title' })]].map(([k, l]) => h('button', { type: 'button', dataset: { by: k }, onclick: () => { sel.by = k; delete sel.letter; if (sort === 'author' || sort === 'title') sort = k; draw(); } }, l)));
  const sorts = h('select.input.stb-sort', { 'aria-label': tr({ de: 'Reihenfolge', en: 'Order' }), onchange: (e) => { sort = e.target.value; seed = Date.now() | 0; draw(); } },
    [['author', tr({ de: 'Nach Autor', en: 'By author' })], ['title', tr({ de: 'Nach Titel', en: 'By title' })], ['added', tr({ de: 'Neueste zuerst', en: 'Newest first' })], ['read', tr({ de: 'Zuletzt gelesen', en: 'Last read' })], ['chance', tr({ de: 'Gemischt', en: 'Shuffled' })]].map(([v, l]) => h('option', { value: v }, l)));
  panel.append(
    h('div.panel-header', tr({ de: 'Stöbern', en: 'Browse' }), count, h('span.spacer'),
      h('button.btn.small', { type: 'button', title: tr({ de: 'Ein zufälliges Buch aus dieser Auswahl', en: 'A random book from this selection' }), onclick: () => { if (shown.length) open(shown[Math.floor(Math.random() * shown.length)].book); } }, tr({ de: 'Überrasch mich', en: 'Surprise me' })),
      h('button.btn.icon', { title: tr({ de: 'Schließen', en: 'Close' }), 'aria-label': tr({ de: 'Schließen', en: 'Close' }), onclick: ctx.close }, '✕')),
    h('div.stb-body', side, h('div.stb-main', h('div.stb-top', by, strip, sorts), chips, wall)));

  const open = (book) => { ctx.audio?.sfx?.('page'); ctx.openPanel('bookinfo', { id: book.id }); };
  const set = (f, v) => {
    if (sel[f] === v) delete sel[f]; else sel[f] = v;
    if (f === 'department') delete sel.shelf;   // a shelf belongs to its department
    ctx.audio?.sfx?.('click');
    draw();
  };
  /** Backspace, and the last chip: the choice made last goes first. */
  const undo = () => {
    if (sel.letter?.length > 1) sel.letter = sel.letter[0];
    else { const k = Object.keys(sel).filter((x) => x !== 'by').pop(); if (!k) return false; delete sel[k]; if (k === 'department') delete sel.shelf; }
    draw(); return true;
  };

  const tile = ({ book: b }) => {
    const src = hasCoverImage(b) ? coverSrc(b, ctx.api) : null, c = b.coverColor || '#5a6b78';
    return h('div.stb-tile',
      h('button.stb-book', { type: 'button', title: [b.title, b.author].filter(Boolean).join('\n'), onclick: () => open(b) },
        src ? h('img', { src, alt: '', loading: 'lazy', decoding: 'async' }) : h('span.stb-plain', { style: { background: `linear-gradient(160deg, ${c}, color-mix(in oklab, ${c} 62%, #000))` } }, b.title || '?'),
        h('span.stb-name', b.title || '?'), h('span.stb-author', b.author || '')),
      h('button.stb-go', { type: 'button', title: tr({ de: 'Im Regal zeigen', en: 'Show on the shelf' }), 'aria-label': tr({ de: 'Im Regal zeigen', en: 'Show on the shelf' }), onclick: () => { if (!ctx.state.entered) ctx.bus.emit('world:enter'); ctx.bus.emit('world:goto-book', { id: b.id }); } }, '⌖'));
  };
  const more = () => { const next = shown.slice(made, made + PAGE); made += next.length; grid.append(...next.map(tile)); end.textContent = made < shown.length ? tr({ de: `… ${num(shown.length - made)} weitere`, en: `… ${num(shown.length - made)} more` }) : ''; };
  const near = new IntersectionObserver((x) => { if (made && made < shown.length && x.some((e) => e.isIntersecting)) { more(); near.unobserve(end); near.observe(end); } }, { root: wall, rootMargin: '900px 0px' });
  near.observe(end);

  function draw({ keep = false } = {}) {
    const at = keep ? wall.scrollTop : 0, sideAt = side.scrollTop, had = made;
    if (source !== ctx.state.library.books) { source = ctx.state.library.books; index = indexBooks(source); }
    const r = narrow(index, sel);
    last = { sel: { ...sel }, sort };
    shown = order(r.hits, sort, seed);
    count.textContent = shown.length === 1 ? tr({ de: '1 Buch', en: '1 book' }) : tr({ de: `${num(shown.length)} Bücher`, en: `${num(shown.length)} books` });
    sorts.value = sort;
    for (const b of by.children) b.classList.toggle('on', b.dataset.by === (sel.by || 'author'));

    clear(strip);
    const letter = (k, n, text) => h('button.stb-letter', { type: 'button', class: sel.letter === k || (k.length === 1 && sel.letter?.[0] === k) ? 'on' : '', disabled: !n, title: n ? num(n) : '', onclick: () => { if (sel.letter === k) { if (k.length > 1) sel.letter = k[0]; else delete sel.letter; } else sel.letter = k; draw(); } }, text);
    strip.append(h('div.stb-row', LETTERS.map((k) => letter(k, r.letters.get(k), k.toUpperCase()))));
    // the second letter helps while the first one leaves more than a screen of books
    if (sel.letter && sel.letter !== '#' && (sel.letter.length > 1 || shown.length > 24) && r.second.size > 1) strip.append(h('div.stb-row.second', [...r.second].sort().map(([k, n]) => letter(k, n, k[0].toUpperCase() + k[1]))));

    clear(chips);
    const chosen = FACETS.filter((f) => sel[f]);
    for (const f of chosen) chips.append(h('button.stb-chip', { type: 'button', title: tr({ de: 'Diese Auswahl aufheben', en: 'Remove this choice' }), onclick: () => set(f, sel[f]) }, label(f, sel[f]), h('span', '✕')));
    if (chosen.length + (sel.letter ? 1 : 0) > 1) chips.append(h('button.stb-chip.all', { type: 'button', onclick: () => { sel = sel.by ? { by: sel.by } : {}; draw(); } }, tr({ de: 'Alles zurücksetzen', en: 'Start over' })));

    clear(side);
    for (const f of FACETS) {
      const list = r.facets[f];
      if (!tells(list, sel[f], shown.length)) continue;
      if (f === 'shelf' && !sel.department && list.length > 60) continue;   // the shelves of every department at once help nobody
      let vals = list.slice(0, wide.has(f) ? LONG : SHORT);
      if (sel[f] && !vals.some(([v]) => v === sel[f])) vals = [[sel[f], list.find(([v]) => v === sel[f])?.[1] || 0], ...vals];
      const all = wide.has(f) && f !== 'decade' ? [...vals].sort((a, b) => a[0].localeCompare(b[0], i18n.lang, { numeric: true })) : vals;
      side.append(h('section.stb-facet', h('h3', tr(NAMES[f])),
        all.map(([v, n]) => h('button.stb-val', { type: 'button', 'aria-pressed': String(sel[f] === v), class: sel[f] === v ? 'on' : '', onclick: () => set(f, v) }, h('span', label(f, v)), h('small', num(n)))),
        list.length > SHORT ? h('button.stb-all', { type: 'button', onclick: () => { if (wide.has(f)) wide.delete(f); else wide.add(f); draw({ keep: true }); } }, wide.has(f) ? tr({ de: 'Weniger zeigen', en: 'Show fewer' }) : list.length > LONG ? tr({ de: `Die ${LONG} häufigsten zeigen`, en: `Show the ${LONG} most frequent` }) : tr({ de: `Alle ${num(list.length)} zeigen`, en: `Show all ${num(list.length)}` })) : null));
    }
    side.scrollTop = sideAt;

    clear(grid); made = 0;
    if (shown.length) do more(); while (keep && made < had && made < shown.length); else end.textContent = tr({ de: 'Kein Buch passt zu dieser Auswahl.', en: 'No book fits this selection.' });
    wall.scrollTop = at;
  }
  draw();
  // new books while a library is read in: the wall follows, but keeps its place and does not flicker with every book
  const timer = setInterval(() => { if (source !== ctx.state.library.books) draw({ keep: true }); }, 3000);
  return {
    unmount() { clearInterval(timer); near.disconnect(); },
    onKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target?.tagName === 'SELECT') return false;
      if (e.code === 'KeyU' && e.shiftKey) { ctx.close(); return true; }
      if (e.key === 'Backspace') return undo();
      // a letter on the keyboard is a click on the strip
      if (/^[a-z]$/i.test(e.key)) {
        const k = e.key.toLowerCase(), r = narrow(index, { ...sel, letter: sel.letter?.[0] }), two = sel.letter?.length === 1 ? sel.letter + k : '';
        if (two && r.second.has(two)) sel.letter = two; else if (r.letters.has(k)) sel.letter = k; else return true;
        draw(); return true;
      }
      return false;
    },
  };
}
