'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { RigidBody, TrimeshCollider } from '@react-three/rapier';
import { mergedColliders } from './colliders';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  DoubleSide,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  TubeGeometry,
  Vector3,
  type IUniform,
  type Texture,
} from 'three';
import { hash01, type Vec2, type World } from '@groundtruth/osm';
import { BASE } from '@/lib/site';
import { groundY } from '../terrain';
import { runtime } from '../runtime';
import { loadTreeModels, useTreeModels, type TreeModel } from './tree-models';

/* ------------------------------------------------------------------ */
/* Textures (generated with the local model, see tools/textures)        */
/* ------------------------------------------------------------------ */

let textures: { leaves: Texture; pine: Texture; palm: Texture; bark: Texture } | null = null;
function treeTextures() {
  if (textures) return textures;
  const loader = new TextureLoader();
  const load = (name: string, repeat = false) => {
    const t = loader.load(`${BASE}/textures/${name}`);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = 4;
    if (repeat) t.wrapS = t.wrapT = RepeatWrapping;
    return t;
  };
  textures = { leaves: load('leaves_broad.png'), pine: load('leaves_pine.png'), palm: load('leaves_palm.png'), bark: load('bark.jpg', true) };
  return textures;
}

const wind: { uTime: IUniform<number> } = { uTime: { value: 0 } };

/** Leaves sway with height (instance position offsets the phase so trees don't move in sync). */
function leafMaterial(map: Texture) {
  return addWind(new MeshStandardMaterial({ map, alphaTest: 0.5, side: DoubleSide, roughness: 0.85, metalness: 0 }));
}

/** Start loading the tree models (loading screen), with the same wind material as the trees use. */
export function preloadTreeModels() {
  return loadTreeModels(addWind);
}

/** Adds the wind sway to a leaf material (unit-height model: sway grows with local y). */
function addWind(m: MeshStandardMaterial) {
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = wind.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
  float ph = instanceMatrix[3].x * 0.21 + instanceMatrix[3].z * 0.17;
#else
  float ph = 0.0;
#endif
  float sway = max(position.y, 0.0);
  // Gentle sway (unit model: ~1-2 cm at the top before the per-tree scale of ~10 m).
  float gust = 0.6 + 0.4 * sin(uTime * 0.23 + ph);
  transformed.x += sin(uTime * 0.9 + ph) * 0.0045 * sway * gust;
  transformed.z += cos(uTime * 0.7 + ph * 1.3) * 0.0035 * sway * gust;`,
      );
  };
  m.customProgramCacheKey = () => 'leaf-wind-v2';
  return m;
}

/* ------------------------------------------------------------------ */
/* Unit models (1 m reference sizes, scaled per instance)               */
/* ------------------------------------------------------------------ */

/** Leaf cards with normals pointing away from the crown centre: soft, round lighting. */
function card(pos: Vector3, size: number, yaw: number, tilt: number, centre: Vector3): BufferGeometry {
  const g = new PlaneGeometry(size, size);
  g.rotateX(tilt);
  g.rotateY(yaw);
  g.translate(pos.x, pos.y, pos.z);
  const n = g.getAttribute('normal');
  const p = g.getAttribute('position');
  const v = new Vector3();
  for (let i = 0; i < n.count; i++) {
    v.set(p.getX(i), p.getY(i), p.getZ(i)).sub(centre).normalize();
    v.y = v.y * 0.6 + 0.4;
    v.normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
  return g;
}

/** Broadleaf: trunk 0..0.45, crown ellipsoid around y≈0.7 (unit height 1). */
function broadleafModel() {
  const trunk = mergeGeometries([
    new CylinderGeometry(0.035, 0.06, 0.55, 7).translate(0, 0.275, 0),
    // A few branches into the crown.
    ...[0, 2.1, 4.2].map((a) => {
      const b = new CylinderGeometry(0.012, 0.025, 0.28, 5);
      b.translate(0, 0.14, 0);
      b.rotateZ(0.7);
      b.rotateY(a);
      b.translate(0, 0.45, 0);
      return b;
    }),
  ])!;
  // Bark texture: repeat around and up the trunk.
  const uv = trunk.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2, uv.getY(i) * 3);
  const centre = new Vector3(0, 0.72, 0);
  const cards: BufferGeometry[] = [];
  for (let i = 0; i < 22; i++) {
    const a = hash01(i, 1) * Math.PI * 2;
    const r = Math.sqrt(hash01(i, 2)) * 0.32;
    const y = 0.72 + (hash01(i, 3) - 0.5) * 0.42;
    const p = new Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
    cards.push(card(p, 0.38 + hash01(i, 4) * 0.16, hash01(i, 5) * Math.PI, (hash01(i, 6) - 0.5) * 1.2, centre));
  }
  return { trunk, crown: mergeGeometries(cards)! };
}

/** Pine: thin trunk + three crossed cards of the pine photo (unit height 1). */
function pineModel() {
  const trunk = new CylinderGeometry(0.02, 0.035, 0.35, 6).translate(0, 0.175, 0);
  const uv = trunk.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 1.5, uv.getY(i) * 2);
  const cards = [0, 1, 2].map((k) => {
    const g = new PlaneGeometry(0.75, 0.95);
    g.translate(0, 0.52, 0);
    g.rotateY((k * Math.PI) / 3);
    return g;
  });
  return { trunk, crown: mergeGeometries(cards)! };
}

/** Palm: curved trunk to y≈0.9, ring of drooping fronds (unit height 1). */
function palmModel() {
  const curve = new CatmullRomCurve3([new Vector3(0, 0, 0), new Vector3(0.04, 0.35, 0), new Vector3(0.1, 0.65, 0), new Vector3(0.12, 0.9, 0)]);
  const trunk = new TubeGeometry(curve, 10, 0.025, 6, false);
  const uv = trunk.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 4, uv.getY(i) * 1);
  const top = new Vector3(0.12, 0.9, 0);
  const fronds: BufferGeometry[] = [];
  for (let i = 0; i < 9; i++) {
    const g = new PlaneGeometry(0.42, 0.42);
    // Frond runs along the image diagonal: rotate so it points outward, then droop.
    g.rotateZ(-Math.PI / 4);
    g.translate(0.16, 0, 0);
    g.rotateX(-Math.PI / 2);
    g.rotateZ(-0.35 - hash01(i, 7) * 0.35);
    g.rotateY((i / 9) * Math.PI * 2 + hash01(i, 8) * 0.3);
    g.translate(top.x, top.y, top.z);
    fronds.push(g);
  }
  return { trunk, crown: mergeGeometries(fronds)! };
}

let models: ReturnType<typeof buildModels> | null = null;
function buildModels() {
  return { broad: broadleafModel(), pine: pineModel(), palm: palmModel() };
}

/* ------------------------------------------------------------------ */
/* Instancing                                                           */
/* ------------------------------------------------------------------ */

type Species = 'broad' | 'pine' | 'palm';
interface TreeInst {
  p: Vec2;
  species: Species;
  h: number;
  w: number;
  i: number;
}

/** Hot places get palms; elsewhere mostly broadleaf with some pines. */
function speciesFor(i: number, lat: number): Species {
  const r = hash01(i, 9);
  if (Math.abs(lat) < 32) return r < 0.55 ? 'palm' : r < 0.95 ? 'broad' : 'pine';
  return r < 0.82 ? 'broad' : 'pine';
}

/** Instanced trees in three species, with solid trunks. */
export function Trees({ world }: { world: World }) {
  const lat = world.center?.lat ?? 45;
  const trees = useMemo<TreeInst[]>(
    () =>
      world.trees.map((p, k) => {
        const i = Math.round(p[0] * 7.3 + p[1] * 13.1) + k;
        const species = speciesFor(i, lat);
        const h =
          species === 'palm' ? 7 + hash01(i, 1) * 6 : species === 'pine' ? 7 + hash01(i, 1) * 7 : 6 + hash01(i, 1) * 6;
        const w = species === 'palm' ? h : species === 'pine' ? h * (0.75 + hash01(i, 2) * 0.2) : h * (0.85 + hash01(i, 2) * 0.35);
        return { p, species, h, w, i };
      }),
    [world, lat],
  );
  const groups = useMemo(() => {
    const g: Record<Species, TreeInst[]> = { broad: [], pine: [], palm: [] };
    for (const t of trees) g[t.species].push(t);
    return g;
  }, [trees]);

  const trunkColliders = useMemo(() => mergedColliders(trees.map((t) => ({ x: t.p[0], z: t.p[1], r: 0.3, h: 3 }))), [trees]);
  const mats = useMemo(() => {
    const t = treeTextures();
    return {
      bark: new MeshStandardMaterial({ map: t.bark, roughness: 0.95 }),
      broad: leafMaterial(t.leaves),
      pine: leafMaterial(t.pine),
      palm: leafMaterial(t.palm),
    };
  }, []);
  models ??= buildModels();
  const treeModels = useTreeModels(addWind);

  // Absolute clock (many tree groups render at once; each must not advance the time again).
  useFrame(({ clock }) => {
    wind.uTime.value = clock.elapsedTime;
  });

  if (trees.length === 0) return null;
  return (
    <>
      {/* Trees along a river or a lake read in the water: keep them in the reflection pass. */}
      <group userData={{ reflect: true }}>
        {(['broad', 'pine', 'palm'] as const).map((s) =>
          groups[s].length > 0 ? (
            <SpeciesMesh
              key={s}
              list={groups[s]}
              trunk={models![s].trunk}
              crown={models![s].crown}
              bark={mats.bark}
              leaves={mats[s]}
              species={s}
              variants={treeModels?.[s] ?? null}
            />
          ) : null,
        )}
      </group>
      {/* Trunks are solid: one merged collider for the whole group (not one object per tree). */}
      {trunkColliders && (
        <RigidBody type="fixed" colliders={false}>
          <TrimeshCollider args={[trunkColliders.vertices, trunkColliders.indices]} />
        </RigidBody>
      )}
    </>
  );
}

/** Trees closer than this to the player use the 3D models; the rest stay leaf-card trees. */
const NEAR = 160;
/** Re-split near / far when the player has moved this far (metres) since the last split. */
const RESPLIT = 10;

function SpeciesMesh({
  list,
  trunk,
  crown,
  bark,
  leaves,
  species,
  variants,
}: {
  list: TreeInst[];
  trunk: BufferGeometry;
  crown: BufferGeometry;
  bark: MeshStandardMaterial;
  leaves: MeshStandardMaterial;
  species: Species;
  variants: TreeModel[] | null;
}) {
  const trunks = useRef<InstancedMesh>(null);
  const crowns = useRef<InstancedMesh>(null);
  /** [variant][part] instanced meshes for the model trees. */
  const parts = useRef<(InstancedMesh | null)[][]>([]);
  const last = useRef<Vector3 | null>(null);

  // Per-tree transforms and tints, computed once.
  const inst = useMemo(() => {
    const q = new Quaternion();
    const s = new Vector3();
    const p = new Vector3();
    const up = new Vector3(0, 1, 0);
    return list.map((t) => {
      q.setFromAxisAngle(up, hash01(t.i, 3) * Math.PI * 2);
      p.set(t.p[0], groundY(t.p[0], t.p[1]) - 0.2, t.p[1]);
      const card = new Matrix4().compose(p, q, s.set(t.w, t.h, t.w));
      // Models keep their own crown shape: same height, a little width variety.
      const j = 0.85 + hash01(t.i, 2) * 0.3;
      const model = new Matrix4().compose(p, q, s.set(t.h * j, t.h, t.h * j));
      // Leaf tint variety: a little lighter/darker/yellower per tree.
      const v = 0.82 + hash01(t.i, 4) * 0.3;
      const warm = species === 'broad' && hash01(t.i, 5) < 0.1 ? 1.15 : 1;
      const tint = new Color().setRGB(v * warm, v, v * (warm > 1 ? 0.75 : 1));
      const variant = Math.floor(hash01(t.i, 6) * 1000);
      return { card, model, tint, variant };
    });
  }, [list, species]);

  const split = (focus: Vector3 | null) => {
    const near: number[][] = (variants ?? []).map(() => []);
    let far = 0;
    const tc = trunks.current;
    const cc = crowns.current;
    list.forEach((t, k) => {
      const it = inst[k]!;
      const isNear = !!variants && !!focus && (t.p[0] - focus.x) ** 2 + (t.p[1] - focus.z) ** 2 < NEAR * NEAR;
      if (isNear) {
        near[it.variant % variants!.length]!.push(k);
        return;
      }
      tc?.setMatrixAt(far, it.card);
      cc?.setMatrixAt(far, it.card);
      cc?.setColorAt(far, it.tint);
      far++;
    });
    for (const mesh of [tc, cc]) {
      if (!mesh) continue;
      mesh.count = far;
      // An empty instanced mesh still costs a draw call (and a shadow one): hide it.
      mesh.visible = far > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
    variants?.forEach((model, v) => {
      model.parts.forEach((part, pi) => {
        const mesh = parts.current[v]?.[pi];
        if (!mesh) return;
        near[v]!.forEach((k, n) => {
          mesh.setMatrixAt(n, inst[k]!.model);
          if (part.leaf) mesh.setColorAt(n, inst[k]!.tint);
        });
        mesh.count = near[v]!.length;
        mesh.visible = mesh.count > 0;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
      });
    });
  };

  // Everything as cards until the models load (and whenever they change).
  useEffect(() => {
    last.current = null;
    split(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inst, variants]);

  useFrame(() => {
    if (!variants) return;
    const f = runtime.focus;
    if (last.current && (last.current.x - f.x) ** 2 + (last.current.z - f.z) ** 2 < RESPLIT * RESPLIT) return;
    last.current = (last.current ?? new Vector3()).copy(f);
    split(f);
  });

  return (
    <>
      <instancedMesh ref={trunks} args={[trunk, bark, list.length]} castShadow receiveShadow />
      <instancedMesh ref={crowns} args={[crown, leaves, list.length]} castShadow receiveShadow />
      {variants?.map((model, v) =>
        model.parts.map((part, pi) => (
          <instancedMesh
            key={`${v}-${pi}`}
            ref={(m) => {
              (parts.current[v] ??= [])[pi] = m;
            }}
            args={[part.geometry, part.material, list.length]}
            castShadow
            receiveShadow
          />
        )),
      )}
    </>
  );
}
