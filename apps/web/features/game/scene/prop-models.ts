import { useEffect, useState } from 'react';
import { Box3, Vector3, type BufferGeometry, type Material, type Mesh } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BASE } from '@/lib/site';
import { trackedGltf } from '../load-progress';

/**
 * Street furniture models: Sketchfab models converted by tools/models (Blender) into
 * public/models/props/<kind>.glb, real size in metres, origin at the foot, facing +x like the
 * procedural props (lamp arm along +x, bench / shelter backs on -x, two-wheelers' long side along x). Credits: public/models/CREDITS.md.
 */
export const PROP_KINDS = [
  'lamp', 'bench', 'bin', 'bin-wood', 'bin-litter', 'bin-post', 'hydrant', 'shelter', 'bicycle',
  'scooter', 'scooter-2', 'motorbike', 'motorbike-2', 'motorbike-3', 'motorbike-4',
  'planter', 'statue', 'fountain',
] as const;
/**
 * Bike models per kind (Honda CB 750 / NR750, Harley Seventy-Two, Kawasaki Z1000; Yamaha Vino,
 * Vespa). Each parked bike picks one by its position, and you ride the one you got on.
 */
export const BIKE_VARIANTS = {
  motorbike: ['motorbike', 'motorbike-2', 'motorbike-3', 'motorbike-4'],
  scooter: ['scooter', 'scooter-2'],
  bicycle: ['bicycle'],
} as const satisfies Record<string, readonly PropKind[]>;
export type BikeVariant = (typeof BIKE_VARIANTS)[keyof typeof BIKE_VARIANTS][number];

/** The model of the bike parked at `p`, among those that loaded (stable for a spot). */
export function bikeVariant(kind: keyof typeof BIKE_VARIANTS, p: readonly [number, number], loaded?: Partial<Record<PropKind, unknown>> | null): BikeVariant {
  const all: readonly BikeVariant[] = BIKE_VARIANTS[kind];
  const list = loaded ? all.filter((v) => loaded[v]) : all;
  const pick = list.length ? list : all;
  const h = Math.abs(Math.floor(p[0] * 7.31) * 73856093 ^ Math.floor(p[1] * 7.31) * 19349663) % 1000;
  return pick[h % pick.length]!;
}
/** Litter-bin designs, mixed per neighbourhood. */
export const BIN_KINDS = ['bin', 'bin-wood', 'bin-litter', 'bin-post'] as const;
export type PropKind = (typeof PROP_KINDS)[number];

export interface PropModel {
  /** One entry per mesh primitive, transform baked into the geometry (prop-local metres). */
  parts: { geometry: BufferGeometry; material: Material }[];
  size: Vector3;
  /** Lamp only: underside of the lamp head (where the light comes from). */
  head?: Vector3;
}

let cache: Promise<Partial<Record<PropKind, PropModel>>> | null = null;

function lampHead(parts: PropModel['parts'], box: Box3): Vector3 {
  // Vertices in the outer end of the arm: their lowest point is the lens.
  const p = new Vector3();
  let minY = Infinity;
  let sx = 0;
  let n = 0;
  for (const { geometry } of parts) {
    const pos = geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i);
      if (p.x < box.max.x - 0.7 || p.y < box.max.y - 1.2) continue;
      minY = Math.min(minY, p.y);
      sx += p.x;
      n++;
    }
  }
  return n ? new Vector3(sx / n, minY, 0) : new Vector3(box.max.x - 0.4, box.max.y - 0.3, 0);
}

/** Set once loading finished (props mounted later skip the procedural stand-ins). */
let loaded: Partial<Record<PropKind, PropModel>> | null = null;

export function loadPropModels() {
  cache ??= (async () => {
    const loader = new GLTFLoader();
    const out: Partial<Record<PropKind, PropModel>> = {};
    await Promise.all(
      PROP_KINDS.map(async (kind) => {
        try {
          const gltf = await trackedGltf(loader, `${BASE}/models/props/${kind}.glb`);
          gltf.scene.updateMatrixWorld(true);
          const parts: PropModel['parts'] = [];
          gltf.scene.traverse((o) => {
            const mesh = o as Mesh;
            if (!mesh.isMesh) return;
            const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
            // glTF primitives load as one mesh per material, so this is a single material.
            const material = Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material;
            parts.push({ geometry, material });
          });
          if (!parts.length) return;
          const box = new Box3();
          for (const { geometry } of parts) {
            geometry.computeBoundingBox();
            box.union(geometry.boundingBox!);
          }
          out[kind] = { parts, size: box.getSize(new Vector3()), head: kind === 'lamp' ? lampHead(parts, box) : undefined };
        } catch {
          // Missing file: the procedural prop is used.
        }
      }),
    );
    loaded = out;
    return out;
  })();
  return cache;
}

/** The loaded models outside React (null while loading). */
export const propModelsLoaded = () => loaded;

/** Loaded prop models, or null while loading (procedural props are drawn meanwhile). */
export function usePropModels() {
  const [models, setModels] = useState<Partial<Record<PropKind, PropModel>> | null>(() => loaded);
  useEffect(() => {
    let alive = true;
    loadPropModels().then((m) => alive && setModels(m));
    return () => {
      alive = false;
    };
  }, []);
  return models;
}
