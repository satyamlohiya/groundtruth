'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { RigidBody, TrimeshCollider } from '@react-three/rapier';
import { Box3, Matrix4, Vector3, type BufferGeometry, type Mesh, type Object3D } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { pointInRing, Projection, type LatLon, type Vec2, type World } from '@groundtruth/osm';
import { BASE } from '@/lib/site';
import { runtime } from '../runtime';
import { useGame } from '../store';
import { groundY } from '../terrain';

/**
 * Landmark packs: hand-made / community 3D models of famous places (Eiffel Tower, Taj Mahal...)
 * that replace the generated OpenStreetMap buildings there. Listed in
 * public/landmarks/landmarks.json; how to add one: docs/landmarks.md.
 */
export interface LandmarkEntry {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Real height in metres: the model is scaled to it. */
  height: number;
  /** Degrees, turns the model clockwise as seen from above. */
  rotation?: number;
  /** Model file in public/landmarks/. */
  model: string;
  /** Where generated buildings/trees are removed: a radius in metres, and/or a footprint polygon. */
  hide?: { radius?: number; footprint?: [lat: number, lon: number][] };
  /** Physics: the model's own mesh (default), its bounding box, or nothing. */
  collider?: 'mesh' | 'box' | 'none';
  credit: { title: string; author: string; url?: string; license: string };
}

/** A region where landmark models replace generated content (local metres). */
export interface HideZone {
  x: number;
  z: number;
  r: number;
  poly?: Vec2[];
}

export function inZone(p: Vec2, zones: HideZone[]): boolean {
  for (const z of zones) {
    if (z.poly ? pointInRing(p, z.poly) : Math.hypot(p[0] - z.x, p[1] - z.z) < z.r) return true;
  }
  return false;
}

const LOAD_WITHIN = 2500;

let manifest: Promise<LandmarkEntry[]> | null = null;
export function loadManifest(): Promise<LandmarkEntry[]> {
  manifest ??= fetch(`${BASE}/landmarks/landmarks.json`)
    .then((r) => (r.ok ? (r.json() as Promise<{ landmarks: LandmarkEntry[] }>) : { landmarks: [] }))
    .then((j) => j.landmarks ?? [])
    .catch(() => []);
  return manifest;
}

const models = new Map<string, Promise<GLTF>>();
function loadModel(file: string) {
  let p = models.get(file);
  if (!p) models.set(file, (p = new GLTFLoader().loadAsync(`${BASE}/landmarks/${file}`)));
  return p;
}

/** All landmarks near the player; also publishes their hide zones to the store. */
export function Landmarks({ world }: { world: World }) {
  const [entries, setEntries] = useState<LandmarkEntry[]>([]);
  const [near, setNear] = useState<string[]>([]);
  const proj = useMemo(() => new Projection(world.center), [world.center]);
  const set = useGame((s) => s.set);

  useEffect(() => {
    let alive = true;
    loadManifest().then((list) => alive && setEntries(list));
    return () => {
      alive = false;
    };
  }, []);

  // Hide zones for every landmark in the manifest (cheap), so buildings never pop in under them.
  useEffect(() => {
    const zones: HideZone[] = entries.map((e) => {
      const [x, z] = proj.toLocal(e.lat, e.lon);
      const poly = e.hide?.footprint?.map(([lat, lon]) => proj.toLocal(lat, lon));
      return { x, z, r: e.hide?.radius ?? 0, poly: poly && poly.length >= 3 ? poly : undefined };
    });
    set({ landmarkZones: zones.filter((z) => z.r > 0 || z.poly) });
  }, [entries, proj, set]);

  const last = useRef(0);
  useFrame(() => {
    const now = performance.now();
    if (now - last.current < 1000 || entries.length === 0) return;
    last.current = now;
    const ids = entries
      .filter((e) => {
        const [x, z] = proj.toLocal(e.lat, e.lon);
        return Math.hypot(x - runtime.focus.x, z - runtime.focus.z) < LOAD_WITHIN;
      })
      .map((e) => e.id);
    if (ids.join() !== near.join()) setNear(ids);
  });

  return (
    <>
      {entries
        .filter((e) => near.includes(e.id))
        .map((e) => (
          <LandmarkModel key={e.id} entry={e} at={proj.toLocal(e.lat, e.lon)} />
        ))}
    </>
  );
}

const LandmarkModel = memo(function LandmarkModel({ entry, at }: { entry: LandmarkEntry; at: Vec2 }) {
  const [gltf, setGltf] = useState<GLTF | null>(null);
  useEffect(() => {
    let alive = true;
    loadModel(entry.model)
      .then((g) => alive && setGltf(g))
      .catch(() => console.warn(`landmark ${entry.id}: could not load ${entry.model}`));
    return () => {
      alive = false;
    };
  }, [entry]);

  const placed = useMemo(() => {
    if (!gltf) return null;
    const body: Object3D = gltf.scene.clone(true);
    const box = new Box3().setFromObject(body);
    const size = new Vector3();
    box.getSize(size);
    const scale = entry.height / Math.max(size.y, 1e-3);
    const centre = new Vector3();
    box.getCenter(centre);
    // Centre on the anchor, base on the ground (converted models already are, but be forgiving).
    body.position.set(-centre.x, -box.min.y, -centre.z);
    body.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
      }
    });
    return { body, scale };
  }, [gltf, entry]);

  const yaw = (-(entry.rotation ?? 0) * Math.PI) / 180;

  const collider = useMemo(() => {
    if (!placed || entry.collider === 'none') return null;
    // Model -> landmark root transform (scale, yaw), so the collider matches what's drawn.
    const root = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeScale(placed.scale, placed.scale, placed.scale));
    placed.body.updateMatrixWorld(true);
    if (entry.collider === 'box') {
      const b = new Box3().setFromObject(placed.body).applyMatrix4(root);
      const v = [
        [b.min.x, b.min.y, b.min.z], [b.max.x, b.min.y, b.min.z], [b.max.x, b.min.y, b.max.z], [b.min.x, b.min.y, b.max.z],
        [b.min.x, b.max.y, b.min.z], [b.max.x, b.max.y, b.min.z], [b.max.x, b.max.y, b.max.z], [b.min.x, b.max.y, b.max.z],
      ].flat();
      const idx = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
      return { vertices: new Float32Array(v), indices: new Uint32Array(idx) };
    }
    const verts: number[] = [];
    const idx: number[] = [];
    const v = new Vector3();
    const m = new Matrix4();
    placed.body.traverse((o) => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      const g = mesh.geometry as BufferGeometry;
      const pos = g.getAttribute('position');
      if (!pos) return;
      m.multiplyMatrices(root, mesh.matrixWorld);
      const base = verts.length / 3;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m);
        verts.push(v.x, v.y, v.z);
      }
      const index = g.getIndex();
      if (index) for (let i = 0; i < index.count; i++) idx.push(base + index.getX(i));
      else for (let i = 0; i < pos.count; i++) idx.push(base + i);
    });
    return verts.length ? { vertices: new Float32Array(verts), indices: new Uint32Array(idx) } : null;
  }, [placed, entry, yaw]);

  if (!placed) return null;
  return (
    <group position={[at[0], groundY(at[0], at[1]), at[1]]}>
      <group rotation-y={yaw} scale={placed.scale}>
        <primitive object={placed.body} />
      </group>
      {collider && (
        <RigidBody type="fixed" colliders={false}>
          <TrimeshCollider args={[collider.vertices, collider.indices]} />
        </RigidBody>
      )}
    </group>
  );
});

export type { LatLon };
