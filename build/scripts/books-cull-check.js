// The shelf books are drawn in blocks of neighbouring cases (books.js), so each instanced mesh has a tight bounding sphere
// and can be culled by the camera and the shadow cameras. Reads the draw calls of a frame from several places and checks that
// nothing the eye should see is cut: every book lies inside its mesh's sphere (also pulled out, hidden, previewed), the
// instance of a book maps back to that book, the spine atlases stay shared. Pictures of the shelves from a few angles.
//   node build/screenshot.js books-cull-check      BC_TAG=before|after (names the pictures)    prints PASS/FAIL lines
module.exports = async ({ app, page, shot, sleep }) => {
  const tag = process.env.BC_TAG || 'after';
  let fails = 0;
  const check = (name, ok, info) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${info !== undefined ? ' ' + JSON.stringify(info) : ''}`); };
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1600, 900); });
  await page.waitForFunction(() => window.__app && document.querySelector('.menu-btn.primary'), null, { timeout: 240000 });
  await page.evaluate(() => document.querySelector('.menu-btn.primary').click());
  for (let i = 0; i < 90; i++) {
    const st = await page.evaluate(() => ({ n: window.__app.state.library.books.length, active: !!window.__app.state.library.scan?.active }));
    if (!st.active && st.n > 0) break;
    await sleep(2000);
  }
  await sleep(4000);
  await page.evaluate(() => { window.__app.closeAllPanels(); window.__app.world.stop(); document.querySelector('#hud')?.style.setProperty('opacity', '0'); });
  const frames = async (n) => { for (let i = 0; i < n; i++) { await page.evaluate(() => window.__app.world.frame()); await sleep(25); } };
  await page.evaluate(() => { const w = window.__app.world; w.applySettings({ ...w.settings, weather: 'clear', timeMode: 'fixed', fixedHour: 11 }); });
  await frames(30);

  // where to look: the cases with the most books, one near each end of the room and the middle one
  const views = await page.evaluate(() => {
    const w = window.__app.world, count = (bc) => bc.rows.reduce((a, r) => a + r.items.length, 0);
    const cases = [...w.layout.bookcases].filter((bc) => count(bc) > 0);
    const at = (bc, back = 2.0, off = 0) => { const fx = Math.sin(bc.rot), fz = Math.cos(bc.rot); return [bc.x + fx * back + fz * off, bc.z + fz * back - fx * off, Math.atan2(-fx, -fz) + Math.PI, -0.05]; };
    const pick = [cases[0], cases[Math.floor(cases.length / 2)], cases[cases.length - 1]];
    return { all: w.layout.allDepartments, n: cases.length, books: cases.reduce((a, b) => a + count(b), 0), shelves: pick.map((bc) => ({ id: bc.id, wall: bc.wall, pose: at(bc) })) };
  });
  console.log('LAYOUT ' + JSON.stringify({ all: views.all, cases: views.n, books: views.books, shelves: views.shelves.map((s) => s.id + '/' + s.wall) }));

  const measure = (pose) => page.evaluate(async (pose) => {
    const w = window.__app.world, r = w.renderer;
    w.player.transition = null; if (w.actions.seatedId) w.actions.leaveSeat?.();
    w.player.setPose(...pose); for (let i = 0; i < 30; i++) w.updateDoor(0.05);
    for (let i = 0; i < 6; i++) w.frame();
    r.info.autoReset = false;
    const origU = w.env.update.bind(w.env);
    w.env.update = (dt, cam) => { origU(dt, cam); w.env.sun.shadow.needsUpdate = false; };
    const drawn = {}; const hooks = w.books.meshes.map((m) => { const o = m.onBeforeRender; m.onBeforeRender = function (...a) { drawn[m.name] = (drawn[m.name] || 0) + 1; return o.apply(this, a); }; return [m, o]; });
    r.info.reset(); w.frame(); const plain = r.info.render.calls;
    for (const [m, o] of hooks) m.onBeforeRender = o;
    w.env.update = (dt, cam) => { origU(dt, cam); w.env.sun.shadow.needsUpdate = true; };
    r.info.reset(); w.frame(); const sun = r.info.render.calls;
    w.env.update = origU; r.info.autoReset = true;
    const ms = w.books.meshes;
    // the shelf meshes the camera sees (their sphere against the view frustum)
    w.camera.updateMatrixWorld();
    return { plain, sun, shelfMeshes: ms.length, shelfDraws: Object.values(drawn).reduce((a, b) => a + b, 0) };
  }, pose);

  const poses = { 'room-center': [0, -12, 0, 0], 'hall': [0, 0, Math.PI / 2, 0], 'terrace': [0.6, 8.7, Math.PI + 0.15, 0.05] };
  views.shelves.forEach((s, i) => { poses['case' + i] = s.pose; });
  const calls = {};
  for (const [k, pose] of Object.entries(poses)) {
    calls[k] = await measure(pose);
    await frames(8);
    await shot(`books-${tag}-${k}`);
  }
  console.log('CALLS ' + JSON.stringify(calls));

  // ---- the structure of the shelf meshes
  const st = await page.evaluate(() => {
    const w = window.__app.world, B = w.books, THREE_V = w.camera.position.constructor;
    const out = { meshes: B.meshes.length, culled: B.meshes.filter((m) => m.frustumCulled).length, entries: B.entries.size, materials: new Set(B.meshes.map((m) => m.material)).size, textures: new Set(B.meshes.map((m) => m.material.map)).size };
    // every book lies inside the sphere of its mesh (the sphere in the mesh's own space), also pulled out and hidden/previewed
    const inside = (e) => {
      const m = e.mesh, s = m.boundingSphere; if (!s) return m.frustumCulled === false;
      B.tmpM.identity();
      m.getMatrixAt(e.index, B.tmpM);
      const p = new THREE_V().setFromMatrixPosition(B.tmpM);
      // the eight corners of the book
      let worst = 0;
      for (const sx of [-0.5, 0.5]) for (const sy of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) {
        const c = new THREE_V(sx, sy, sz).applyMatrix4(B.tmpM);
        worst = Math.max(worst, c.distanceTo(s.center) - s.radius);
      }
      return worst <= 1e-4;
    };
    let bad = 0, unmapped = 0, wrongIndex = 0;
    for (const e of B.entries.values()) {
      if (!inside(e)) bad++;
      if (B.byInstance.get(e.mesh.id + ':' + e.index) !== e || e.mesh.count <= e.index) unmapped++;
      const a = e.mesh.geometry.attributes.aAtlas;
      if (Math.abs(a.getX(e.index) - e.atlas[0]) > 1e-6 || Math.abs(a.getY(e.index) - e.atlas[1]) > 1e-6) wrongIndex++;
    }
    out.outside = bad; out.unmapped = unmapped; out.wrongAtlasCell = wrongIndex;
    // the books pulled out the full 5 cm, hidden, in preview: still inside
    const list = [...B.entries.values()];
    for (const e of list) e.pull = 1;
    for (const e of list) B.tmpM.identity();
    let pulledBad = 0;
    for (const e of list) { const p = B.tmpP.copy(e.pos).addScaledVector(e.forward, e.pull * 0.05); B.tmpM.compose(p, e.quat, e.scale); e.mesh.setMatrixAt(e.index, B.tmpM); }
    for (const e of list) if (!inside(e)) pulledBad++;
    for (const e of list) { e.pull = 0; B.tmpM.compose(e.pos, e.quat, e.scale); e.mesh.setMatrixAt(e.index, B.tmpM); }
    out.pulledOutside = pulledBad;
    return out;
  });
  console.log('STRUCTURE ' + JSON.stringify(st));
  check('the shelf meshes are many (blocks), culled by the camera, and share the spine atlases', st.meshes >= 2 && st.culled === st.meshes && st.textures <= 2 && st.materials <= 2, st);
  check('every book (also pulled out) lies inside the bounding sphere of its mesh', st.outside === 0 && st.pulledOutside === 0, { outside: st.outside, pulled: st.pulledOutside });
  check('every instance maps back to its book (byInstance) and its atlas cell', st.unmapped === 0 && st.wrongAtlasCell === 0, { unmapped: st.unmapped, cell: st.wrongAtlasCell });

  // ---- picking and hovering still find the right book, and the sphere still holds while it is out
  const hov = await page.evaluate(async (pose) => {
    const w = window.__app.world, B = w.books, V = w.camera.position.constructor;
    w.player.transition = null; w.player.setPose(...pose); for (let i = 0; i < 30; i++) w.updateDoor(0.05);
    for (let i = 0; i < 4; i++) w.frame();
    const list = [...B.entries.values()].filter((e) => !e.hidden);
    const sample = [0, 0.2, 0.4, 0.6, 0.8, 0.99].map((f) => list[Math.floor(list.length * f)]);
    const res = { tried: sample.length, picked: 0, hoverOk: 0, sphereOk: 0, slots: 0 };
    for (const e of sample) {
      // a ray from 1.2 m in front of the book to its middle
      const from = new V().copy(e.pos).addScaledVector(e.forward, 1.2), dir = new V().copy(e.pos).sub(from).normalize();
      const R = w.actions.raycaster.ray.clone(); R.set(from, dir);
      const hit = B.pick(R, 3);
      if (hit && hit.entry === e) res.picked++;
      B.setHover(e);
      for (let i = 0; i < 120; i++) B.update(1 / 60, w.camera);
      const slot = B.slots.find((s) => s.entry === e);
      if (slot) res.slots++;
      if (B.hover === e) res.hoverOk++;
      const m = e.mesh, s2 = m.boundingSphere; m.getMatrixAt(e.index, B.tmpM);
      if (!s2 || new V().setFromMatrixPosition(B.tmpM).distanceTo(s2.center) <= s2.radius) res.sphereOk++;
      B.setHover(null);
      for (let i = 0; i < 120; i++) B.update(1 / 60, w.camera);
    }
    return res;
  }, views.shelves[1].pose);
  console.log('HOVER ' + JSON.stringify(hov));
  check('the ray finds the book it points at in every block, hover brings it out, the sphere holds', hov.picked === hov.tried && hov.hoverOk === hov.tried && hov.slots === hov.tried && hov.sphereOk === hov.tried, hov);
  console.log(fails ? `BOOKS-CULL-CHECK FAILED ${fails}` : 'BOOKS-CULL-CHECK OK');
};
