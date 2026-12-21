// Finding a book without typing ("Stöbern", ui/browse.js): every choice narrows the library down, and each choice still
// open says how many books it would leave. Three clicks take ten thousand books to a handful: a department or a language,
// the letter of the author, the second letter. Pure: no DOM, tested in app/src/ui/__tests__.
const ARTICLES = /^(der|die|das|den|dem|des|ein|eine|einer|eines|the|an?|le|la|les|l'|un|une|el|los|las|il|lo|gli)\s+(?=\S)/i;
const TITLES = /^(dr|prof|sir|jr|sr|phd|md|ii|iii|iv)\.?$/i;
const PARTICLES = new Set(['von', 'van', 'de', 'der', 'den', 'du', 'di', 'da', 'del', 'della', 'le', 'la', 'zu', 'zur', 'ter', 'ten', 'st.']);

const bare = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[øØ]/g, 'o').replace(/[æÆ]/g, 'ae').replace(/[łŁ]/g, 'l').toLowerCase();
/** The letters a word is filed under: 'ma' for „Mann“. A digit or another script is '#'. */
export function lettersOf(s) {
  const w = bare(s).replace(/^[^\p{L}\p{N}]+/u, '');
  if (!/^[a-z]/.test(w)) return '#';
  const two = w.replace(/[^a-z]/g, '').slice(0, 2);
  return two;
}
export const titleKey = (t) => bare(String(t || '').replace(/^["'„“«»‚‘(\[]+/, '').replace(ARTICLES, ''));
/** The first author of a book, and the name they are filed under: "Thomas Mann & …" → "Mann, Thomas". */
export function surnameFirst(author) {
  const first = String(author || '').split(/\s*(?:;|&|\band\b|\bund\b|\/)\s*/i)[0].trim();
  if (!first) return '';
  const parts = first.split(/\s*,\s*/);
  if (parts.length > 1 && !TITLES.test(parts[1])) {
    // "Mann, Thomas" is filed already; "Thomas Mann, Heinrich Mann" is a list of whole names
    if (!/\s/.test(parts[0]) || (parts.length === 2 && !/\s/.test(parts[1])) || PARTICLES.has(bare(parts[0].split(/\s+/)[0]))) return parts.slice(0, 2).join(', ');
  }
  const words = parts[0].split(/\s+/).filter((w) => !TITLES.test(w));
  if (words.length < 2) return words[0] || first;
  const last = words.pop();
  return `${last}, ${words.join(' ')}`;
}

export const FACETS = ['department', 'shelf', 'author', 'series', 'language', 'format', 'decade', 'status'];
const statusOf = (b) => (b.finished || (b.progress || 0) >= 0.985 ? 'finished' : (b.progress || 0) > 0 || b.lastRead ? 'reading' : 'unread');

/** The books with everything the choices need, made once per state of the library. */
export function indexBooks(books) {
  return books.map((book) => {
    const author = surnameFirst(book.author), year = parseInt(book.year, 10);
    return {
      book, titleKey: titleKey(book.title), authorKey: bare(author),
      byTitle: lettersOf(titleKey(book.title)), byAuthor: author ? lettersOf(author) : '#',
      department: book.department || '', shelf: book.shelf || '', author, series: String(book.series || '').trim(),
      language: String(book.language || '').slice(0, 2).toLowerCase(), format: book.format || '',
      decade: year >= 1000 && year <= 2200 ? String(Math.floor(year / 10) * 10) : '', status: statusOf(book),
    };
  });
}

/**
 * @param sel  { department, shelf, author, series, language, format, decade, status, letter: 'm' | 'ma' | '#', by: 'author' | 'title' }
 * @returns { hits, facets: { name: [[value, count], …] }, letters: Map(letter → count), second: Map('ma' → count) }
 *   A facet counts the books that fit all the OTHER choices, so that the chosen value can be exchanged for another one.
 */
export function narrow(index, sel = {}) {
  const by = sel.by === 'title' ? 'byTitle' : 'byAuthor', letter = sel.letter || '';
  const chosen = FACETS.filter((f) => sel[f]);
  const counts = Object.fromEntries(FACETS.map((f) => [f, new Map()])), letters = new Map(), second = new Map(), hits = [];
  const up = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (const e of index) {
    let miss = 0, missed = null;
    for (const f of chosen) if (e[f] !== sel[f]) { miss++; missed = f; if (miss > 1) break; }
    if (miss > 1) continue;
    const l = e[by], fits = !letter || l === letter || (letter.length === 1 && l[0] === letter);
    if (miss === 1) { if (fits && e[missed]) up(counts[missed], e[missed]); continue; }
    up(letters, l[0]);
    if (letter && l[0] === letter[0] && l.length > 1) up(second, l);
    if (!fits) continue;
    hits.push(e);
    for (const f of FACETS) if (e[f]) up(counts[f], e[f]);
  }
  const facets = {};
  for (const f of FACETS) facets[f] = [...counts[f]].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  facets.decade.sort((a, b) => b[0] - a[0]);
  return { hits, facets, letters, second };
}

/** Is a facet worth showing? One value for every book says nothing. */
export const tells = (list, chosen, hits) => !!chosen || list.length > 1 || (list.length === 1 && list[0][1] < hits);

export function order(hits, sort, seed = 1) {
  const c = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
  const name = (a, b) => c.compare(a.authorKey || '\uffff', b.authorKey || '\uffff') || c.compare(a.book.series || '', b.book.series || '') || (a.book.seriesIndex || 0) - (b.book.seriesIndex || 0) || c.compare(a.titleKey, b.titleKey);
  const mix = (e) => { let h = seed | 0; for (const ch of String(e.book.id)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); h ^= h >>> 13; return Math.imul(h, 1540483477) >>> 0; };
  const by = {
    author: name, title: (a, b) => c.compare(a.titleKey, b.titleKey),
    added: (a, b) => (b.book.addedAt || 0) - (a.book.addedAt || 0), read: (a, b) => (b.book.lastRead || 0) - (a.book.lastRead || 0),
  }[sort];
  if (by) return [...hits].sort(by);
  return hits.map((e) => [mix(e), e]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);   // 'chance'
}
