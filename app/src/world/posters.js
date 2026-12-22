// The pictures the reader sticks on the walls themselves (settings.posters, core/poster-math.js): own images and covers,
// any size, any angle, over and under each other. One flat mesh per poster, a hand's width of paper in front of the
// plaster; the sheets of a pile stand a millimetre and a half apart, in the order they were stuck on.
//
//   hung       apply(settings.posters) brings the walls up to date: only what changed is built again
//   in hand    pick up (carry): the poster follows the crosshair along the walls as a preview, tinted red where it
//              cannot hang (a door, a window, the chimney); scale(), rotate(), place(), cancel()
//   aimed at   pick(ray) for the look ray (world-actions.js): the sheet on top answers
//   bare wall  bareSpot(ray): a free piece of wall close in front, where a poster could go (the hint "Leere Wand")
import * as THREE from 'three';
import { cleanPosters, layersOf, covers, fitTo, hangs, bare, resize, turn, nextEighth, MAX_POSTERS } from '../core/poster-math.js';
import { picture, drawPicture } from '../core/poster-store.js';

const OFF = 0.007, SHEET = 0.0015;        // metres off the plaster (the wall finish lies at 4 mm), and per sheet below
const REACH = 7, CARRY = 16;              // how far a hung one is aimed at, how far one in the hand reaches
// how fine a picture is drawn on its sheet; a phone keeps to less
const PX_PER_M = 1000, PX_MIN = 256, PX_MAX = 1800, PHONE = 0.62;
// a bare piece of wall is one with room for a sheet of this size, looked at from this near
const BARE = { w: 0.45, ratio: 1.4, rot: 0 }, BARE_REACH = 2.4;
const geo = new THREE.PlaneGeometry(1, 1);
const UP = new THREE.Vector3(0, 1, 0), basis = new THREE.Matrix4(), spin = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
const newId = () => 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export class Posters {
  constructor(world) {
    this.world = world;
    this.group = new THREE.Group(); this.group.name = 'posters';
    this.list = []; this.meshes = new Map(); this.walls = new Map();
    this.carry = null;                    // { poster, rec, isNew, ok }
    this.gone = new Set();                // pictures that are no longer in the store
    this.onChange = null;                 // (list) → the settings remember it (main.js)
    this.onCarry = null;                  // (carry | null) → the bar at the bottom (ui/poster-bar.js)
  }
  /** After the walls are known (once: they never move). */
  build(specs) {
    if (this.walls.size) return;
    for (const s of specs || []) {
      const along = s.axis === 'x' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
      const right = along.clone().multiplyScalar(s.flip ? -1 : 1), normal = s.axis === 'x' ? new THREE.Vector3(0, 0, s.dir) : new THREE.Vector3(s.dir, 0, 0);
      const from = s.flip ? s.a1 : s.a0;
      const origin = s.axis === 'x' ? new THREE.Vector3(from, 0, s.at) : new THREE.Vector3(s.at, 0, from);
      this.walls.set(s.id, { spec: s, right, normal, origin, quat: new THREE.Quaternion().setFromRotationMatrix(basis.makeBasis(right, UP, normal)), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin) });
    }
    this.world.scene.add(this.group);
  }

  // ------------------------------------------------------------- on the walls ----
  apply(raw) {
    if (!this.walls.size) return;
    const list = cleanPosters(raw).filter((p) => this.walls.has(p.wall));
    this.list = list;
    const layers = layersOf(list), keep = new Set();
    let changed = false;
    for (const p of list) {
      keep.add(p.id);
      const layer = layers.get(p.id), key = [p.wall, p.u, p.y, p.w, p.ratio, p.rot, layer].join('|');
      let m = this.meshes.get(p.id);
      if (!m) { m = this.#mesh(); m.userData.posterId = p.id; this.meshes.set(p.id, m); this.group.add(m); changed = true; }
      if (m.userData.key !== key) { m.userData.key = key; this.#put(m, p, layer); changed = true; }
      m.visible = this.carry?.poster.id !== p.id && !!m.material.map;
      this.#paint(m, p);
    }
    for (const [id, m] of this.meshes) if (!keep.has(id)) { this.meshes.delete(id); this.#drop(m); changed = true; }
    if (changed) this.world.mobileTier?.refreshShelves();   // (their bounds for the view through the doors)
    this.world.noteInput?.();
  }
  #mesh() {
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0, alphaTest: 0.5, polygonOffset: true, polygonOffsetFactor: -1 });
    mat.name = 'poster';
    const m = new THREE.Mesh(geo, mat);
    m.receiveShadow = true; m.matrixAutoUpdate = false; m.visible = false;
    return m;
  }
  #put(m, p, layer) {
    const w = this.walls.get(p.wall), off = OFF + Math.min(layer, 30) * SHEET;
    m.position.copy(w.origin).addScaledVector(w.right, p.u).addScaledVector(w.normal, off); m.position.y = p.y;
    m.quaternion.copy(w.quat).multiply(spin.setFromAxisAngle(Z, p.rot * Math.PI / 180));
    m.scale.set(p.w, p.w * p.ratio, 1);
    m.material.polygonOffsetUnits = -2 * (layer + 1);
    m.updateMatrix(); m.updateMatrixWorld(true);
  }
  /** The picture on the sheet, as fine as its size on the wall asks for (again only when it grew by half or shrank to a third). */
  async #paint(m, p, rec) {
    const k = this.world.mobile ? PHONE : 1, px = Math.min(PX_MAX * k, Math.max(PX_MIN, p.w * PX_PER_M * k)), want = p.img + '|' + (p.edge || '');
    if (m.userData.want === want && px < m.userData.px * 1.5 && px > m.userData.px / 3) return;
    m.userData.want = want; m.userData.px = px;
    const job = m.userData.job = {};
    try {
      const r = rec || await picture(p.img);
      if (!r) {
        // (from another device: the list can be here before the picture is)
        this.gone.add(p.img); m.userData.want = null;
        if ((m.userData.tries = (m.userData.tries || 0) + 1) < 6) setTimeout(() => { if (!m.userData.dropped && !m.userData.want) this.#paint(m, p); }, 10000 * m.userData.tries);
        return;
      }
      this.gone.delete(p.img);
      const c = await drawPicture(r, px, p.edge);
      if (m.userData.job !== job || m.userData.dropped) return;
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      const first = !m.material.map;
      m.material.map?.dispose(); m.material.map = t;
      if (first) m.material.needsUpdate = true;
      if (m === this.ghost || this.carry?.poster.id !== m.userData.posterId) m.visible = true;
      this.world.noteInput?.();
    } catch (e) { m.userData.want = null; console.warn('[posters] picture', e?.message || e); }
  }
  #drop(m) { m.userData.dropped = true; m.removeFromParent(); m.material.map?.dispose(); m.material.dispose(); }

  get(id) { return this.list.find((p) => p.id === id) || null; }
  /** Every change goes through here: on the walls at once, then into the settings. */
  commit(list) { this.apply(list); this.onChange?.(this.list); }
  update(id, patch) {
    this.commit(this.list.map((p) => { if (p.id !== id) return p; const q = { ...p, ...patch }; return this.settle(q); }));
  }
  /** The same picture from another file (a sharper copy): on every sheet that shows it, and on the one in the hand. */
  swap(img, rec) {
    const ratio = rec.h / rec.w, c = this.carry;
    if (c?.poster.img === img) { Object.assign(c.poster, { img: rec.id, ratio }); this.#paint(this.ghost, c.poster, rec); }
    if (this.list.some((p) => p.img === img)) this.commit(this.list.map((p) => (p.img === img ? this.settle({ ...p, img: rec.id, ratio }) : p)));
  }
  /** A poster made larger or turned stays on its wall. */
  settle(p) { const w = this.walls.get(p.wall); return w ? fitTo(p, w.spec) : p; }
  remove(id) { this.commit(this.list.filter((p) => p.id !== id)); }

  // ------------------------------------------------------------- the look ray ----
  /** Where a ray meets a wall face from its room: { wall, u, y, distance }, the nearest one. */
  #meet(ray, far) {
    let best = null;
    for (const w of this.walls.values()) {
      if (w.normal.dot(ray.direction) >= -1e-3) continue;
      const d = ray.distanceToPlane(w.plane);
      if (d == null || d > far || (best && d >= best.distance)) continue;
      const q = ray.at(d, this._q ||= new THREE.Vector3()), u = q.clone().sub(w.origin).dot(w.right);
      if (u < 0 || u > w.spec.len || q.y < 0 || q.y > w.spec.y1 + 0.2) continue;
      best = { wall: w, u, y: q.y, distance: d };
    }
    return best;
  }
  /** The poster under the crosshair, nearer than `far` (the first wall or shelf on the ray). */
  pick(ray, far) {
    if (!this.list.length || this.carry) return null;
    const hit = this.#meet(ray, Math.min(REACH, far + 0.03));
    if (!hit) return null;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      if (p.wall === hit.wall.spec.id && covers(p, hit.u, hit.y) && this.meshes.get(p.id)?.material.map) return { poster: p, distance: hit.distance - 0.01 };
    }
    return null;
  }
  /** Is there a bare piece of wall under the crosshair, close in front and nearer than `far`? `taken`: boxes of what else
   *  hangs there (signs, pictures, lamps). */
  bareSpot(ray, far, taken) {
    if (this.carry || this.list.length >= MAX_POSTERS) return null;
    const hit = this.#meet(ray, Math.min(BARE_REACH, far + 0.03));
    if (!hit) return null;
    const w = hit.wall, p = fitTo({ ...BARE, wall: w.spec.id, u: hit.u, y: hit.y }, w.spec);
    // (the crosshair must lie on the sheet itself: not on the panelling below or the cornice above)
    if (!covers(p, hit.u, hit.y) || !bare(p, w.spec, this.list)) return null;
    const box = (this._box ||= new THREE.Box3()).makeEmpty(), q = this._q;
    for (const s of [-1, 1]) for (const d of [0, 0.3]) { q.copy(w.origin).addScaledVector(w.right, p.u + s * p.w / 2).addScaledVector(w.normal, d); q.y = p.y + s * p.w * p.ratio / 2; box.expandByPoint(q); }
    return taken.some((b) => b && b.intersectsBox(box)) ? null : { wall: w.spec.id, u: p.u, y: p.y, distance: hit.distance };
  }

  // ------------------------------------------------------------- in the hand ----
  /** A picture of the store into the hand; it hangs with place(). */
  take(rec, { w } = {}) {
    if (this.list.length >= MAX_POSTERS) return false;
    const ratio = rec.h / rec.w;
    this.#hold({ id: newId(), img: rec.id, wall: '', u: 0, y: 1.8, w: w || Math.min(1.1, 0.85 / Math.max(0.6, ratio)), ratio, rot: 0, title: rec.title || '', ...(rec.bookId ? { bookId: rec.bookId } : {}) }, rec, true);
    return true;
  }
  /** A hung one back into the hand. */
  lift(id) { const p = this.get(id); if (!p) return false; this.#hold({ ...p }, null, false); return true; }
  #hold(poster, rec, isNew) {
    this.cancel();
    this.carry = { poster, isNew, ok: false };
    const m = this.ghost = this.#mesh();
    m.material.emissive.set(0x000000); m.renderOrder = 2;
    this.group.add(m);
    this.#paint(m, poster, rec);
    const own = this.meshes.get(poster.id); if (own) own.visible = false;
    this.onCarry?.(this.carry);
  }
  scale(steps) { const c = this.carry; if (!c) return; c.poster.w = Math.round(resize(c.poster.w, steps) * 1000) / 1000; this.#paint(this.ghost, c.poster); this.onCarry?.(c); }
  rotate(deg) { const c = this.carry; if (!c) return; c.poster.rot = turn(c.poster.rot + deg); this.onCarry?.(c); }
  /** The next eighth of a turn: 45°, 90° … */
  eighth(dir = 1) { const c = this.carry; if (!c) return; c.poster.rot = nextEighth(c.poster.rot, dir); this.onCarry?.(c); }
  /** Hangs it where the preview is; false when it cannot hang there. */
  place() {
    const c = this.carry;
    if (!c?.ok) return false;
    const p = { ...c.poster, u: Math.round(c.poster.u * 1000) / 1000, y: Math.round(c.poster.y * 1000) / 1000 };
    // a moved one keeps its place in the pile, a new one lies on top
    const list = c.isNew ? [...this.list, p] : this.list.map((q) => (q.id === p.id ? p : q));
    const ghost = this.ghost; this.ghost = null; this.carry = null;
    // the sheet from the hand becomes the one on the wall (its picture is there already)
    const old = this.meshes.get(p.id); if (old) this.#drop(old);
    ghost.renderOrder = 0; ghost.material.color.set(0xffffff); ghost.userData.posterId = p.id; ghost.userData.key = null;
    this.meshes.set(p.id, ghost);
    this.commit(list);
    this.onCarry?.(null);
    return true;
  }
  cancel() {
    const c = this.carry; if (!c) return false;
    this.carry = null; if (this.ghost) this.#drop(this.ghost); this.ghost = null;
    const own = this.meshes.get(c.poster.id); if (own) own.visible = true;
    this.onCarry?.(null);
    return true;
  }
  /** Every frame with one in the hand: it follows the crosshair. `blocked(ray, d)`: something stands in front. */
  frame(ray, blocked) {
    const c = this.carry, m = this.ghost;
    if (!c || !m) return;
    const hit = this.#meet(ray, CARRY);
    if (!hit) { c.ok = false; m.visible = !!c.poster.wall && !!m.material.map; m.material.color.set(0xff6a55); return; }
    const w = hit.wall;
    c.poster = fitTo({ ...c.poster, wall: w.spec.id, u: hit.u, y: hit.y }, w.spec);
    const ok = hangs(c.poster, w.spec) && !blocked(ray, hit.distance);
    // over everything that hangs there, unless it goes back to its place in a pile
    this.#put(m, c.poster, 32);
    m.visible = !!m.material.map;
    if (ok !== c.shown) { c.shown = ok; m.material.color.set(ok ? 0xffffff : 0xff6a55); }
    c.ok = ok;
  }
  dispose() { for (const m of this.meshes.values()) this.#drop(m); if (this.ghost) this.#drop(this.ghost); this.meshes.clear(); this.group.removeFromParent(); }
}
