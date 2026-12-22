// The light of the lamps, worked out once and kept.
//
// The lamps of the house stand still and burn evenly, yet every pixel of every frame added up all twenty of them again.
// Here their light is added up once, for a grid of points through the house (a 3D texture, 20 cm apart), and again only
// when a lamp is switched, dimmed or moved by a new build. A lit pixel then asks the grid once, however many lamps there
// are.
//
// A point of the grid holds the light that falls on a surface facing east, west, up, down, south and north there (two
// textures). The walls, floors, boards and beams of a house face just these ways, so for them it is exact; anything in
// between mixes its three nearest. What a glossy surface shows of the big lamps depends on where the eye is and is not in
// the grid: these highlights are worked out in the frame, for the few big lamps and on smooth surfaces only.
//
// All lamps share one colour (world.js lampColor), so the grid needs no colour of its own. What moves or casts a shadow
// stays a real light: the fire, the film, a flickering chandelier, the big lamps of the realistic look.
//
// This module changes two of three's shader chunks when it is loaded: import it before anything that copies them
// (materials.js, nature.js).
import * as THREE from 'three';

const MIN = new THREE.Vector3(-11.8, -0.3, -24.4), SIZE = new THREE.Vector3(23.6, 6, 36.4);
const N = { x: 118, y: 30, z: 182 };
const MAX = 64, GLINTS = 6;

/** One set of uniforms for every lit material of the world. */
const U = {
  cozyLampPos: { value: null }, cozyLampNeg: { value: null },   // light on +x +y +z, on -x -y -z
  cozyGlint: { value: Array.from({ length: GLINTS }, () => new THREE.Vector4(0, -90, 0, 0)) },   // the big lamps: place, strength
  cozyGlintFall: { value: Array.from({ length: GLINTS }, () => new THREE.Vector2(1, 1)) },
  cozyLampColor: { value: new THREE.Vector4(0, 0, 0, 0) },   // rgb, and w: the grid is in use
};
const v3 = (v) => `vec3(${v.toArray().map((n) => n.toFixed(3)).join(', ')})`;

const PARS = `
#ifdef STANDARD
uniform highp sampler3D cozyLampPos;
uniform highp sampler3D cozyLampNeg;
uniform vec4 cozyGlint[ ${GLINTS} ];
uniform vec2 cozyGlintFall[ ${GLINTS} ];
uniform vec4 cozyLampColor;
#endif
`;
const LIGHT = `
#if defined( STANDARD ) && defined( RE_Direct )
if ( cozyLampColor.w > 0.5 ) {
  mat3 lvInv = transpose( mat3( viewMatrix ) );
  vec3 lvWorld = cameraPosition + lvInv * geometryPosition, lvN = lvInv * geometryNormal, lvG = lvInv * nonPerturbedNormal;
  vec3 lvAt = ( lvWorld - ${v3(MIN)} ) / ${v3(SIZE)};
  // (it ends in the garden, a metre before its edge)
  float lvIn = all( greaterThan( lvAt, vec3( 0.0 ) ) ) && all( lessThan( lvAt, vec3( 1.0 ) ) ) ? smoothstep( 0.0, 0.028, 1.0 - lvAt.z ) : 0.0;
  if ( lvIn > 0.0 ) {
    vec3 lvP = texture( cozyLampPos, lvAt.xzy ).rgb, lvM = texture( cozyLampNeg, lvAt.xzy ).rgb;
    vec3 lvSide = mix( lvM, lvP, step( vec3( 0.0 ), lvG ) );
    // the surface itself mixes its three ways; the little slopes of its relief (normal map) lean towards or away from
    // where most light comes from (the squares of the mix lose them: boards and plaster lay there flat)
    float lvE = max( dot( lvG * lvG, lvSide ) + dot( lvN - lvG, lvP - lvM ), 0.0 );
    // (0.96: the share a surface does not throw back as a highlight)
    reflectedLight.directDiffuse += cozyLampColor.rgb * ( lvE * lvIn * 0.96 ) * BRDF_Lambert( material.diffuseContribution );
    if ( material.roughness < 0.8 ) {
      vec3 lvV = lvInv * geometryViewDir;
      for ( int i = 0; i < ${GLINTS}; i ++ ) {
        // (a lamp shines on the floor of its own room and into the passage, not through the wall into the next room)
        float lvRoom = cozyGlint[ i ].z > -5.8 ? smoothstep( -9.2, -8.0, lvWorld.z ) : 1.0 - smoothstep( -6.7, -5.5, lvWorld.z );
        if ( cozyGlint[ i ].w * lvRoom <= 0.0 ) continue;
        vec3 lvTo = cozyGlint[ i ].xyz - lvWorld;
        float lvD = length( lvTo ), lvCos = dot( lvN, lvTo ) / max( lvD, 1e-3 );
        if ( lvCos <= 0.0 || lvD > cozyGlintFall[ i ].x ) continue;
        vec3 lvSpec = BRDF_GGX( lvTo / lvD, lvV, lvN, material );
        reflectedLight.directSpecular += cozyLampColor.rgb * ( cozyGlint[ i ].w * lvRoom * lvCos * getDistanceAttenuation( lvD, cozyGlintFall[ i ].x, cozyGlintFall[ i ].y ) ) * lvSpec * material.multiScatteringCompensation;
      }
    }
  }
}
#endif
`;

{
  const C = THREE.ShaderChunk, spot = '#if ( NUM_SPOT_LIGHTS > 0 )';
  if (!C.lights_fragment_begin.includes(spot)) throw new Error('lamp-volume: three has another lighting chunk');
  C.lights_pars_begin = PARS + C.lights_pars_begin;
  C.lights_fragment_begin = C.lights_fragment_begin.replace(spot, () => LIGHT + spot);
  // every material of three's standard kind gets the same uniform objects (three copies the uniforms of a kind for
  // each material, and a copy would neither follow nor share the texture)
  const clone = THREE.UniformsUtils.clone, standard = THREE.ShaderLib.physical.uniforms;
  THREE.UniformsUtils.clone = (src) => { const u = clone(src); return src === standard ? Object.assign(u, U) : u; };
}

export class LampVolume {
  constructor(renderer, enabled = true) {
    this.renderer = renderer;
    const gl = renderer.getContext();
    this.enabled = enabled && !!gl.getExtension('EXT_color_buffer_float') && gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) >= N.z;
    this.lamps = []; this.last = new Float32Array(MAX); this.dirty = true; this.bakes = 0;
    // (the sampler wants a 3D texture even where the grid is not used)
    if (!this.enabled) {
      const none = new THREE.Data3DTexture(new Uint8Array(4), 1, 1, 1); none.needsUpdate = true;
      U.cozyLampPos.value = U.cozyLampNeg.value = none;
      U.cozyLampColor.value.set(0, 0, 0, 0);
      return;
    }
    this.targets = [1, -1].map(() => new THREE.WebGL3DRenderTarget(N.x, N.z, N.y, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, generateMipmaps: false }));
    U.cozyLampPos.value = this.targets[0].texture; U.cozyLampNeg.value = this.targets[1].texture;
    this.uniforms = {
      uAt: { value: Array.from({ length: MAX }, () => new THREE.Vector4()) },     // place, strength
      uFall: { value: Array.from({ length: MAX }, () => new THREE.Vector2()) },   // reach, falloff
      uCount: { value: 0 }, uY: { value: 0 }, uSide: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms, depthTest: false, depthWrite: false, toneMapped: false,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      // (three's own falloff of a point light: lights_pars_begin)
      fragmentShader: `varying vec2 vUv; uniform vec4 uAt[${MAX}]; uniform vec2 uFall[${MAX}]; uniform int uCount; uniform float uY; uniform float uSide;
void main() {
  vec3 p = ${v3(MIN)} + vec3(vUv.x, uY, vUv.y) * ${v3(SIZE)};
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uCount) break;
    vec3 to = uAt[i].xyz - p;
    float d = length(to);
    float w = clamp(1.0 - pow(d / uFall[i].x, 4.0), 0.0, 1.0);
    float a = uAt[i].w * w * w / max(pow(d, uFall[i].y), 0.03);
    sum += max(uSide * to / max(d, 0.1), 0.0) * a;
  }
  gl_FragColor = vec4(sum, 1.0);
}`,
    });
    this.scene = new THREE.Scene(); this.scene.matrixWorldAutoUpdate = false;
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat); quad.frustumCulled = false;
    this.scene.add(quad);
    this.camera = new THREE.Camera();
    renderer.domElement.addEventListener?.('webglcontextrestored', () => { this.dirty = true; });
  }

  /** The lamps of a new build (world.lamps): those that stand still and cast no shadow leave the frame's lights. */
  adopt(lamps) {
    this.lamps = [];
    if (!this.enabled) return;
    for (const l of lamps) {
      if (l.flicker || l.light.castShadow || this.lamps.length >= MAX) continue;
      l.light.layers.disableAll(); l.light.userData.baked = true;
      const i = this.lamps.push(l) - 1, u = this.uniforms;
      l.light.updateWorldMatrix(true, false);
      const p = new THREE.Vector3().setFromMatrixPosition(l.light.matrixWorld);
      u.uAt.value[i].set(p.x, p.y, p.z, 0); u.uFall.value[i].set(l.light.distance || 1e3, l.light.decay);
    }
    this.uniforms.uCount.value = this.lamps.length;
    // the big lamps by their strength: the ones whose highlight one sees on a floor
    this.glints = this.lamps.map((l, i) => i).filter((i) => this.uniforms.uFall.value[i].x >= 8).sort((a, b) => this.lamps[b].base - this.lamps[a].base).slice(0, GLINTS);
    U.cozyGlint.value.forEach((v, k) => { const i = this.glints[k]; if (i == null) v.set(0, -90, 0, 0); else { v.copy(this.uniforms.uAt.value[i]); U.cozyGlintFall.value[k].copy(this.uniforms.uFall.value[i]); } });
    this.dirty = true;
  }

  /** Every frame, once the lamps have their strengths: the grid is worked out again if one of them changed visibly. */
  update(color) {
    if (!this.enabled) return;
    U.cozyLampColor.value.set(color.r, color.g, color.b, this.lamps.length ? 1 : 0);
    let changed = this.dirty;
    for (let i = 0; i < this.lamps.length && !changed; i++) {
      const now = this.lamps[i].light.intensity, was = this.last[i];
      // (one per cent of the lamp's own strength; all the way when it goes out)
      if (now !== was && (Math.abs(now - was) > this.lamps[i].base * 0.01 || now === 0)) changed = true;
    }
    if (changed) this.#bake();
  }
  #bake() {
    const r = this.renderer, u = this.uniforms;
    for (let i = 0; i < this.lamps.length; i++) u.uAt.value[i].w = this.last[i] = this.lamps[i].light.intensity;
    this.glints.forEach((i, k) => { U.cozyGlint.value[k].w = this.last[i]; });
    const prev = r.getRenderTarget(), face = r.getActiveCubeFace(), mip = r.getActiveMipmapLevel(), auto = r.autoClear;
    r.autoClear = false;
    try {
      this.targets.forEach((t, k) => {
        u.uSide.value = k ? -1 : 1;
        for (let y = 0; y < N.y; y++) { u.uY.value = (y + 0.5) / N.y; r.setRenderTarget(t, y); r.render(this.scene, this.camera); }
      });
    } finally { r.setRenderTarget(prev, face, mip); r.autoClear = auto; }
    this.dirty = false; this.bakes++;
  }
}
