// Wood for the 3D chess board, computed on the graphics card from the place in the block: rings round a trunk, fibres
// along it, pores. A turned piece shows the grain as a real one does, without seams and without a texture, and the board
// stays sharp however near one looks.
import * as THREE from 'three';

const NOISE = `
float wHash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float wNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(wHash(i), wHash(i + vec3(1, 0, 0)), f.x), mix(wHash(i + vec3(0, 1, 0)), wHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(wHash(i + vec3(0, 0, 1)), wHash(i + vec3(1, 0, 1)), f.x), mix(wHash(i + vec3(0, 1, 1)), wHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
// p: the place in the wood, the trunk along y. 0 … 1: how dark (rings, fibres and pores together)
float wGrain(vec3 p, float rings) {
  float bend = wNoise(vec3(p.x * 0.9, p.y * 0.35, p.z * 0.9)) * 1.1 + wNoise(vec3(p.x * 2.6, p.y * 0.9, p.z * 2.6)) * 0.32;
  float r = length(p.xz) * rings + bend * 2.4;
  float wide = fwidth(r);
  float w = fract(r), ring = smoothstep(0.0, 0.72, w) * (1.0 - smoothstep(0.86, 1.0, w));
  ring = mix(ring, 0.45, smoothstep(0.35, 1.1, wide));
  vec3 f = vec3(p.x * 46.0, p.y * 1.7, p.z * 46.0); float fine = 1.0 - smoothstep(0.5, 1.6, max(fwidth(f.x), fwidth(f.z)));
  float fibre = mix(0.5, wNoise(f), fine), broad = wNoise(vec3(p.x * 9.0, p.y * 0.5, p.z * 9.0));
  float pore = smoothstep(0.74, 0.86, wNoise(vec3(p.x * 120.0, p.y * 7.0, p.z * 120.0))) * (1.0 - smoothstep(0.7, 2.2, max(fwidth(p.x), fwidth(p.z)) * 120.0));
  return clamp(0.42 * ring + 0.24 * fibre + 0.3 * broad + 0.2 * pore, 0.0, 1.0);
}
`;

/**
 * A lacquered wood. `code` sets \`wood\` (the colour, linear) from \`vWood\` (the place in the block) and may use
 * wGrain/wNoise; without it the whole body is of one kind: { light, dark, rings }. `at`: where in the trunk (a Vector3).
 */
export function woodMaterial({ light = '#e6c48e', dark = '#a8743c', rings = 5, at = new THREE.Vector3(1.4, 0, 0.6), code = null, uniforms = {}, key = '', ...o } = {}) {
  const m = new THREE.MeshPhysicalMaterial({ roughness: 0.42, metalness: 0, clearcoat: 0.55, clearcoatRoughness: 0.22, ...o });
  const u = { wLight: { value: new THREE.Color(light) }, wDark: { value: new THREE.Color(dark) }, wRings: { value: rings }, wAt: { value: at }, ...uniforms };
  const body = code || 'float g = wGrain(vWood + wAt, wRings); wood = mix(wLight, wDark, g);';
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWood;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWood = position;');
    const names = Object.entries(u).map(([k, x]) => `uniform ${x.value.isColor || x.value.isVector3 ? 'vec3' : x.value.isTexture ? 'sampler2D' : 'float'} ${k};`).join('\n');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vWood;\n${names}\n${NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\nfloat woodRough = 0.0;\n{ vec3 wood = vec3(0.0);\n${body}\ndiffuseColor.rgb = wood; }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + woodRough, 0.05, 1.0);');
  };
  m.customProgramCacheKey = () => 'wood3d' + key;
  m.userData.uniforms = u;
  return m;
}

/** The letters and figures on the frame, white on transparent (red channel: gold leaf). half: half the side in squares. */
export function coordsTexture(half, size = 1024) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), k = size / (2 * half), mid = (half + 4) / 2 + 0.02;
  g.fillStyle = '#000'; g.fillRect(0, 0, size, size); g.fillStyle = '#fff';
  g.font = `600 ${Math.round(k * 0.27)}px "EB Garamond", Georgia, serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  const put = (t, x, z, turn) => { g.save(); g.translate((x + half) * k, (z + half) * k); if (turn) g.rotate(Math.PI); g.fillText(t, 0, 0); g.restore(); };
  for (let i = 0; i < 8; i++) {
    const f = 'abcdefgh'[i], r = String(8 - i), p = i - 3.5;
    put(f, p, mid); put(f, p, -mid, true); put(r, -mid, p); put(r, mid, p, true);
  }
  const t = new THREE.CanvasTexture(c); t.anisotropy = 8;
  return t;
}

/** The room round the table, only seen in the reflections and blurred behind the board: a window, two lamps, shelves. */
export function roomEnvironment(renderer) {
  const s = new THREE.Scene(), add = (geo, color, k, x, y, z, ry = 0, rx = 0) => { const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), side: THREE.DoubleSide })); m.position.set(x, y, z); m.rotation.set(rx, ry, 0); s.add(m); return m; };
  const P = (w, h) => new THREE.PlaneGeometry(w, h);
  add(new THREE.BoxGeometry(24, 11, 24), '#6b4a30', 0.5, 0, 3.5, 0);
  add(P(24, 24), '#e9dcc4', 0.75, 0, 8.9, 0, 0, Math.PI / 2);
  add(P(24, 24), '#4b2f1b', 0.45, 0, -1.9, 0, 0, Math.PI / 2);
  // a tall window with its bars
  for (const x of [-2.6, 0, 2.6]) for (const y of [2.6, 5.4]) add(P(2.3, 2.5), '#dfe9f5', 7, -11.8, y, x - 2, Math.PI / 2);
  // lamps: one over the table, one behind
  add(P(4.6, 2.6), '#ffd9a2', 9, 3, 8.4, 2, 0, Math.PI / 2);
  add(new THREE.SphereGeometry(0.9, 16, 12), '#ffc987', 8, 8.5, 3.2, -9);
  add(new THREE.SphereGeometry(0.6, 16, 12), '#ffc987', 6, -7.5, 2.6, -10);
  // shelves with books along the back
  const hues = ['#7d2f22', '#23404a', '#b5802f', '#3d5a38', '#d9c7a0', '#54304a', '#8a4b25', '#2d2a3a'];
  for (let side = 0; side < 3; side++) for (let row = 0; row < 5; row++) for (let i = 0; i < 26; i++) {
    const a = -11 + i * 0.86, k = 0.55 + ((i * 7 + row * 3) % 5) * 0.14, h = 1.05 + ((i * 5 + row) % 4) * 0.1, col = hues[(i * 3 + row * 5 + side) % 8];
    if (side === 0) add(P(0.8, h), col, k, a, -0.7 + row * 1.5, -11.7); else if (side === 1) add(P(0.8, h), col, k, 11.7, -0.7 + row * 1.5, a, -Math.PI / 2); else if (i < 6) add(P(0.8, h), col, k, a, -0.7 + row * 1.5, 11.7, Math.PI);
  }
  const gen = new THREE.PMREMGenerator(renderer), rt = gen.fromScene(s, 0.02, 0.1, 60);
  s.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); gen.dispose();
  return rt;
}

/** A soft round spot, dark in its middle: the shade under a piece. Also the glow of a square (colour 'r,g,b'). */
export function spotTexture(color = '0,0,0', stops = [[0, 0.85], [0.42, 0.62], [0.7, 0.2], [1, 0]], size = 128) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'), r = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, a] of stops) r.addColorStop(at, `rgba(${color},${a})`);
  g.fillStyle = r; g.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}
