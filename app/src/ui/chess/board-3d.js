// 3D renderer: a wooden board on a table in a lamplit room, Staunton pieces, orbit camera and drag & drop. Everything is
// modelled and shaded in code (pieces-3d.js, wood-3d.js). A frame is drawn only when something has changed.
// Same renderer contract as board-2d.js: setPosition / setOrientation / setFree / dragSpare / show / resize / destroy.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { h } from '../../core/dom.js';
import { pieceGeometries } from './pieces-3d.js';
import { woodMaterial, coordsTexture, roomEnvironment, spotTexture } from './wood-3d.js';
import { key2pos, pos2key } from './position.js';

const FIELD = 4;             // half the playing field: 8 squares
const HALF = 4.62;           // half the outer size incl. frame
const THICK = 0.4;
const LIFT = 0.6;            // height of a dragged piece (it floats over the square under the pointer)
const CAM_R = 15.4, CAM_PHI = 0.72;
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const sqCenter = (key) => { const [f, r] = key2pos(key); return new THREE.Vector3(f - 3.5, 0, 3.5 - r); };
const keyAt = (x, z) => { const f = Math.floor(x + 4), r = Math.floor(4 - z); return f >= 0 && f < 8 && r >= 0 && r < 8 ? pos2key(f, r) : null; };

export function create3dBoard(host, handlers, opts = {}) {
  const el = h('div.chess-board-3d');
  host.appendChild(el);
  let free = !!opts.free;
  let orientation = opts.orientation || 'white';
  let visible = true, destroyed = false, dirty = true;

  // ---- renderer / scene / camera ----
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
  const spherical = new THREE.Spherical(CAM_R, CAM_PHI, orientation === 'white' ? 0 : Math.PI);
  camera.position.setFromSpherical(spherical);
  camera.lookAt(0, 0, 0);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.enableDamping = true; controls.dampingFactor = 0.09;
  controls.rotateSpeed = 0.55; controls.zoomSpeed = 0.7;
  controls.minDistance = 8; controls.maxDistance = 20;
  controls.minPolarAngle = 0.18; controls.maxPolarAngle = 1.28;
  controls.target.set(0, -0.35, 0);
  controls.addEventListener('change', () => { dirty = true; });
  controls.update();

  // the room: reflections, and blurred behind the table
  const room = roomEnvironment(renderer);
  scene.environment = room.texture; scene.environmentIntensity = 0.48;
  scene.background = room.texture; scene.backgroundBlurriness = 0.42; scene.backgroundIntensity = 0.8;

  // the lamp over the table throws the shadows, the window lights the other side
  const key = new THREE.DirectionalLight(0xffdfb4, 3.3);
  key.position.set(7, 9, 3);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -7; key.shadow.camera.right = 7; key.shadow.camera.top = 7; key.shadow.camera.bottom = -7;
  key.shadow.camera.near = 2; key.shadow.camera.far = 24;
  key.shadow.bias = -0.0008; key.shadow.normalBias = 0.05; key.shadow.radius = 5;
  scene.add(key);
  const windowLight = new THREE.DirectionalLight(0xcfe0ff, 0.8);
  windowLight.position.set(-9, 5, -2);
  scene.add(windowLight);

  // ---- board: 64 inlaid squares and a moulded frame of darker wood, mitred at its corners ----
  const coords = coordsTexture(HALF);
  // every square is a piece of its own: another part of the trunk, every second one turned by a quarter
  const topMat = woodMaterial({ key: 'top', light: '#efd9ae', dark: '#c79a5c', roughness: 0.4, clearcoat: 0.5, clearcoatRoughness: 0.24, uniforms: { wLight2: { value: new THREE.Color('#8a4f28') }, wDark2: { value: new THREE.Color('#3f1d0c') } }, code: `
    vec2 b = vWood.xz + 4.0, id = floor(b), f = fract(b);
    float dark = mod(id.x + id.y, 2.0);
    float h = wHash(vec3(id, 3.0)), h2 = wHash(vec3(id.yx, 7.0));
    vec2 q = (h > 0.5 ? f : f.yx) - 0.5;
    float g = wGrain(vec3(q.x + 1.2 + h * 5.0, q.y + h2 * 40.0, 0.7 + h2 * 2.0), 6.0);
    wood = dark < 0.5 ? mix(wLight, wDark, g) : mix(wLight2, wDark2, g);
    wood *= 0.88 + 0.24 * h2;
    vec2 e = min(f, 1.0 - f); float w = fwidth(b.x) + fwidth(b.y);
    wood *= mix(0.45, 1.0, smoothstep(0.004, 0.012 + w * 0.5, min(e.x, e.y)));
    woodRough = 0.12 * g;` });
  const frameMat = woodMaterial({ key: 'frame', light: '#6d3518', dark: '#230d05', roughness: 0.36, clearcoat: 0.7, clearcoatRoughness: 0.18, uniforms: { wCoords: { value: coords } }, code: `
    vec2 a = abs(vWood.xz); bool alongX = a.y > a.x;
    float across = alongX ? vWood.z : vWood.x, along = alongX ? vWood.x : vWood.z, d = max(a.x, a.y);
    float g = wGrain(vec3(across * 0.8 + sign(across) * 2.0, along * 0.7 + (alongX ? 0.0 : 50.0), vWood.y + 0.5), 5.0);
    wood = mix(wLight, wDark, g);
    float w = fwidth(d) + 0.002;
    wood = mix(wood, vec3(0.012, 0.004, 0.002), 1.0 - smoothstep(0.0, w, abs(d - ${(FIELD + 0.012).toFixed(3)}) - 0.014));
    wood = mix(wood, vec3(0.70, 0.47, 0.20), (1.0 - smoothstep(0.0, w, abs(d - ${(FIELD + 0.066).toFixed(3)}) - 0.013)) * step(-0.02, vWood.y));
    wood *= mix(0.55, 1.0, smoothstep(0.0, fwidth(a.x - a.y) + 0.012, abs(a.x - a.y)));
    float letter = vWood.y > -0.02 && d < ${HALF.toFixed(2)} ? texture2D(wCoords, vec2(vWood.x, -vWood.z) / ${(2 * HALF).toFixed(2)} + 0.5).r : 0.0;
    wood = mix(wood, vec3(0.74, 0.50, 0.22), letter * 0.92);
    woodRough = 0.15 * g + 0.1 * letter;` });
  const boardGroup = new THREE.Group();
  const topPlane = new THREE.Mesh(new THREE.PlaneGeometry(2 * FIELD, 2 * FIELD).rotateX(-Math.PI / 2), topMat);
  topPlane.receiveShadow = true;
  boardGroup.add(topPlane);
  // the frame is turned on a lathe with four sides; its profile runs from the playing field outwards and down
  const prof = new THREE.Path();
  prof.moveTo(FIELD, 0); prof.lineTo(HALF - 0.1, 0); prof.quadraticCurveTo(HALF - 0.055, 0, HALF - 0.05, -0.035); prof.lineTo(HALF - 0.03, -0.04);
  prof.absarc(HALF - 0.05, -0.1, 0.06, 1.2, -1.2, true); prof.lineTo(HALF - 0.05, -0.17); prof.bezierCurveTo(HALF - 0.05, -0.27, HALF + 0.05, -0.24, HALF + 0.07, -0.31); prof.lineTo(HALF + 0.07, -THICK); prof.lineTo(0, -THICK);
  const frameGeo = new THREE.LatheGeometry(prof.getPoints(10).map((p) => new THREE.Vector2(p.x * Math.SQRT2, p.y)).reverse(), 4, Math.PI / 4).toNonIndexed();
  frameGeo.computeVertexNormals();
  const frameMesh = new THREE.Mesh(frameGeo, frameMat);
  frameMesh.castShadow = frameMesh.receiveShadow = true;
  boardGroup.add(frameMesh);
  scene.add(boardGroup);

  // ---- the table: a round top of oak, and the shade of the board on it ----
  const tableMat = woodMaterial({ key: 'table', light: '#7d5532', dark: '#472a16', roughness: 0.55, clearcoat: 0.22, clearcoatRoughness: 0.35, code: `
    float plank = floor(vWood.x / 2.3), pf = abs(fract(vWood.x / 2.3) - 0.5) * 2.3;
    float g = wGrain(vec3(vWood.x + plank * 3.7 + 2.0, vWood.z * 0.5 + plank * 17.0, 0.9), 2.2);
    wood = mix(wLight, wDark, g) * (0.86 + 0.2 * wHash(vec3(plank, 1.0, 2.0)));
    wood *= mix(0.5, 1.0, smoothstep(0.0, 0.012 + fwidth(vWood.x), 1.15 - pf));
    vec2 q = max(abs(vWood.xz) - ${(HALF - 0.1).toFixed(2)}, 0.0); wood *= mix(0.3, 1.0, smoothstep(0.0, 0.9, length(q)));
    woodRough = 0.15 * g;` });
  const edge = new THREE.Path(); edge.moveTo(0, 0); edge.lineTo(15.7, 0); edge.quadraticCurveTo(15.95, 0, 16, -0.2); edge.quadraticCurveTo(16, -0.45, 15.6, -0.5);
  const table = new THREE.Mesh(new THREE.LatheGeometry(edge.getPoints(12).reverse(), 96), tableMat);
  table.position.y = -THICK - 0.002; table.receiveShadow = true;
  scene.add(table);

  // ---- highlight overlays ----
  const overlays = new THREE.Group();
  scene.add(overlays);
  const mkSquare = (color, opacity, tex) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, map: tex || null, depthWrite: false }));
    m.rotation.x = -Math.PI / 2; m.position.y = 0.004; m.visible = false; m.renderOrder = 2;
    overlays.add(m); return m;
  };
  const lastA = mkSquare(0xffb52e, 0.5), lastB = mkSquare(0xffb52e, 0.5);
  const hover = mkSquare(0xfff2c0, 0.30);
  const selected = mkSquare(0x2f7d3a, 0.42);
  const checkTex = spotTexture('255,45,30', [[0, 0.9], [0.45, 0.55], [1, 0]]);
  const checkSq = mkSquare(0xffffff, 0.95, checkTex);
  checkSq.scale.set(1.15, 1.15, 1);
  const dotGeo = new THREE.CircleGeometry(0.16, 24);
  const ringGeo = new THREE.RingGeometry(0.36, 0.46, 32);
  const dotMat = new THREE.MeshBasicMaterial({ color: 0x1f6b2c, transparent: true, opacity: 0.5, depthWrite: false });
  const dots = new THREE.Group(); overlays.add(dots);

  // ---- pieces ----
  const geos = pieceGeometries();
  // boxwood and a dark rosewood; every piece is cut from another place of the trunk
  const WOODS = {
    white: { key: 'piece', light: '#f0d3a0', dark: '#bf8a4a', rings: 7, roughness: 0.34, clearcoat: 0.6, clearcoatRoughness: 0.2 },
    black: { key: 'piece', light: '#4d2413', dark: '#120605', rings: 8, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.16 },
  };
  const mats = new Set();
  let cut = 0;
  const pieceMaterial = (color) => { cut++; const m = woodMaterial({ ...WOODS[color], at: new THREE.Vector3(0.5 + (cut * 0.37) % 1.6, (cut * 3.7) % 50, 0.35 + (cut * 0.61) % 1.1) }); mats.add(m); return m; };
  // the shade a piece throws round its foot, where the shadow map is too coarse
  const shadeTex = spotTexture();
  const shadeMat = new THREE.MeshBasicMaterial({ map: shadeTex, color: 0x000000, transparent: true, opacity: 0.6, depthWrite: false });
  const shadeGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const pieces = new THREE.Group();
  scene.add(pieces);
  const meshes = new Map();      // key → mesh

  function makeMesh(piece) {
    const m = new THREE.Mesh(geos[piece.role], pieceMaterial(piece.color));
    m.castShadow = true; m.receiveShadow = true;
    m.userData.piece = { color: piece.color, role: piece.role };
    // the knights stand a little aslant, so that their heads are seen from the side
    m.rotation.y = (piece.color === 'black' ? Math.PI : 0) + (piece.role === 'knight' ? 0.75 : piece.role === 'bishop' ? -0.6 : 0);
    const shade = new THREE.Mesh(shadeGeo, shadeMat), w = geos[piece.role].boundingBox.max.z * 3.1;
    shade.scale.set(w, 1, w); shade.renderOrder = 1; m.add(shade); m.userData.shade = shade;
    pieces.add(m);
    return m;
  }
  const samePiece = (a, b) => a && b && a.color === b.color && a.role === b.role;

  // ---- tweens ----
  const tweens = new Set();
  function tween(obj, { to, dur = 260, ease = easeOut, arc = 0, scaleTo = null, onDone = null }) {
    for (const t of tweens) if (t.obj === obj) tweens.delete(t);
    const from = obj.position.clone();
    const fromScale = obj.scale.clone();
    const t = { obj, from, to: to.clone(), dur, ease, arc, t0: performance.now(), scaleFrom: fromScale, scaleTo, onDone };
    tweens.add(t); dirty = true;
    return t;
  }
  function stepTweens(now) {
    for (const t of tweens) {
      const k = Math.min(1, (now - t.t0) / t.dur);
      const e = t.ease(k);
      t.obj.position.lerpVectors(t.from, t.to, e);
      if (t.arc) t.obj.position.y += Math.sin(k * Math.PI) * t.arc;
      if (t.scaleTo) t.obj.scale.lerpVectors(t.scaleFrom, t.scaleTo, e);
      if (k >= 1) { tweens.delete(t); t.onDone?.(); }
    }
    if (tweens.size) dirty = true;
  }
  const drop = (m) => { pieces.remove(m); mats.delete(m.material); m.material.dispose(); };
  function removeMesh(m, animate) {
    if (animate) tween(m, { to: m.position.clone().setY(m.position.y + 0.25), dur: 220, scaleTo: new THREE.Vector3(0.001, 0.001, 0.001), onDone: () => drop(m) });
    else drop(m);
  }

  // ---- state ----
  let dests = new Map(), turn = 'white', lastMove = null, checkKey = null;
  let selKey = null;
  let drag = null;          // { mesh, orig, spare, moved, startClient }

  function setPosition(map, o = {}) {
    const animate = o.animate !== false && visible;
    if (drag && !drag.spare) endDrag(null, true);
    dests = o.dests || new Map(); turn = o.turn || 'white'; lastMove = o.lastMove || null; checkKey = o.check || null;
    const remaining = new Map(meshes);
    meshes.clear();
    const todo = [];
    // 1. pieces that stay on their square
    for (const [k, p] of map) {
      const m = remaining.get(k);
      if (m && samePiece(m.userData.piece, p)) { meshes.set(k, m); remaining.delete(k); }
      else todo.push([k, p]);
    }
    // 2. moved pieces: reuse a leftover mesh of the same kind (nearest)
    for (const [k, p] of todo) {
      let best = null, bestD = Infinity;
      const target = sqCenter(k);
      for (const [rk, m] of remaining) {
        if (!samePiece(m.userData.piece, p)) continue;
        const d = m.position.distanceTo(target);
        if (d < bestD) { bestD = d; best = rk; }
      }
      if (best != null) {
        const m = remaining.get(best); remaining.delete(best);
        meshes.set(k, m);
      } else {
        const m = makeMesh(p);
        m.position.copy(target);
        if (animate) { m.scale.setScalar(0.001); m.position.y = 0.3; }
        meshes.set(k, m);
      }
    }
    // 3. leftovers are captured/removed
    for (const [, m] of remaining) removeMesh(m, animate);
    // 4. settle every mesh on its square
    for (const [k, m] of meshes) {
      const target = sqCenter(k);
      const off = m.position.distanceTo(target) > 1e-4 || m.scale.x < 0.999;
      if (!off) continue;
      if (animate) {
        const far = m.position.distanceTo(target) > 1.2;
        tween(m, { to: target, dur: far ? 380 : 260, arc: m.position.y < 0.05 ? (far ? 0.45 : 0.25) : 0, scaleTo: m.scale.x < 0.999 ? new THREE.Vector3(1, 1, 1) : null, ease: far ? easeInOut : easeOut });
      } else { m.position.copy(target); m.scale.setScalar(1); }
    }
    selKey = null;
    updateOverlays();
    dirty = true;
  }

  function updateOverlays() {
    const place = (mesh, k) => { if (k) { mesh.position.copy(sqCenter(k)); mesh.position.y = mesh === checkSq ? 0.006 : 0.004; mesh.visible = true; } else mesh.visible = false; };
    place(lastA, lastMove && lastMove[0]); place(lastB, lastMove && lastMove[1]);
    place(checkSq, checkKey);
    place(selected, selKey);
    dots.clear();
    if (selKey && !free) {
      for (const d of dests.get(selKey) || []) {
        const occupied = meshes.has(d);
        const m = new THREE.Mesh(occupied ? ringGeo : dotGeo, dotMat);
        m.rotation.x = -Math.PI / 2; m.position.copy(sqCenter(d)); m.position.y = 0.006; m.renderOrder = 3;
        dots.add(m);
      }
    }
    dirty = true;
  }

  // ---- picking ----
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const planeGround = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const tmp = new THREE.Vector3();
  function setRay(clientX, clientY) {
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
  }
  function pickPiece(clientX, clientY) {
    setRay(clientX, clientY);
    const hits = raycaster.intersectObjects([...meshes.values()], false);
    if (!hits.length) return null;
    let hit = null;
    for (const [k, m] of meshes) if (m === hits[0].object) hit = { key: k, mesh: m };
    // The high pieces of the first row stand before the pawns' feet: pointing at the square of a pawn means the pawn
    // when the piece in front of it cannot move.
    const under = raycaster.ray.intersectPlane(planeGround, tmp) ? keyAt(tmp.x, tmp.z) : null;
    if (hit && !free && under && under !== hit.key && !dests.get(hit.key)?.length && dests.get(under)?.length && meshes.has(under)) return { key: under, mesh: meshes.get(under) };
    return hit;
  }
  function pickSquare(clientX, clientY, plane = planeGround) {
    setRay(clientX, clientY);
    if (!raycaster.ray.intersectPlane(plane, tmp)) return null;
    return { key: keyAt(tmp.x, tmp.z), point: tmp.clone() };
  }
  const movable = (piece) => free || piece.color === turn;

  function onPointerDown(e) {
    if (e.button !== 0 || drag) return;
    const hit = pickPiece(e.clientX, e.clientY);
    const sq = pickSquare(e.clientX, e.clientY);
    if (selKey && sq && sq.key && sq.key !== selKey && (!hit || (dests.get(selKey) || []).includes(sq.key))) {
      // click-click move
      e.stopImmediatePropagation(); e.preventDefault();
      const from = selKey; selKey = null; updateOverlays();
      handlers.move?.(from, sq.key);
      return;
    }
    if (hit && movable(hit.mesh.userData.piece)) {
      e.stopImmediatePropagation(); e.preventDefault();
      startDrag(hit.mesh, hit.key, e);
      return;
    }
    if (selKey) { selKey = null; updateOverlays(); }
  }
  function startDrag(mesh, orig, e) {
    drag = { mesh, orig, spare: null, moved: false, startX: e.clientX, startY: e.clientY, pointerId: e.pointerId };
    try { renderer.domElement.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    controls.enabled = false;
    el.classList.add('grabbing');
    tween(mesh, { to: mesh.position.clone().setY(LIFT), dur: 140 });
    hover.visible = false;
    dirty = true;
  }
  function onPointerMove(e) {
    if (drag) {
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) drag.moved = true;
      if (drag.moved || drag.spare) {
        const sq = pickSquare(e.clientX, e.clientY);
        if (sq) {
          for (const t of tweens) if (t.obj === drag.mesh) tweens.delete(t);
          drag.mesh.position.set(sq.point.x, LIFT, sq.point.z);
          const k = keyAt(sq.point.x, sq.point.z);
          if (k) { hover.position.copy(sqCenter(k)); hover.position.y = 0.005; hover.visible = true; } else hover.visible = false;
          dirty = true;
        }
      }
      return;
    }
    // hover feedback
    const hit = pickPiece(e.clientX, e.clientY);
    const grab = !!(hit && movable(hit.mesh.userData.piece));
    el.classList.toggle('grab', grab);
    const sq = pickSquare(e.clientX, e.clientY);
    const k = sq && sq.key;
    if (k && (grab || selKey)) { hover.position.copy(sqCenter(k)); hover.position.y = 0.005; hover.visible = true; }
    else hover.visible = false;
    dirty = true;
  }
  function onPointerUp(e) {
    if (!drag) return;
    const d = drag;
    const sq = pickSquare(e.clientX, e.clientY);
    const target = sq ? keyAt(sq.point.x, sq.point.z) : null;
    endDrag(target, false, d);
  }
  function endDrag(target, cancel, d = drag) {
    if (!d) return;
    drag = null;
    controls.enabled = true;
    el.classList.remove('grabbing');
    hover.visible = false;
    try { renderer.domElement.releasePointerCapture(d.pointerId); } catch (err) { /* ignore */ }
    const mesh = d.mesh;
    if (d.spare) {
      if (cancel || !target) { removeMesh(mesh, true); dirty = true; return; }
      const old = meshes.get(target);
      if (old) { removeMesh(old, true); meshes.delete(target); }
      meshes.set(target, mesh);
      const ok = handlers.drop?.(d.spare, target);
      if (!ok) { /* facade re-synced; mesh removed if not accepted */ }
      return;
    }
    if (cancel) { tween(mesh, { to: sqCenter(d.orig), dur: 160 }); return; }
    if (!d.moved || target === d.orig) {
      // click: toggle selection
      tween(mesh, { to: sqCenter(d.orig), dur: 160 });
      selKey = selKey === d.orig ? null : d.orig;
      updateOverlays();
      handlers.select?.(selKey);
      return;
    }
    if (!target) {
      if (free) { handlers.remove?.(d.orig); }
      else tween(mesh, { to: sqCenter(d.orig), dur: 220, ease: easeInOut });
      return;
    }
    const res = handlers.move?.(d.orig, target);
    if (!res) tween(mesh, { to: sqCenter(d.orig), dur: 220, ease: easeInOut });
    else if (res === 'promotion') { mesh.position.copy(sqCenter(target)); dirty = true; }
  }
  function dragSpare(piece, event) {
    if (drag) endDrag(null, true);
    const mesh = makeMesh(piece);
    const cx = event.clientX ?? event.touches?.[0]?.clientX ?? 0, cy = event.clientY ?? event.touches?.[0]?.clientY ?? 0;
    const sq = pickSquare(cx, cy);
    mesh.position.set(sq ? sq.point.x : 0, LIFT, sq ? sq.point.z : 6);
    drag = { mesh, orig: null, spare: { color: piece.color, role: piece.role }, moved: true, startX: cx, startY: cy, pointerId: event.pointerId };
    controls.enabled = false;
    el.classList.add('grabbing');
    const move = (e) => onPointerMove(e.touches ? e.touches[0] : e);
    const up = (e) => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.removeEventListener('touchmove', move); document.removeEventListener('touchend', up); const t = e.changedTouches ? e.changedTouches[0] : e; onPointerUp(t); };
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
    document.addEventListener('touchmove', move, { passive: false }); document.addEventListener('touchend', up);
    dirty = true;
  }
  const canvas = renderer.domElement;
  canvas.addEventListener('pointerdown', onPointerDown, { capture: true });
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', () => endDrag(null, true));
  canvas.addEventListener('pointerleave', () => { if (!drag) { hover.visible = false; el.classList.remove('grab'); dirty = true; } });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---- orientation (camera swings around the board) ----
  let flipAnim = null;
  function setOrientation(color) {
    orientation = color;
    const target = color === 'white' ? 0 : Math.PI;
    const cur = controls.getAzimuthalAngle();
    let delta = target - cur;
    while (delta > Math.PI) delta -= 2 * Math.PI;
    while (delta < -Math.PI) delta += 2 * Math.PI;
    if (Math.abs(delta) < 1e-3) return;
    if (!visible) { placeCamera(target); return; }
    flipAnim = { from: cur, delta, t0: performance.now(), dur: 750 };
    controls.enabled = false;
    dirty = true;
  }
  function placeCamera(theta) {
    const off = camera.position.clone().sub(controls.target);
    const s = new THREE.Spherical().setFromVector3(off);
    s.theta = theta;
    camera.position.setFromSpherical(s).add(controls.target);
    camera.lookAt(controls.target);
    controls.update();
    dirty = true;
  }

  // ---- render loop ----
  function resize() {
    const w = el.clientWidth, hgt = el.clientHeight;
    if (!w || !hgt) return;
    renderer.setSize(w, hgt, false);
    // in a narrow view the angle opens until the whole width of the board fits
    camera.aspect = w / hgt; camera.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(17.5)) * Math.max(1, 1.28 / camera.aspect)));
    camera.updateProjectionMatrix();
    dirty = true;
  }
  function frame(now) {
    if (destroyed) return;
    if (!visible) { raf = 0; return; }
    raf = requestAnimationFrame(frame);
    if (flipAnim) {
      const k = Math.min(1, (now - flipAnim.t0) / flipAnim.dur);
      placeCamera(flipAnim.from + flipAnim.delta * easeInOut(k));
      if (k >= 1) { flipAnim = null; controls.enabled = !drag; }
    }
    stepTweens(now);
    const moved = controls.update();
    if (!dirty && !moved) return;
    // the shade stays on the board while its piece is in the air
    for (const m of pieces.children) { const y = m.position.y, s = m.userData.shade; s.position.y = (0.007 - y) / (m.scale.y || 1); s.visible = y < 0.4; }
    renderer.render(scene, camera); dirty = false;
  }
  let raf = 0;
  function start() { if (!raf && visible && !destroyed) raf = requestAnimationFrame(frame); }
  resize();
  start();

  return {
    el,
    kind: '3d',
    setPosition,
    setOrientation,
    setFree(v) { free = !!v; selKey = null; updateOverlays(); },
    dragSpare,
    setShapes() {},
    resize,
    show(v) { visible = !!v; el.classList.toggle('hidden', !visible); if (visible) { resize(); dirty = true; start(); } },
    destroy() {
      destroyed = true; visible = false;
      if (raf) cancelAnimationFrame(raf);
      controls.dispose();
      for (const t of [coords, checkTex, shadeTex, room]) t.dispose();
      for (const m of [topMat, frameMat, tableMat, shadeMat, dotMat, ...mats]) m.dispose();
      scene.traverse((o) => { if (o.isMesh && !Object.values(geos).includes(o.geometry)) o.geometry.dispose(); });
      renderer.dispose();
      renderer.forceContextLoss?.();
      el.remove();
    },
    // for tests
    _debug: { scene, camera, controls, meshes, renderer },
  };
}
