// The marks of a hit of the reader's own search (sidebar.js): the search finds letters inside words, which the rules
// of the index (textnorm.js) do not, so its hits are marked as a plain substring, accents and case ignored.
const foldChars = (s) => s.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu, '');
export const literalNeedle = (q) => foldChars(String(q || '')).replace(/\s+/g, ' ').trim();

/** Every place of `needle` (made by literalNeedle) in `text`: [{ a, b, exact }] with the offsets in `text`. */
export function literalMatches(text, needle) {
  const out = [];
  if (!needle) return out;
  let hay = '';
  const map = [];
  for (let i = 0; i < text.length; i++) for (const c of foldChars(text[i])) { hay += c; map.push(i); }
  for (let at = 0; ;) {
    const k = hay.indexOf(needle, at);
    if (k < 0) break;
    out.push({ a: map[k], b: map[k + needle.length - 1] + 1, exact: true });
    at = k + Math.max(1, needle.length);
  }
  return out;
}
