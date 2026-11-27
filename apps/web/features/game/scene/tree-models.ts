import { useEffect, useState } from 'react';
import { DoubleSide, type BufferGeometry, type Material, type Mesh, type MeshStandardMaterial } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BASE } from '@/lib/site';
import { trackedGltf } from '../load-progress';

/**
 * Tree models: Sketchfab models converted by tools/models (Blender) into public/models/trees/*.glb,
 * unit height (scaled per tree), origin at the foot of the trunk. Credits: public/models/CREDITS.md.
 * Used for trees near the player only; distant trees stay cheap leaf-card trees.
 */
export const TREE_FILES = {
  broad: ['broad-leaf', 'broad-oak'],
  pine: ['pine'],
  palm: ['palm'],
} as const;
export type TreeSpecies = keyof typeof TREE_FILES;

export interface TreeModel {
  /** One entry per primitive; `leaf` parts are alpha-cut, double sided, sway in the wind and get tinted. */
  parts: { geometry: BufferGeometry; material: Material; leaf: boolean }[];
}

let cache: Promise<Partial<Record<TreeSpecies, TreeModel[]>>> | null = null;
let loaded: Partial<Record<TreeSpecies, TreeModel[]>> | null = null;

/** Blended leaf textures sort badly and don't cast shadows: draw them as alpha-tested cut-outs instead. */
function leafify(src: Material, addWind: (m: MeshStandardMaterial) => MeshStandardMaterial): Material {
  const m = (src as MeshStandardMaterial).clone();
  m.transparent = false;
  m.depthWrite = true;
  m.alphaTest = 0.5;
  m.side = DoubleSide;
  m.roughness = 0.85;
  m.metalness = 0;
  return addWind(m);
}

export function loadTreeModels(addWind: (m: MeshStandardMaterial) => MeshStandardMaterial) {
  cache ??= (async () => {
    const loader = new GLTFLoader();
    const out: Partial<Record<TreeSpecies, TreeModel[]>> = {};
    for (const species of Object.keys(TREE_FILES) as TreeSpecies[]) {
      const loaded = await Promise.all(
        TREE_FILES[species].map(async (file): Promise<TreeModel | null> => {
          try {
            const gltf = await trackedGltf(loader, `${BASE}/models/trees/${file}.glb`);
            gltf.scene.updateMatrixWorld(true);
            const parts: TreeModel['parts'] = [];
            gltf.scene.traverse((o) => {
              const mesh = o as Mesh;
              if (!mesh.isMesh) return;
              const material = Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material;
              const leaf = material.transparent || material.alphaTest > 0;
              parts.push({ geometry: mesh.geometry.clone().applyMatrix4(mesh.matrixWorld), material: leaf ? leafify(material, addWind) : material, leaf });
            });
            return parts.length ? { parts } : null;
          } catch {
            return null; // Missing file: card trees are used.
          }
        }),
      );
      const ok = loaded.filter((m): m is TreeModel => !!m);
      if (ok.length) out[species] = ok;
    }
    loaded = out;
    return out;
  })();
  return cache;
}

/** Loaded tree models per species, or null while loading. */
export function useTreeModels(addWind: (m: MeshStandardMaterial) => MeshStandardMaterial) {
  const [models, setModels] = useState<Partial<Record<TreeSpecies, TreeModel[]>> | null>(() => loaded);
  useEffect(() => {
    let alive = true;
    loadTreeModels(addWind).then((m) => alive && setModels(m));
    return () => {
      alive = false;
    };
  }, [addWind]);
  return models;
}
