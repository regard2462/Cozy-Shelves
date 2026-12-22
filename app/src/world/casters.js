// Has anything that throws a shadow moved? The shadow maps of the sun and of the fire show rooms that stand still nearly
// all the time; drawing them again "once a second, for the cat" cost some 200 to 300 draws each time for the same map.
// castersOf() answers with one number for everything that casts: ask it once a second and draw when it has changed.

/**
 * A number that changes when something that throws a shadow has come, gone or moved (by about 2 cm or a degree): the door,
 * books taken out, a board set up, the cat. What is alive and never quite still sets `userData.pose` on its group (cat.js:
 * a new number for every posture) and counts as a whole, by its place and its pose: breath and the tip of a tail do not.
 * at, reach: only what stands within `reach` metres of `at` (instanced meshes always count); skip: a name left out.
 */
export function castersOf(root, at = null, reach = Infinity, skip = '') {
  let h = 17;
  const add = (v) => { h = (Math.imul(h, 31) + Math.round(v)) | 0; };
  const place = (e) => { add(e[12] * 50); add(e[13] * 50); add(e[14] * 50); add(e[0] * 50); add(e[2] * 50); add(e[5] * 50); add(e[6] * 50); };
  const walk = (o) => {
    if (!o.visible || (skip && o.name === skip)) return;
    const pose = o.userData.pose, e = o.matrixWorld.elements;
    if (pose !== undefined) { add(o.id); add(pose); place(e); return; }
    if (o.castShadow && !o.isLight) {
      if (o.isInstancedMesh) { add(o.id); add(o.count); add(o.instanceMatrix.version); }
      else if (!at || Math.hypot(e[12] - at.x, e[13] - at.y, e[14] - at.z) < reach) { add(o.id); add(o.geometry.id); place(e); }
    }
    for (const c of o.children) walk(c);
  };
  if (root) walk(root);
  return h;
}
