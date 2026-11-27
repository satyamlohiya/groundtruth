'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { RigidBody, TrimeshCollider } from '@react-three/rapier';
import {
  Box3,
  BufferAttribute,
  Color,
  DoubleSide,
  Matrix4,
  MeshStandardMaterial,
  Vector3,
  type BufferGeometry,
  type Mesh,
  type Object3D,
} from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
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
  /**
   * Real width (model x) and depth (model z) in metres, before rotation. Stretches the model to
   * them independently of `height` (photo scans are often out of proportion). Default: uniform scale.
   */
  size?: { width?: number; depth?: number };
  /**
   * Levels a model whose base isn't flat: degrees about model x, then z, applied before it is
   * measured. Written by `pnpm landmarks` (tools/landmarks/place.ts), like lat/lon/rotation/size.
   */
  tilt?: { x: number; z: number };
  /** Input for `pnpm landmarks` (the OSM outline to fit onto); not used by the game. */
  place?: { osm: string; faces?: string | number; front?: string; base?: number; margin?: number; level?: boolean };
  /**
   * Replace the model's materials (for untextured scans): one stone colour, an optional different
   * colour for everything above a fraction of the height (statues on top), and smoothed normals to
   * hide scan noise.
   */
  look?: {
    color: string;
    roughness?: number;
    top?: { above: number; color: string; metalness?: number };
  };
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

/** Hide zones of the manifest's landmarks, in local metres around `center`. */
export function zonesFor(entries: LandmarkEntry[], center: LatLon): HideZone[] {
  const proj = new Projection(center);
  return entries
    .map((e) => {
      const [x, z] = proj.toLocal(e.lat, e.lon);
      const poly = e.hide?.footprint?.map(([lat, lon]) => proj.toLocal(lat, lon));
      return { x, z, r: e.hide?.radius ?? 0, poly: poly && poly.length >= 3 ? poly : undefined };
    })
    .filter((z) => z.r > 0 || z.poly);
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
    set({ landmarkZones: zonesFor(entries, world.center) });
  }, [entries, world.center, set]);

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

const LandmarkModel = memo(function LandmarkModel({
  entry,
  at,
}: {
  entry: LandmarkEntry;
  at: Vec2;
}) {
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
    // Same order as tools/landmarks/fit.ts applyTilt (Euler XYZ, y = 0).
    if (entry.tilt) body.rotation.set((entry.tilt.x * Math.PI) / 180, 0, (entry.tilt.z * Math.PI) / 180);
    body.updateMatrixWorld(true);
    const box = new Box3().setFromObject(body, true);
    const size = new Vector3();
    box.getSize(size);
    const sy = entry.height / Math.max(size.y, 1e-3);
    const scale = new Vector3(
      entry.size?.width ? entry.size.width / Math.max(size.x, 1e-3) : sy,
      sy,
      entry.size?.depth ? entry.size.depth / Math.max(size.z, 1e-3) : sy,
    );
    const centre = new Vector3();
    box.getCenter(centre);
    // Centre on the anchor, base on the ground (converted models already are, but be forgiving).
    body.position.set(-centre.x, -box.min.y, -centre.z);
    body.updateMatrixWorld(true);
    const look = entry.look ? lookMaterial(entry.look) : null;
    body.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.receiveShadow = true;
      if (look && entry.look) {
        m.geometry = paintGeometry(m.geometry, m, box, entry.look);
        m.material = look;
      }
    });
    return { body, scale };
  }, [gltf, entry]);

  const yaw = (-(entry.rotation ?? 0) * Math.PI) / 180;

  const collider = useMemo(() => {
    if (!placed || entry.collider === 'none') return null;
    // Model -> landmark root transform (scale, yaw), so the collider matches what's drawn.
    const root = new Matrix4()
      .makeRotationY(yaw)
      .multiply(new Matrix4().makeScale(placed.scale.x, placed.scale.y, placed.scale.z));
    placed.body.updateMatrixWorld(true);
    if (entry.collider === 'box') {
      const b = new Box3().setFromObject(placed.body).applyMatrix4(root);
      const v = [
        [b.min.x, b.min.y, b.min.z],
        [b.max.x, b.min.y, b.min.z],
        [b.max.x, b.min.y, b.max.z],
        [b.min.x, b.min.y, b.max.z],
        [b.min.x, b.max.y, b.min.z],
        [b.max.x, b.max.y, b.min.z],
        [b.max.x, b.max.y, b.max.z],
        [b.min.x, b.max.y, b.max.z],
      ].flat();
      const idx = [
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3,
        0, 4, 3, 4, 7,
      ];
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
    return verts.length
      ? { vertices: new Float32Array(verts), indices: new Uint32Array(idx) }
      : null;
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

const lookMaterials = new Map<string, MeshStandardMaterial>();
/** Shared material for a `look`: colours come from the vertex colours painted below. */
function lookMaterial(look: NonNullable<LandmarkEntry['look']>) {
  const key = JSON.stringify(look);
  let m = lookMaterials.get(key);
  if (!m) {
    m = new MeshStandardMaterial({
      vertexColors: true,
      roughness: look.roughness ?? 0.85,
      metalness: 0,
      // Scans have holes and flipped bits: draw both sides so they don't show through.
      side: DoubleSide,
    });
    lookMaterials.set(key, m);
  }
  return m;
}

const tmpV = new Vector3();
/**
 * Smooth the scan (merge vertices, recompute normals: hides decimation noise) and paint vertex
 * colours: stone, a little variation, and the `top` colour above its height fraction.
 */
function paintGeometry(
  src: BufferGeometry,
  mesh: Mesh,
  box: Box3,
  look: NonNullable<LandmarkEntry['look']>,
) {
  let g = src.clone();
  for (const name of Object.keys(g.attributes)) if (name !== 'position') g.deleteAttribute(name);
  g = mergeVertices(g, 1e-4);
  g.computeVertexNormals();
  const pos = g.getAttribute('position');
  const colors = new Float32Array(pos.count * 3);
  const stone = new Color(look.color);
  const top = look.top ? new Color(look.top.color) : null;
  const h = Math.max(box.max.y - box.min.y, 1e-3);
  const c = new Color();
  for (let i = 0; i < pos.count; i++) {
    tmpV.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    const f = (tmpV.y - box.min.y) / h;
    const isTop = top && f > look.top!.above;
    c.copy(isTop ? top : stone);
    // Weathering: slightly darker near the ground and a fine random mottle.
    const shade = (isTop ? 1 : 0.86 + Math.min(1, f * 4) * 0.14) * (0.94 + Math.random() * 0.06);
    colors[i * 3] = c.r * shade;
    colors[i * 3 + 1] = c.g * shade;
    colors[i * 3 + 2] = c.b * shade;
  }
  g.setAttribute('color', new BufferAttribute(colors, 3));
  return g;
}

export type { LatLon };
