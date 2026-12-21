// Staunton chess pieces for the 3D board, modelled in code: turned bodies (lathe profiles with crisp rings and collars),
// the knight's head as a body swept along its neck and its muzzle, with ears, mane, eyes and nostrils.
// All geometries are in "square units": one square = 1, the king is about 1.5 high (as in a tournament set, where the
// king is a little higher than one and a half squares). The knight looks towards -z.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** One kind of attributes, so that every part can be merged. */
const plain = (g) => { const n = g.index ? g.toNonIndexed() : g; for (const a of Object.keys(n.attributes)) if (a !== 'position' && a !== 'normal') n.deleteAttribute(a); return n; };
const merge = (parts) => mergeGeometries(parts.map(plain), false);

/** A turned body from a THREE.Path [radius, height]. Corners stay crisp: a lathe smooths the normals over neighbouring
 *  points, so a corner gets two points of its own close beside it. */
function turned(path, q, warp = null) {
  const raw = path.getPoints(q.curve).filter((p, i, a) => !i || p.distanceTo(a[i - 1]) > 1e-4), pts = [];
  raw.forEach((p, i) => {
    const a = raw[i - 1], b = raw[i + 1];
    if (a && b && q.curve > 1) {
      const u = p.clone().sub(a), v = b.clone().sub(p), lu = u.length(), lv = v.length();
      if (Math.abs(u.angleTo(v)) > 0.42) { pts.push(p.clone().addScaledVector(u, -Math.min(0.006, lu * 0.4) / lu), p.clone(), p.clone().addScaledVector(v, Math.min(0.006, lv * 0.4) / lv)); return; }
    }
    pts.push(p.clone());
  });
  for (const p of pts) p.x = Math.max(0, p.x);
  const g = new THREE.LatheGeometry(pts, q.round);
  if (warp) {
    const pos = g.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) { warp(v.fromBufferAttribute(pos, i)); pos.setXYZ(i, v.x, v.y, v.z); }
    g.computeVertexNormals();
    // the seam: its two rows of points share their normals
    const n = g.attributes.normal, m = pts.length, last = q.round * m, w = new THREE.Vector3();
    for (let i = 0; i < m; i++) { v.fromBufferAttribute(n, i).add(w.fromBufferAttribute(n, last + i)).normalize(); n.setXYZ(i, v.x, v.y, v.z); n.setXYZ(last + i, v.x, v.y, v.z); }
  }
  return g;
}

/** The foot all pieces share: a plinth, a round moulding, a step, then the curve up into the stem (radius s at height h). */
function foot(R, s, h) {
  const p = new THREE.Path();
  p.moveTo(0, 0); p.lineTo(R - 0.014, 0); p.quadraticCurveTo(R, 0, R, 0.014); p.lineTo(R, 0.052);
  p.quadraticCurveTo(R, 0.064, R - 0.016, 0.066); p.lineTo(R - 0.03, 0.07);
  p.quadraticCurveTo(R + 0.004, 0.098, R - 0.04, 0.138); p.lineTo(R - 0.062, 0.144);
  p.bezierCurveTo(R - 0.075, 0.215, s + 0.055, 0.2, s + 0.026, 0.3);
  p.bezierCurveTo(s + 0.008, 0.36, s, h - 0.12, s, h);
  return p;
}
/** A collar: a flat ring with a round edge. */
function ring(p, r, y, t) { p.lineTo(r - t / 2, y); p.quadraticCurveTo(r, y, r, y + t / 2); p.quadraticCurveTo(r, y + t, r - t / 2, y + t); }
/** A ball of radius r around height cy, coming from a neck of radius n. */
const ball = (p, r, cy, n) => { const a = Math.acos(Math.min(1, n / r)); p.lineTo(n, cy - Math.sin(a) * r); p.absarc(0, cy, r, -a, Math.PI / 2, false); };

function pawn(q) {
  const p = foot(0.275, 0.088, 0.47);
  ring(p, 0.165, 0.47, 0.036); ring(p, 0.122, 0.512, 0.022);
  ball(p, 0.137, 0.655, 0.082);
  return turned(p, q);
}

function rook(q) {
  const p = foot(0.325, 0.152, 0.55);
  ring(p, 0.225, 0.55, 0.036); p.lineTo(0.165, 0.592);
  p.quadraticCurveTo(0.172, 0.66, 0.226, 0.68); p.lineTo(0.238, 0.69); p.lineTo(0.238, 0.8); p.lineTo(0.166, 0.8); p.lineTo(0.16, 0.735); p.lineTo(0, 0.725);
  const parts = [turned(p, q)], n = 6, open = 0.36;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + open / 2, b = ((i + 1) / n) * Math.PI * 2 - open / 2, s = new THREE.Shape();
    s.absarc(0, 0, 0.232, a, b, false); s.absarc(0, 0, 0.172, b, a, true); s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.09, curveSegments: q.curve > 1 ? 6 : 1, bevelEnabled: q.curve > 1, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 2 });
    g.rotateX(-Math.PI / 2); g.translate(0, 0.795, 0); parts.push(g);
  }
  return merge(parts);
}

function bishop(q) {
  const p = foot(0.305, 0.098, 0.62);
  ring(p, 0.186, 0.62, 0.04); ring(p, 0.142, 0.666, 0.026); ring(p, 0.112, 0.697, 0.018);
  p.lineTo(0.082, 0.72);
  // the mitre in short steps, fine enough for its cut
  p.bezierCurveTo(0.2, 0.765, 0.19, 0.9, 0.105, 0.985); p.bezierCurveTo(0.075, 1.015, 0.05, 1.03, 0.034, 1.045);
  ball(p, 0.046, 1.082, 0.03);
  return turned(p, q.curve > 1 ? { round: q.round * 1.5, curve: q.curve * 3 } : q, (v) => {
    // the cut runs obliquely from the side towards the middle
    if (v.x < 0.02 || v.y < 0.78 || v.y > 1.03) return;
    const d = Math.abs((v.x - 0.1) * 0.62 - (v.y - 0.905) * 0.785), k = Math.max(0, 1 - d / 0.02);
    if (k > 0) { const s = 1 - 0.42 * Math.min(1, k * 2.2); v.x = 0.02 + (v.x - 0.02) * s; }
  });
}

function queen(q) {
  const p = foot(0.35, 0.112, 0.8);
  ring(p, 0.214, 0.8, 0.044); ring(p, 0.166, 0.85, 0.03); ring(p, 0.13, 0.886, 0.02);
  p.lineTo(0.1, 0.91); p.bezierCurveTo(0.112, 1.03, 0.15, 1.1, 0.226, 1.17); p.quadraticCurveTo(0.236, 1.182, 0.222, 1.19);
  p.lineTo(0.196, 1.184); p.quadraticCurveTo(0.17, 1.15, 0.13, 1.168); p.bezierCurveTo(0.09, 1.2, 0.05, 1.215, 0.034, 1.225);
  ball(p, 0.05, 1.266, 0.032);
  // the coronet: nine points round the rim
  return turned(p, q, (v) => { const r = Math.hypot(v.x, v.z); if (r > 0.16 && v.y > 1.05) v.y += 0.024 * Math.cos(9 * Math.atan2(v.z, v.x)) * Math.min(1, (r - 0.16) / 0.05); });
}

function king(q) {
  const p = foot(0.365, 0.122, 0.88);
  ring(p, 0.226, 0.88, 0.046); ring(p, 0.178, 0.932, 0.032); ring(p, 0.14, 0.97, 0.022);
  p.lineTo(0.11, 0.996); p.bezierCurveTo(0.122, 1.1, 0.15, 1.17, 0.206, 1.232); p.quadraticCurveTo(0.222, 1.25, 0.2, 1.262);
  p.bezierCurveTo(0.15, 1.3, 0.085, 1.31, 0.05, 1.322); p.lineTo(0.05, 1.336); p.lineTo(0, 1.342);
  if (q.curve === 1) { const up = new THREE.BoxGeometry(0.05, 0.16, 0.05), arm = new THREE.BoxGeometry(0.13, 0.05, 0.05); up.translate(0, 1.4, 0); arm.translate(0, 1.415, 0); return merge([turned(p, q), up, arm]); }
  // the cross, its arms wider at their ends
  const s = new THREE.Shape(), a = 0.018, b = 0.034, l = 0.066;
  s.moveTo(-b, -0.075); s.lineTo(b, -0.075); s.lineTo(a, -a); s.lineTo(l, -b); s.lineTo(l, b); s.lineTo(a, a); s.lineTo(b, l); s.lineTo(-b, l); s.lineTo(-a, a); s.lineTo(-l, b); s.lineTo(-l, -b); s.lineTo(-a, -a); s.closePath();
  const cross = new THREE.ExtrudeGeometry(s, { depth: 0.034, bevelEnabled: true, bevelThickness: 0.009, bevelSize: 0.008, bevelSegments: 3 });
  cross.translate(0, 1.41, -0.017);
  return merge([turned(p, q), cross]);
}

/** A body through oval sections: [x, y, height, width, turn] with the section standing across the way from one to the
 *  next in the x-y plane; the way is a smooth curve through all of them. */
function swept(sections, { along = 28, round = 24, squareness = 2.3, shape = null } = {}) {
  const at = (k, t) => { const n = sections.length - 1, i = Math.min(n - 1, Math.floor(t * n)), f = t * n - i; const g = (j) => sections[Math.max(0, Math.min(n, j))][k];
    const [a, b, c, d] = [g(i - 1), g(i), g(i + 1), g(i + 2)]; return 0.5 * (2 * b + (c - a) * f + (2 * a - 5 * b + 4 * c - d) * f * f + (3 * b - a - 3 * c + d) * f * f * f); };
  const pos = [], idx = [], v = new THREE.Vector3();
  for (let i = 0; i <= along; i++) {
    const t = i / along, e = 1e-3, x = at(0, t), y = at(1, t);
    let tx = at(0, Math.min(1, t + e)) - at(0, Math.max(0, t - e)), ty = at(1, Math.min(1, t + e)) - at(1, Math.max(0, t - e)); const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
    const hh = Math.max(0.002, at(2, t)), ww = Math.max(0.002, at(3, t));
    for (let j = 0; j < round; j++) {
      const a = (j / round) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), k = (n) => Math.sign(n) * Math.abs(n) ** (2 / squareness);
      const h = k(c) * hh, w = k(s) * ww;
      v.set(x - ty * h, y + tx * h, w); shape?.(v, t, c, s); pos.push(v.x, v.y, v.z);
      if (i < along) { const p = i * round + j, q = i * round + (j + 1) % round; idx.push(p, q, p + round, q, q + round, p + round); }
    }
  }
  const cap = (row, x, y, flip) => { const c = pos.length / 3; pos.push(x, y, 0); for (let j = 0; j < round; j++) { const a = row * round + j, b = row * round + (j + 1) % round; idx.push(...(flip ? [c, a, b] : [c, b, a])); } };
  cap(0, at(0, 0), at(1, 0), false); cap(along, at(0, 1), at(1, 1), true);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function knight(q) {
  const p = new THREE.Path(), R = 0.32;
  p.moveTo(0, 0); p.lineTo(R - 0.014, 0); p.quadraticCurveTo(R, 0, R, 0.014); p.lineTo(R, 0.052); p.quadraticCurveTo(R, 0.064, R - 0.016, 0.066); p.lineTo(R - 0.03, 0.07);
  p.quadraticCurveTo(R + 0.004, 0.098, R - 0.04, 0.138); p.lineTo(R - 0.062, 0.144); p.bezierCurveTo(R - 0.07, 0.19, 0.215, 0.195, 0.212, 0.23);
  p.quadraticCurveTo(0.226, 0.244, 0.206, 0.262); p.lineTo(0, 0.268);
  const fine = q.round > 40, o = { along: fine ? 36 : 6, round: fine ? 32 : 8 };
  // x: forward. The neck, broad at the foot, bends back and comes forward again under the ears
  const neck = swept([[0.0, 0.23, 0.2, 0.165], [-0.012, 0.33, 0.198, 0.15], [-0.04, 0.45, 0.188, 0.128], [-0.052, 0.57, 0.17, 0.112], [-0.04, 0.68, 0.148, 0.1], [-0.008, 0.775, 0.12, 0.088], [0.028, 0.84, 0.072, 0.06], [0.04, 0.862, 0.01, 0.01]], o);
  // the head, from the poll down to the muzzle, with the cheek, the hollow before it and the nostrils
  const head = swept([[-0.02, 0.83, 0.02, 0.02], [0.02, 0.808, 0.085, 0.078], [0.085, 0.765, 0.124, 0.1], [0.145, 0.715, 0.118, 0.092], [0.205, 0.662, 0.09, 0.07], [0.262, 0.612, 0.073, 0.06], [0.308, 0.572, 0.071, 0.064], [0.338, 0.546, 0.052, 0.05], [0.35, 0.536, 0.01, 0.012]], { ...o, along: o.along + (fine ? 10 : 0),
    shape: (v, t, c, s) => {
      // the mouth: a groove along the lower half of the muzzle; the line of the cheek
      if (t > 0.66 && t < 0.97) { const m = Math.max(0, 1 - Math.abs(c + 0.42) / 0.16); v.z *= 1 - 0.2 * m; }
      if (t > 0.42 && t < 0.56) { const m = Math.max(0, 1 - Math.abs(t - 0.49) / 0.05) * Math.max(0, -c + 0.35); v.z *= 1 - 0.13 * m; }
    } });
  const parts = [turned(p, q), neck, head];
  const small = fine ? 14 : 3;
  for (const side of [1, -1]) {
    const ear = new THREE.ConeGeometry(0.034, 0.125, small, 3); ear.scale(1, 1, 0.62);
    { const a = ear.attributes.position; for (let i = 0; i < a.count; i++) { const y = a.getY(i) / 0.125 + 0.5; a.setX(i, a.getX(i) * (1 + 0.5 * Math.sin(y * Math.PI)) + 0.03 * y * y); } ear.computeVertexNormals(); }
    ear.rotateX(side * 0.2); ear.rotateZ(0.12); ear.translate(0.012, 0.905, side * 0.046); parts.push(ear);
    if (!fine) continue;
    const lid = new THREE.SphereGeometry(0.03, small, small); lid.scale(1.25, 0.8, 0.5); lid.rotateZ(-0.6); lid.translate(0.12, 0.776, side * 0.09); parts.push(lid);
    const eye = new THREE.SphereGeometry(0.0165, small, small); eye.translate(0.123, 0.773, side * 0.0985); parts.push(eye);
    const nose = new THREE.TorusGeometry(0.014, 0.0065, small / 2, small); nose.scale(1.25, 0.85, 1); nose.rotateZ(-0.7); nose.translate(0.318, 0.578, side * 0.0605); parts.push(nose);
  }
  // the mane: locks down the back of the neck
  const back = new THREE.CatmullRomCurve3([[0.085, 0.862], [0.045, 0.895], [0.0, 0.905], [-0.085, 0.84], [-0.165, 0.72], [-0.208, 0.58], [-0.218, 0.45], [-0.205, 0.34], [-0.195, 0.27]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
  const locks = 9, out = [], inn = [], steps = fine ? locks * 5 : 5;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, c = back.getPointAt(t), d = back.getTangentAt(t), f = (t * locks) % 1, depth = Math.sin(Math.PI * Math.min(1, t * 1.02 + 0.04)) ** 0.5;
    out.push(new THREE.Vector2(c.x + d.y * 0.034 * depth * (0.25 + 0.75 * Math.sin(Math.PI * Math.min(1, f + 0.12)) ** 0.7), c.y - d.x * 0.034 * depth * (0.25 + 0.75 * Math.sin(Math.PI * Math.min(1, f + 0.12)) ** 0.7)));
    inn.push(new THREE.Vector2(c.x - d.y * 0.07, c.y + d.x * 0.07));
  }
  const mane = new THREE.ExtrudeGeometry(new THREE.Shape([...out, ...inn.reverse()]), { depth: 0.03, bevelEnabled: fine, bevelThickness: 0.018, bevelSize: 0.012, bevelSegments: fine ? 4 : 1 });
  mane.translate(0, 0, -0.015); parts.push(mane);
  const g = merge(parts); g.rotateY(Math.PI / 2);
  return g;
}

const cache = new Map();
/** { pawn, knight, bishop, rook, queen, king } BufferGeometries (shared). `coarse`: for the small set on the chess table. */
export function pieceGeometries({ coarse = false } = {}) {
  if (cache.has(coarse)) return cache.get(coarse);
  const q = coarse ? { round: 8, curve: 1 } : { round: 48, curve: 6 };
  const set = Object.fromEntries(Object.entries({ pawn, rook, knight, bishop, queen, king }).map(([k, make]) => { const g = plain(make(q)); g.computeBoundingBox(); return [k, g]; }));
  cache.set(coarse, set);
  return set;
}
