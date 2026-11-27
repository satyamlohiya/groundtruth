'use client';

import { useEffect, useMemo, useState } from 'react';
import { Box3, Color, MeshStandardMaterial, type Material, type Mesh, type Object3D } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BASE } from '@/lib/site';
import { trackedGltf } from '../load-progress';
import { CAR } from './models';
import type { CarModel } from '../store';

/**
 * Realistic car bodies: Sketchfab models converted by tools/models (Blender) into
 * public/models/cars/*.glb (one merged mesh each, ~25k triangles, front facing +x, wheels
 * included). Credits and licences: apps/web/public/models/CREDITS.md.
 */
export const CAR_FILES: Record<CarModel | 'police', string[]> = {
  sedan: ['sedan-camry-2019', 'sedan-camry-2025', 'sedan-kiri-86', 'sedan-bmw-e30'],
  hatch: ['hatch-milano-95', 'hatch-lasley-67', 'hatch-fiat-punto'],
  sport: ['sport-ferrari-f355', 'sport-libeccio-91'],
  van: ['van-pickup-c10', 'van-hiace-ambulance'],
  taxi: ['taxi-canyon-75', 'sedan-camry-2019'],
  police: ['police-bmw-m6', 'police-ferrari-f40'],
};
const ALL = [...new Set(Object.values(CAR_FILES).flat())];

/** Body paint (recoloured per car); everything else (chrome, glass, tyres, lights) is kept. */
const PAINT = /carpaint|carcolor|^paint$|paint_mat|bodymat/i;

let cache: Promise<Record<string, GLTF>> | null = null;
/** Set once loading finished, so cars mounted later render the real body on their first frame. */
let loaded: Record<string, GLTF> | null = null;
export function loadCars(): Promise<Record<string, GLTF>> {
  cache ??= (async () => {
    const loader = new GLTFLoader();
    const out: Record<string, GLTF> = {};
    await Promise.all(
      ALL.map(async (f) => {
        try {
          out[f] = await trackedGltf(loader, `${BASE}/models/cars/${f}.glb`);
        } catch {
          // Missing file: that body just isn't used.
        }
      }),
    );
    loaded = Object.keys(out).length ? out : null;
    return out;
  })();
  return cache;
}

/** Loaded car models, or null while loading / when none exist (procedural bodies are used). */
export function useCarModels(): Record<string, GLTF> | null {
  const [models, setModels] = useState<Record<string, GLTF> | null>(() => loaded);
  useEffect(() => {
    let alive = true;
    loadCars().then((m) => alive && setModels(Object.keys(m).length ? m : null));
    return () => {
      alive = false;
    };
  }, []);
  return models;
}

const paintCache = new Map<string, MeshStandardMaterial>();
function repaint(base: Material, color: string): Material {
  const key = `${base.uuid}:${color}`;
  let m = paintCache.get(key);
  if (!m) {
    m = (base as MeshStandardMaterial).clone();
    m.color = new Color(color);
    // Car paint: glossy clear coat look.
    m.roughness = Math.min(m.roughness ?? 0.4, 0.35);
    m.metalness = Math.max(m.metalness ?? 0, 0.35);
    paintCache.set(key, m);
  }
  return m;
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * A car body for (model, colour): cloned scene sharing geometry, paint recoloured, positioned so
 * its wheels sit on the ground in the game's chassis frame (origin = chassis centre).
 */
export function useCarBody(models: Record<string, GLTF> | null, model: CarModel | 'police', color: string, rideHeight: number) {
  return useMemo(() => {
    if (!models) return null;
    const files = CAR_FILES[model].filter((f) => models[f]);
    const file = files[hash(color + model) % Math.max(1, files.length)];
    const gltf = file ? models[file] : undefined;
    if (!gltf) return null;
    const body: Object3D = gltf.scene.clone(true);
    const paintColor = model === 'taxi' ? '#f2c12e' : color;
    body.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (model === 'police') return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      // Plain paint gets the car's colour; textured paint is a livery (ambulance, taxi decals): keep it.
      const next = mats.map((m) => (PAINT.test(m.name) && !(m as MeshStandardMaterial).map ? repaint(m, paintColor) : m));
      mesh.material = Array.isArray(mesh.material) ? next : next[0]!;
    });
    // Converted models sit on y = 0 with their length along x; centre them on the chassis.
    const box = new Box3().setFromObject(body);
    const scale = (CAR.halfLength * 2) / Math.max(box.max.x - box.min.x, 0.1);
    return { body, scale, offsetY: -rideHeight - box.min.y * scale };
  }, [models, model, color, rideHeight]);
}
