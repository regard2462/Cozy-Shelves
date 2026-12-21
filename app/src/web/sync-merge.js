// Two devices changed the same document: the version both started from says who changed what. Pure (tests:
// server/test-server.js). `base` is what the server held when this device last heard from it, `mine` what the device
// has now, `theirs` what the server holds now.
//   a field only one side changed         that side's value
//   numbers that count (seconds, visits)  both increases
//   lists of things with an id            additions of both stay, a removal counts unless the other side edited the thing
//   anything else both changed            the side `prefer` names
const COUNTERS = new Set(['readingSeconds', 'timesOpened', 'seconds']);
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export function equal(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (!plain(a) || !plain(b)) return false;
  // a key that holds undefined is no key: it does not survive JSON
  const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => equal(a[k], b[k]));
}
/** What a thing in a list is known by; the history names the same book many times. */
const nameOf = (x) => (x.at !== undefined ? `${x.id}|${x.at}|${x.type}` : x.id);
const named = (a) => Array.isArray(a) && a.every((x) => plain(x) && x.id !== undefined);

export function merge3(base, mine, theirs, { prefer = 'theirs', count = false, reset = false } = {}) {
  if (equal(mine, theirs)) return mine;
  if (count && typeof mine === 'number' && typeof theirs === 'number') {
    // without a common start both counted from nothing, unless the server lost its memory: then one holds the other
    if (typeof base !== 'number') return reset ? Math.max(mine, theirs) : mine + theirs;
    return theirs + mine - base;
  }
  if (base !== undefined && equal(base, mine)) return theirs;
  if (base !== undefined && equal(base, theirs)) return mine;
  if (plain(mine) && plain(theirs)) {
    const out = {}, b = plain(base) ? base : {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      if (k === '__proto__') continue;
      const inMine = mine[k] !== undefined, inTheirs = theirs[k] !== undefined;
      let v;
      if (inMine && inTheirs) v = merge3(b[k], mine[k], theirs[k], { prefer, reset, count: count || COUNTERS.has(k) });
      // one side has no such field: it was removed there, or added here
      else if (b[k] === undefined) v = inMine ? mine[k] : theirs[k];
      else v = equal(b[k], inMine ? mine[k] : theirs[k]) ? undefined : (inMine ? mine[k] : theirs[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (named(mine) && named(theirs)) {
    const by = (a) => new Map((named(a) ? a : []).map((x) => [nameOf(x), x])), b = by(base), m = by(mine), t = by(theirs), out = [];
    // the order of the preferred side, what only the other one has comes behind
    const [first, second] = prefer === 'mine' ? [m, t] : [t, m];
    for (const k of new Set([...first.keys(), ...second.keys()])) {
      const x = m.get(k), y = t.get(k), was = b.get(k);
      if (x && y) out.push(merge3(was, x, y, { prefer, reset }));
      else if (!was || !equal(was, x || y)) out.push(x || y);
    }
    return out;
  }
  return prefer === 'mine' ? mine : theirs;
}

/** One document of the synchronisation: which side wins where both changed the same field, and what is special. */
export function mergeDoc(c, base, mine, theirs, { reset = false } = {}) {
  // a book: the device that read it last knows the place
  if (c === 'book') return merge3(base, mine, theirs, { prefer: (mine.lastRead || 0) > (theirs.lastRead || 0) ? 'mine' : 'theirs', reset });
  // a day of the statistics: { seconds, books: { id: seconds } }, everything in it counts up
  if (c === 'day') return merge3(base, mine, theirs, { count: true, reset });
  if (c === 'history') return merge3(base, mine, theirs).sort((a, b) => b.at - a.at).slice(0, 500);
  return merge3(base, mine, theirs, { prefer: base === undefined ? 'theirs' : 'mine' });
}
