// The posters on the walls (settings.posters) as numbers: pure, no three.js, no DOM (app/src/ui/__tests__/run.js).
// A poster: { id, img, wall, u, y, w, ratio, rot, edge?, title?, bookId? }
//   img    its picture in the picture store (core/poster-store.js)
//   wall   the wall face (world/walls.js wallSpecs: 'hall:south' …); u metres from its left end as seen from the room,
//          y metres above the floor, both to the middle of the poster
//   w      width in metres, ratio height / width, rot degrees counter-clockwise as seen from the room
// Their order in the list is the order they were stuck on: a later one lies over an earlier one.
export const MIN_W = 0.12, MAX_W = 4, MAX_POSTERS = 150;
const RAD = Math.PI / 180;
const num = (v, lo, hi, or) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : or);

/** −180 … 180 */
export const turn = (deg) => { let d = ((+deg || 0) % 360 + 360) % 360; if (d > 180) d -= 360; return Math.round(d * 10) / 10; };
/** The next multiple of 45° in the direction `dir`. */
export const nextEighth = (deg, dir = 1) => turn(dir > 0 ? (Math.floor(deg / 45 + 1e-6) + 1) * 45 : (Math.ceil(deg / 45 - 1e-6) - 1) * 45);
/** One notch of the wheel: a twelfth larger or smaller. */
export const resize = (w, steps) => Math.min(MAX_W, Math.max(MIN_W, w * Math.pow(1.08, steps)));

/** A list from the settings, whatever it holds: only posters that can be hung. */
export function cleanPosters(list) {
  const seen = new Set(), out = [];
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || typeof p.id !== 'string' || typeof p.img !== 'string' || typeof p.wall !== 'string' || seen.has(p.id)) continue;
    if (!Number.isFinite(p.u) || !Number.isFinite(p.y)) continue;
    seen.add(p.id);
    out.push({ ...p, w: num(p.w, MIN_W, MAX_W, 0.6), ratio: num(p.ratio, 0.1, 10, 1.4), rot: turn(p.rot) });
    if (out.length >= MAX_POSTERS) break;
  }
  return out;
}

/** Half the width and height of the upright box round a turned poster. */
export function extent(p) {
  const c = Math.abs(Math.cos(p.rot * RAD)), s = Math.abs(Math.sin(p.rot * RAD)), a = p.w / 2, b = p.w * p.ratio / 2;
  return [a * c + b * s, a * s + b * c];
}
/** A point of the poster (fx, fy: −1 … 1 from the middle) on the wall. */
export function pointOf(p, fx, fy) {
  const c = Math.cos(p.rot * RAD), s = Math.sin(p.rot * RAD), a = fx * p.w / 2, b = fy * p.w * p.ratio / 2;
  return [p.u + a * c - b * s, p.y + a * s + b * c];
}
/** Does the poster cover the wall's point (u, y)? */
export function covers(p, u, y) {
  const c = Math.cos(p.rot * RAD), s = Math.sin(p.rot * RAD), du = u - p.u, dy = y - p.y;
  return Math.abs(du * c + dy * s) <= p.w / 2 && Math.abs(-du * s + dy * c) <= p.w * p.ratio / 2;
}
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
/** Do two posters lie on each other (separating axes of two turned rectangles)? */
export function overlap(a, b) {
  if (a.wall !== b.wall) return false;
  const A = CORNERS.map(([x, y]) => pointOf(a, x, y)), B = CORNERS.map(([x, y]) => pointOf(b, x, y));
  for (const r of [a.rot, a.rot + 90, b.rot, b.rot + 90]) {
    const c = Math.cos(r * RAD), s = Math.sin(r * RAD);
    const span = (P) => { const v = P.map(([x, y]) => x * c + y * s); return [Math.min(...v), Math.max(...v)]; };
    const [a0, a1] = span(A), [b0, b1] = span(B);
    if (a1 <= b0 + 1e-4 || b1 <= a0 + 1e-4) return false;
  }
  return true;
}

/** How many sheets lie under each poster at its thickest place: id → 0, 1, 2 … (how far it stands off the wall). */
export function layersOf(list) {
  const out = new Map(), walls = new Map();
  for (const p of list) {
    const before = walls.get(p.wall) || [];
    let l = 0;
    for (const q of before) if (out.get(q.id) >= l && overlap(p, q)) l = out.get(q.id) + 1;
    out.set(p.id, l); before.push(p); walls.set(p.wall, before);
  }
  return out;
}

/**
 * Another place in the pile: dir 1 over the next sheet that lies on it, -1 under the next one below it, ±Infinity to
 * the very top or bottom. Sheets that do not touch it do not count: one press always changes what is seen.
 * @returns the new list, or the same one when there is nothing to pass
 */
export function restack(list, id, dir) {
  const i = list.findIndex((p) => p.id === id);
  if (i < 0) return list;
  const p = list[i], rest = list.filter((q) => q !== p);
  if (dir === Infinity) return i === list.length - 1 ? list : [...rest, p];
  if (dir === -Infinity) return i === 0 ? list : [p, ...rest];
  for (let j = i + dir; j >= 0 && j < list.length; j += dir) {
    if (!overlap(p, list[j])) continue;
    const at = rest.indexOf(list[j]) + (dir > 0 ? 1 : 0);
    return [...rest.slice(0, at), p, ...rest.slice(at)];
  }
  return list;
}
/** Can it go up, can it go down? */
export const canRestack = (list, id) => ({ up: restack(list, id, 1) !== list, down: restack(list, id, -1) !== list });

/** The poster moved so that it stays on its wall: between the wall's ends, above the panelling, below the cornice. */
export function fitTo(p, wall) {
  const [ex, ey] = extent(p), top = wall.top ?? wall.y1, low = wall.y0 + 0.03;
  const mid = (v, a, b) => (a > b ? (a + b) / 2 : Math.min(b, Math.max(a, v)));
  return { ...p, u: mid(p.u, ex + 0.01, wall.len - ex - 0.01), y: mid(p.y, low + ey, top - ey) };
}
/** Is the wall bare there: does the sheet hang on it without touching a poster, a picture, a lamp or a piece of furniture? */
export function bare(p, wall, list) {
  if (!hangs(p, wall) || list.some((q) => overlap(p, q))) return false;
  const [ex, ey] = extent(p);
  return !wall.blocks?.some((b) => p.u + ex > b.u0 && p.u - ex < b.u1 && p.y + ey > b.y0 && p.y - ey < b.y1);
}
/** Is there wall behind all of it: no door, no window, nothing built in front of the wall? */
export function hangs(p, wall) {
  const [, ey] = extent(p), top = wall.top ?? wall.y1;
  if (p.y - ey < wall.y0 - 0.01 || p.y + ey > top + 0.06) return false;
  for (const fx of [-0.98, -0.5, 0, 0.5, 0.98]) for (const fy of [-0.98, -0.5, 0, 0.5, 0.98]) {
    const [u, y] = pointOf(p, fx, fy);
    if (!wall.parts.some((q) => u >= q.u0 - 0.005 && u <= q.u1 + 0.005 && y >= q.y0 - 0.005 && y <= q.y1 + 0.2)) return false;
    if (wall.blocks?.some((b) => b.hard && u > b.u0 && u < b.u1 && y > b.y0 && y < b.y1)) return false;
  }
  return true;
}
