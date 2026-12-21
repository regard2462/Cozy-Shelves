// The look of the whole world (settings: graphics.style):
//   'classic'    as it always was: soft, warm, filmic
//   'cartoon'    a cosy comic: light in soft steps, ink lines round everything, flat painted surfaces, juicy colours
//   'realistic'  light that bounces: every room lights and mirrors itself, the big lamps cast shadows, deeper corners,
//                more relief in wood, fabric and plaster, a camera's tone curve
// A style is chosen once per start: applyRenderStyle() patches three's shader chunks before any program is built, so a
// style costs nothing while another one is on, and every material of the world follows without knowing of it. Another
// style in the settings builds the page anew and puts the player back (main.js restyle).
//   cartoon    no ambient occlusion pass, no normal maps: it is the lighter one of the three; the lines come from the
//              depth of the scene in the output pass
//   realistic  RoomBounce photographs the room the eye is in (one side per frame, again when its light changes) and
//              gives it to every material as its surroundings, bent to the walls of the room (box projection)
import * as THREE from 'three';
import { HALL, ROOM } from './layout.js';
import { HOUSE } from './outdoor.js';

export const STYLES = ['classic', 'cartoon', 'realistic'];
export const STYLE_LABELS = {
  classic: { de: 'Klassisch', en: 'Classic' },
  cartoon: { de: 'Comic', en: 'Cartoon' },
  realistic: { de: 'Realistisch', en: 'Realistic' },
};
export const styleOf = (s) => (STYLES.includes(s?.graphics?.style) ? s.graphics.style : 'classic');

/** The style of this start. */
export const LOOK = { style: 'classic', get cartoon() { return this.style === 'cartoon'; }, get realistic() { return this.style === 'realistic'; } };

let applied = false;
/** Once, before the world is made. */
export function applyRenderStyle(style) {
  if (applied) return LOOK.style;
  applied = true;
  LOOK.style = STYLES.includes(style) ? style : 'classic';
  const C = THREE.ShaderChunk;
  if (LOOK.cartoon) {
    // flat surfaces: the relief of the normal maps goes (floors.js and the like cut their variants out of this chunk later)
    C.normal_fragment_maps = '';
    // after the lights, before the sums: the diffuse light in steps of a little under one stop with soft edges, the
    // highlights as crisp little shapes
    C.aomap_fragment += `
#ifdef STANDARD
{
  const vec3 cLuma = vec3(0.2126, 0.7152, 0.0722);
  vec3 cAlb = max(diffuseColor.rgb, vec3(0.03));
  float cL = dot((reflectedLight.directDiffuse + reflectedLight.indirectDiffuse) / cAlb, cLuma);
  float cE = log2(max(cL, 1e-4)) * 1.35, cB = floor(cE);
  float cQ = exp2((cB + 0.5 + smoothstep(0.36, 0.64, cE - cB) - 0.5) / 1.35);
  // (a comic is lit brightly all over: the dark steps come up, the bright ones come down a little)
  float cK = 1.02 * pow(cQ, 0.5) / max(cL, 1e-4);
  reflectedLight.directDiffuse *= cK; reflectedLight.indirectDiffuse *= cK;
  float cS = dot(reflectedLight.directSpecular, cLuma);
  reflectedLight.directSpecular *= 0.55 * smoothstep(0.16, 0.24, cS);
}
#endif
`;
  } else if (LOOK.realistic) {
    // more relief
    C.normal_fragment_maps = C.normal_fragment_maps.replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * 1.7;');
    // the surroundings bent to the room: the ray is followed to the wall it meets and looked up from the cube's middle
    const f3 = (a) => `vec3(${a.map((v) => (+v).toFixed(3)).join(', ')})`;
    const { hall, room } = rooms();
    C.envmap_physical_pars_fragment = C.envmap_physical_pars_fragment.replace('#ifdef USE_ENVMAP', `#ifdef USE_ENVMAP
  vec3 roomBent(vec3 R) {
    vec3 wp = cameraPosition + transpose(mat3(viewMatrix)) * (-vViewPosition);
    bool hall = cameraPosition.z > ${((HALL.z0 + ROOM.z1) / 2).toFixed(3)};
    vec3 a = hall ? ${f3(hall.min)} : ${f3(room.min)}, b = hall ? ${f3(hall.max)} : ${f3(room.max)}, c = hall ? ${f3(hall.centre)} : ${f3(room.centre)};
    // (a surface outside this room, seen through the arch: the plain direction)
    if (any(lessThan(wp, a - 0.4)) || any(greaterThan(wp, b + 0.4))) return R;
    R += vec3(equal(R, vec3(0.0))) * 1e-4;
    vec3 t = max((b - wp) / R, (a - wp) / R);
    return normalize(wp + R * max(min(min(t.x, t.y), t.z), 0.0) - c);
  }`).replace('textureCubeUV( envMap, envMapRotation * reflectVec, roughness )', 'textureCubeUV( envMap, roomBent(reflectVec), roughness )');
    // the rooms' even fill light makes way for the light the room really throws back; the garden keeps its sky
    C.lights_fragment_maps = `
#if defined( RE_IndirectDiffuse ) && defined( USE_ENVMAP ) && ! defined( COZY_GARDEN )
  irradiance *= 0.3;
#endif
` + C.lights_fragment_maps
      .replace('iblIrradiance += getIBLIrradiance( geometryNormal );', '#ifndef COZY_GARDEN\n iblIrradiance += getIBLIrradiance( geometryNormal );\n#endif')
      .replace('radiance += iblRadiance;', '#ifndef COZY_GARDEN\n radiance += iblRadiance;\n#endif');
  }
  return LOOK.style;
}

/** (asked for when needed: layout.js comes to this module in a circle) */
const rooms = () => ({
  hall: { min: [HALL.x0, 0, HALL.z0], max: [HALL.x1, HALL.h, HOUSE.front], centre: [0, 1.7, 0.6] },
  room: { min: [ROOM.x0, 0, ROOM.z0], max: [ROOM.x1, ROOM.h, ROOM.z1], centre: [0, 1.7, (ROOM.z0 + ROOM.z1) / 2] },
});

// ---------------------------------------------------------------- the painted surfaces of the comic ------------------
/** A picture of a procedural texture as a comic would paint it: broad soft strokes, no fine grain, stronger colour.
 *  Takes a canvas or an ImageBitmap (those are kept turned over: texture-store.js) and gives a canvas. */
export function paintedFlat(img, { detail = 7 } = {}) {
  const w = img.width, h = img.height;
  const flip = typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap;
  const make = (a, b) => { const c = document.createElement('canvas'); c.width = a; c.height = b; return c; };
  const sw = Math.max(8, Math.round(w / detail)), sh = Math.max(8, Math.round(h / detail));
  const small = make(sw, sh), s = small.getContext('2d', { willReadFrequently: true });
  s.imageSmoothingEnabled = true; s.imageSmoothingQuality = 'high';
  if (flip) { s.translate(0, sh); s.scale(1, -1); }
  s.drawImage(img, 0, 0, sw, sh);
  // four steps of light between the darkest and the brightest stroke, a bit more colour
  const d = s.getImageData(0, 0, sw, sh), p = d.data;
  let lo = 255, hi = 0;
  for (let i = 0; i < p.length; i += 4) { const l = p[i] * 0.3 + p[i + 1] * 0.59 + p[i + 2] * 0.11; if (l < lo) lo = l; if (l > hi) hi = l; }
  const span = Math.max(1, hi - lo), steps = 4;
  for (let i = 0; i < p.length; i += 4) {
    const l = p[i] * 0.3 + p[i + 1] * 0.59 + p[i + 2] * 0.11;
    const q = lo + (Math.round((l - lo) / span * steps) / steps) * span, k = (l > 1 ? q / l : 1);
    for (let c = 0; c < 3; c++) p[i + c] = Math.max(0, Math.min(255, (q + (p[i + c] * k - q) * 1.12)));
  }
  s.setTransform(1, 0, 0, 1, 0, 0); s.putImageData(d, 0, 0);
  const out = make(w, h), o = out.getContext('2d');
  o.imageSmoothingEnabled = true; o.imageSmoothingQuality = 'high';
  o.drawImage(small, 0, 0, w, h);
  return out;
}

// ---------------------------------------------------------------- the last pass --------------------------------------
const HOOK_END = '// color space';
/**
 * The style's part of the output pass (three's OutputShader): the ink lines of the comic and its colours, or the
 * camera's grain and contrast. `depth()` gives the scene's depth texture.
 */
export function mergeStyle(pass, vignette) {
  const m = pass.material;
  if (LOOK.style === 'classic' || !m.fragmentShader.includes(HOOK_END) || !m.fragmentShader.includes('uniform sampler2D tDiffuse;')) return null;
  const u = { tInk: { value: null }, uInkPx: { value: new THREE.Vector2(1, 1) }, uInkNF: { value: new THREE.Vector3(0.1, 300, 1) }, uGrainT: { value: 0 } };
  Object.assign(m.uniforms, u);
  let fs = m.fragmentShader.replace('uniform sampler2D tDiffuse;', `uniform sampler2D tDiffuse; uniform highp sampler2D tInk; uniform vec2 uInkPx; uniform vec3 uInkNF; uniform float uGrainT;
// 1 / distance: on a flat surface it changes evenly over the screen, so its second difference is zero there whatever the slant
float inkW(vec2 uv) { float d = texture2D(tInk, uv).r; return (1.0 / uInkNF.x) - d * (1.0 / uInkNF.x - 1.0 / uInkNF.y); }
float inkLine(vec2 uv) {
  float w = inkW(uv), a = 0.0, z = 1.0 / max(w, 1e-4);
  vec2 dx = vec2(uInkPx.x, 0.0), dy = vec2(0.0, uInkPx.y);
  float l = max(abs(inkW(uv + dx) + inkW(uv - dx) - 2.0 * w), abs(inkW(uv + dy) + inkW(uv - dy) - 2.0 * w));
  l = max(l, max(abs(inkW(uv + dx + dy) + inkW(uv - dx - dy) - 2.0 * w), abs(inkW(uv + dx - dy) + inkW(uv - dx + dy) - 2.0 * w)));
  float gap = l * z * z;                 // metres between this surface and the one beside it
  float bend = l * z / uInkNF.z;         // how sharply the surface turns
  a = smoothstep(0.02 + 0.012 * z, 0.05 + 0.03 * z, gap) * (1.0 - smoothstep(9.0, 30.0, z));
  a = max(a, 0.7 * smoothstep(0.7, 1.5, bend) * (1.0 - smoothstep(6.0, 15.0, z)));
  return a;
}`);
  const at = fs.indexOf(HOOK_END);
  const look = LOOK.cartoon ? `
			{
				vec3 c = gl_FragColor.rgb;
				float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
				c = max(mix(vec3(l), c, 1.24), 0.0);                                            // juicy colours
				c = mix(c * vec3(0.92, 0.95, 1.16) + vec3(0.003, 0.003, 0.014), c * vec3(1.03, 1.0, 0.95), smoothstep(0.02, 0.4, l));   // cool shadows, warm light
				c = mix(c, vec3(0.045, 0.026, 0.03), 0.86 * inkLine(vUv));                      // the ink
				gl_FragColor.rgb = c;
			}
			` : `
			{
				vec3 c = gl_FragColor.rgb;
				c = clamp(c, 0.0, 1.0); c = mix(c, c * c * (3.0 - 2.0 * c), 0.18);                // a little more contrast
				float g = fract(sin(dot(floor(gl_FragCoord.xy) + uGrainT * 61.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
				gl_FragColor.rgb = c * (1.0 + g * 0.028);
			}
			`;
  m.fragmentShader = fs.slice(0, at) + look + fs.slice(at);
  m.needsUpdate = true;
  if (LOOK.cartoon) vignette.uStrength.value = 0.16;
  return {
    update(world) {
      const t = world.composer.renderTarget1;
      u.tInk.value = t.depthTexture;
      const px = Math.max(1, t.height / 820);
      u.uInkPx.value.set(px / t.width, px / t.height);
      const cam = world.camera;
      u.uInkNF.value.set(cam.near, cam.far, 2 * Math.tan(cam.fov * Math.PI / 360) / t.height * px);
      u.uGrainT.value = (u.uGrainT.value + 0.618034) % 1;
    },
  };
}

// ---------------------------------------------------------------- the rooms light themselves (realistic) -------------
const SIZE = 128, MAX_LAMPS = 3;
export class RoomBounce {
  constructor(world) {
    this.world = world;
    const r = world.renderer;
    this.pmrem = new THREE.PMREMGenerator(r);
    this.cube = new THREE.WebGLCubeRenderTarget(SIZE, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cam = new THREE.CubeCamera(0.05, 90, this.cube);
    // the surroundings are there from the start (dark): with or without them is another program for every material
    this.target = this.pmrem.fromCubemap(this.cube.texture);
    world.scene.environment = this.target.texture;
    world.scene.environmentIntensity = 0;
    this.want = 0; this.queue = 0; this.key = ''; this.timer = 0; this.version = 0; this.captures = 0;
  }
  invalidate() { this.version++; }
  /** The big hanging lamps cast shadows: their maps are drawn once and kept (nothing that hangs there moves). */
  lampShadows() {
    const w = this.world;
    const big = w.lamps.map((l) => l.light).filter((l) => l.isPointLight && l.distance >= 14).sort((a, b) => b.distance - a.distance || a.id - b.id);
    // (spread over the rooms: the hall's lamp and those of the book room)
    const zone = (l) => { l.getWorldPosition(this._p ||= new THREE.Vector3()); return this._p.z > HALL.z0 ? 0 : this._p.z > ROOM.z1 ? 2 : 1; };
    const hall = big.filter((l) => zone(l) === 0), room = big.filter((l) => zone(l) === 1);
    this.lamps = [...hall.slice(0, 1), ...room.slice(0, 2)].slice(0, MAX_LAMPS);
    for (const l of this.lamps) {
      l.castShadow = true;
      l.shadow.mapSize.set(1024, 1024); l.shadow.bias = -0.002; l.shadow.normalBias = 0.03; l.shadow.radius = 4;
      l.shadow.camera.near = 0.12; l.shadow.camera.far = l.distance;
      l.shadow.autoUpdate = false; l.shadow.needsUpdate = true;
    }
  }
  get due() { return !!this.lamps?.some((l) => l.shadow.needsUpdate); }
  refreshShadows() { for (const l of this.lamps || []) l.shadow.needsUpdate = true; }
  frame(dt) {
    const w = this.world, env = w.env, p = w.camera.position;
    if (!env) return;
    const outside = p.z > HOUSE.front + 0.5;
    w.scene.environmentIntensity += ((outside && !this.captures ? 0 : this.want) - w.scene.environmentIntensity) * Math.min(1, dt * 3);
    if (this.queue > 0) { this.#side(6 - this.queue); if (--this.queue === 0) this.#done(); return; }
    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 0.5;
    const hall = p.z > (HALL.z0 + ROOM.z1) / 2;
    let lamps = 0; for (const l of w.lamps) lamps += l.light.intensity > 0.01 ? l.base * (l.hall ? 1 - (w.cinema?.hallDim || 0) : 1) : 0;
    const s = w.settings.light || {};
    const key = [hall, Math.round((env.daylight || 0) * 10), Math.round((env.golden || 0) * 5), lamps.toFixed(0), Math.round((w.lampSwitch?.level?.() ?? 1) * 10), s.brightness, s.warmth, this.version].join('|');
    if (key === this.key) return;
    this.key = key; this.room = hall ? rooms().hall : rooms().room;
    this.cam.position.set(...this.room.centre); this.cam.updateMatrixWorld(true);
    this.queue = 6;
  }
  #side(face) {
    const w = this.world, r = w.renderer, keep = w.scene.environmentIntensity;
    if (this.cam.coordinateSystem !== r.coordinateSystem) { this.cam.coordinateSystem = r.coordinateSystem; this.cam.updateCoordinateSystem(); this.cam.updateMatrixWorld(true); }
    const prev = r.getRenderTarget(), pf = r.getActiveCubeFace(), pm = r.getActiveMipmapLevel();
    // (its own light off meanwhile: an echo of an echo would grow)
    w.scene.environmentIntensity = 0;
    try { r.setRenderTarget(this.cube, face); r.render(w.scene, this.cam.children[face]); } finally { r.setRenderTarget(prev, pf, pm); w.scene.environmentIntensity = keep; }
  }
  #done() {
    this.target = this.pmrem.fromCubemap(this.cube.texture, this.target);
    this.world.scene.environment = this.target.texture;
    this.want = 0.5; this.captures++;
  }
  dispose() { this.cube.dispose(); this.target.dispose(); this.pmrem.dispose(); }
}
