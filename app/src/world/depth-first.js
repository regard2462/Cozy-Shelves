// Depth first: what hides what is settled before anything is lit.
//
// Lighting a pixel is the dear part of a frame here (some twenty lamps, textures, normal maps), and three.js draws
// opaque things sorted by material, not by distance: a wall behind a bookcase was lit, then the case over it, then its
// books. On average every pixel of the rooms was lit about twice for one picture.
//
// So the still parts of the house (walls, the batched furniture, the shelf books) first write their depth alone, with a
// material that has no colour, no light and no texture. The lit pass after it finds that depth and skips every pixel
// that ends up hidden. The picture is the same: only pixels nobody sees are left out.
//
// The parts stand in a scene of their own, as meshes that share geometry and instances with the real ones: a scene
// without lights leaves the light state of the real one alone (three.js would else look every lit program up again).
import * as THREE from 'three';

/** The depth lies a hair behind the real surface, so that the surface itself always passes the test. */
const depthMaterial = (side) => {
  const m = new THREE.MeshBasicMaterial({ side, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
  m.colorWrite = false;
  return m;
};

/** Things whose depth is known without their own shader: opaque, no holes, not moved by a vertex shader. */
export function hidesWhatIsBehind(o) {
  const m = o.material;
  if (!o.isMesh || o.isSkinnedMesh || o.isBatchedMesh || Array.isArray(m) || !m?.isMeshStandardMaterial) return false;
  return !m.transparent && !(m.alphaTest > 0) && !m.alphaHash && !m.displacementMap && !m.wireframe && m.depthWrite && m.depthTest && m.colorWrite;
}

export class DepthFirst {
  constructor() {
    this.enabled = true;
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = false;
    this.materials = new Map();
    this.pairs = [];
  }

  /** The parts of this build: `meshes` are the real ones (they must stand still, instances may change). */
  setMeshes(meshes) {
    this.clear();
    for (const real of meshes) {
      if (!hidesWhatIsBehind(real)) continue;
      const side = real.material.side;
      if (!this.materials.has(side)) this.materials.set(side, depthMaterial(side));
      const mat = this.materials.get(side);
      let twin;
      if (real.isInstancedMesh) {
        twin = new THREE.InstancedMesh(real.geometry, mat, 0);
        twin.instanceMatrix = real.instanceMatrix;
        twin.boundingSphere = real.boundingSphere;
      } else twin = new THREE.Mesh(real.geometry, mat);
      twin.matrixAutoUpdate = twin.matrixWorldAutoUpdate = false;
      real.updateWorldMatrix(true, false);
      twin.matrixWorld.copy(real.matrixWorld);
      twin.frustumCulled = real.frustumCulled;
      this.scene.add(twin);
      this.pairs.push([real, twin]);
    }
  }
  /** Geometries, instances and matrices belong to the real meshes: nothing to dispose but the references. */
  clear() { this.scene.clear(); this.pairs.length = 0; }

  /** Into the target that is set and cleared: the depth of all parts the frame shows (after what is out of view was
   *  hidden, mobile.js). */
  render(renderer, camera) {
    let any = false;
    for (const [real, twin] of this.pairs) {
      let shown = real.layers.test(camera.layers);
      for (let o = real; o && shown; o = o.parent) shown = o.visible;
      twin.visible = shown;
      if (!shown) continue;
      any = true;
      if (real.isInstancedMesh) { twin.count = real.count; twin.boundingSphere = real.boundingSphere; }
    }
    if (any) renderer.render(this.scene, camera);
  }
}
