'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { RigidBody, TrimeshCollider } from '@react-three/rapier';
import { Box3, Euler, InstancedMesh, Matrix4, Quaternion, Vector3, type BufferGeometry, type Material, type Mesh } from 'three';
import { hash01, polylineLength, sampleAt, type Vec2, type World } from '@groundtruth/osm';
import { CAR_FILES, paintColourOf, useCarModels } from '../entities/car-models';
import type { CarModel } from '../store';
import { runtime } from '../runtime';
import { useGame } from '../store';
import { groundY } from '../terrain';
import { mergedColliders } from './colliders';

/**
 * Cars parked along the kerbs: real streets are lined with them, and empty kerbs are what make a
 * city look like a demo. Static (instanced car models + one merged collider for the ones near you);
 * placed deterministically per road: slots every ~6 m in a parking strip at the kerb, gaps at
 * random, none near junctions or on bridges. Traffic keeps out of the strip (see traffic laneOffset).
 */

const SLOT = 6.2;
const KERB_IN = 1.15; // car centre this far in from the kerb
const JUNCTION_CLEAR = 13;
const DRAW = 140; // m around the player
const MAX = 220;
const REFRESH = 10;
const PARK_KINDS = new Set(['residential', 'tertiary', 'secondary', 'primary']);

interface Spot {
  p: Vec2;
  yaw: number;
  file: number; // index into FILES
}

// No vans / pickups parked at the kerb (they looked like a jeep waiting where you start); they still
// drive around in traffic.
const FILES = [...new Set(Object.entries(CAR_FILES).filter(([k]) => k !== 'police' && k !== 'van').flatMap(([, v]) => v))];
/** The car class a model file belongs to (for the drivable car it becomes). */
const classOf = (file: string) => (Object.entries(CAR_FILES).find(([k, v]) => k !== 'police' && v.includes(file))?.[0] ?? 'sedan') as CarModel;
const spotKey = (p: Vec2) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`;

/** Which kerbs of a road get parking: none on narrow roads, one side on mid-width ones. */
export function parkingSides(r: { kind: string; width: number; oneway: boolean; sidewalk: boolean; drivable: boolean; bridge: boolean }): number[] {
  if (!r.drivable || !r.sidewalk || r.bridge || !PARK_KINDS.has(r.kind)) return [];
  if (r.kind === 'primary' && r.width < 14) return [];
  if (r.oneway) return r.width >= 9 ? [1, -1] : r.width >= 6.5 ? [-1] : [];
  return r.width >= 10 ? [1, -1] : [];
}

function layout(world: World): Spot[] {
  const junctions = world.graph.nodes.filter((n) => n.out.length >= 3).map((n) => n.p);
  const grid = new Map<string, Vec2[]>();
  for (const j of junctions) {
    const k = `${Math.floor(j[0] / 30)},${Math.floor(j[1] / 30)}`;
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(j);
  }
  const nearJunction = (p: Vec2) => {
    const gx = Math.floor(p[0] / 30);
    const gz = Math.floor(p[1] / 30);
    for (let x = gx - 1; x <= gx + 1; x++) for (let z = gz - 1; z <= gz + 1; z++) for (const j of grid.get(`${x},${z}`) ?? []) if (Math.hypot(j[0] - p[0], j[1] - p[1]) < JUNCTION_CLEAR) return true;
    return false;
  };
  // Other carriageways: a parking slot must not sit on (or right next to) another road, e.g. a
  // narrow lane mapped alongside a wide street.
  const roadGrid = new Map<string, { a: Vec2; b: Vec2; hw: number; id: number }[]>();
  for (const r of world.roads) {
    if (!r.drivable) continue;
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1]!;
      const b = r.points[i]!;
      const seg = { a, b, hw: r.width / 2, id: r.id };
      const x0 = Math.floor(Math.min(a[0], b[0]) / 30);
      const x1 = Math.floor(Math.max(a[0], b[0]) / 30);
      const z0 = Math.floor(Math.min(a[1], b[1]) / 30);
      const z1 = Math.floor(Math.max(a[1], b[1]) / 30);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) (roadGrid.get(`${x},${z}`) ?? roadGrid.set(`${x},${z}`, []).get(`${x},${z}`)!).push(seg);
    }
  }
  const onOtherRoad = (p: Vec2, own: number) => {
    for (const sg of roadGrid.get(`${Math.floor(p[0] / 30)},${Math.floor(p[1] / 30)}`) ?? []) {
      if (sg.id === own) continue;
      const dx = sg.b[0] - sg.a[0];
      const dz = sg.b[1] - sg.a[1];
      const l2 = dx * dx + dz * dz || 1;
      const u = Math.max(0, Math.min(1, ((p[0] - sg.a[0]) * dx + (p[1] - sg.a[1]) * dz) / l2));
      if (Math.hypot(sg.a[0] + dx * u - p[0], sg.a[1] + dz * u - p[1]) < sg.hw + 1.4) return true;
    }
    return false;
  };
  const out: Spot[] = [];
  for (const r of world.roads) {
    const sides = parkingSides(r);
    if (!sides.length) continue;
    // Not every street has parking.
    if (hash01(Math.abs(r.id) % 100000, 41) > 0.7) continue;
    const len = polylineLength(r.points);
    if (len < 25) continue;
    const off = r.width / 2 - KERB_IN;
    const seed = Math.abs(r.id) % 100000;
    for (const side of sides) {
      let i = 0;
      for (let d = 9 + hash01(seed, side + 7) * 4; d < len - 9; d += SLOT, i++) {
        // About a third of slots taken.
        if (hash01(seed * 13 + i * 3 + side, 31) < 0.62) continue;
        const s = sampleAt(r.points, d);
        // Right of travel = (-dz, dx); side +1 = right kerb.
        const p: Vec2 = [s.p[0] - s.dir[1] * off * side, s.p[1] + s.dir[0] * off * side];
        if (nearJunction(p) || onOtherRoad(p, r.id)) continue;
        // Facing the way traffic on that side drives (both kerbs face forward on one-way roads).
        const forward = r.oneway || side > 0;
        const dir: Vec2 = forward ? s.dir : [-s.dir[0], -s.dir[1]];
        const yaw = Math.atan2(-dir[1], dir[0]) + (hash01(seed + i, side + 11) - 0.5) * 0.04;
        out.push({ p, yaw, file: Math.floor(hash01(seed * 7 + i * 5 + side, 37) * FILES.length) });
      }
    }
  }
  return out;
}

interface Part {
  file: number;
  geometry: BufferGeometry;
  material: Material | Material[];
  /** Model-local transform (mesh in its scene), then scale + lift so the wheels sit on y = 0. */
  local: Matrix4;
}

const m4 = new Matrix4();
const q = new Quaternion();
const e = new Euler();
const v = new Vector3();
const one = new Vector3(1, 1, 1);

export function ParkedCars({ world }: { world: World }) {
  const models = useCarModels();
  // Not where a drivable car or bike was spawned (it would start inside a parked one). Selected as
  // a string so the selector's result is stable between renders.
  const takenKey = useGame((st) => [...st.vehicles.map((x) => x.p), ...st.bikes.map((x) => x.p)].map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(';'));
  const parkedTaken = useGame((st) => st.parkedTaken.join(';'));
  const spots = useMemo(() => {
    const taken = takenKey ? takenKey.split(';').map((t) => t.split(',').map(Number) as Vec2) : [];
    const gone = new Set(parkedTaken ? parkedTaken.split(';') : []);
    return layout(world).filter((s) => !gone.has(spotKey(s.p)) && !taken.some((t) => Math.hypot(t[0] - s.p[0], t[1] - s.p[1]) < 6));
  }, [world, takenKey, parkedTaken]);
  const paint = useMemo(() => FILES.map((f) => (models?.[f] ? paintColourOf(models[f]!) : '#9aa0a6')), [models]);
  const parts = useMemo(() => {
    if (!models) return [];
    const out: Part[] = [];
    FILES.forEach((f, fi) => {
      const gltf = models[f];
      if (!gltf) return;
      gltf.scene.updateMatrixWorld(true);
      const box = new Box3().setFromObject(gltf.scene);
      const scale = 4.4 / Math.max(box.max.x - box.min.x, 0.1);
      const lift = new Matrix4().compose(new Vector3(0, -box.min.y * scale, 0), q.identity(), new Vector3(scale, scale, scale));
      gltf.scene.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        out.push({ file: fi, geometry: mesh.geometry, material: mesh.material, local: lift.clone().multiply(mesh.matrixWorld) });
      });
    });
    return out;
  }, [models]);

  // The parked cars near the player (re-picked every REFRESH m).
  const [picked, setNear] = useState<Spot[]>([]);
  // Drop a car the moment it's taken (or a drivable car/bike spawns on it), not at the next
  // re-pick: its collider lingering for a frame or two launched the car you just got into.
  const near = useMemo(() => {
    const live = new Set(spots.map((s) => spotKey(s.p)));
    return picked.filter((s) => live.has(spotKey(s.p)));
  }, [picked, spots]);
  const last = useRef({ x: Infinity, z: Infinity, n: -1 });
  useFrame(() => {
    const f = runtime.focus;
    if (Math.hypot(f.x - last.current.x, f.z - last.current.z) < REFRESH && last.current.n === spots.length) return;
    last.current = { x: f.x, z: f.z, n: spots.length };
    const list = spots
      .map((s) => ({ s, d: (s.p[0] - f.x) ** 2 + (s.p[1] - f.z) ** 2 }))
      .filter((x) => x.d < DRAW * DRAW)
      .sort((a, b) => a.d - b.d)
      .slice(0, MAX)
      .map((x) => x.s);
    setNear(list);
  });

  // Near ones are enterable (F, see entities/player.tsx nearestCar).
  useEffect(() => {
    runtime.parked = near.map((s) => ({ key: spotKey(s.p), p: s.p, yaw: s.yaw, file: FILES[s.file]!, color: paint[s.file]!, model: classOf(FILES[s.file]!) }));
    return () => {
      runtime.parked = [];
    };
  }, [near, paint]);

  const colliders = useMemo(
    () => mergedColliders([], near.map((s) => ({ x: s.p[0], z: s.p[1], hx: 2.15, hy: 0.72, hz: 0.9, yaw: s.yaw, y: groundY(s.p[0], s.p[1]) }))),
    [near],
  );

  if (!parts.length) return null;
  return (
    <>
      {parts.map((part, i) => (
        <PartInstances key={i} part={part} spots={near} />
      ))}
      {colliders && (
        <RigidBody type="fixed" colliders={false}>
          <TrimeshCollider key={near.length ? `${near[0]!.p[0].toFixed(1)}:${near.length}` : 'none'} args={[colliders.vertices, colliders.indices]} />
        </RigidBody>
      )}
    </>
  );
}

function PartInstances({ part, spots }: { part: Part; spots: Spot[] }) {
  const ref = useRef<InstancedMesh>(null);
  const mine = useMemo(() => spots.filter((s) => s.file === part.file), [spots, part.file]);
  useEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    mine.forEach((s, i) => {
      m4.compose(v.set(s.p[0], groundY(s.p[0], s.p[1]), s.p[1]), q.setFromEuler(e.set(0, s.yaw, 0)), one).multiply(part.local);
      mesh.setMatrixAt(i, m4);
    });
    mesh.count = mine.length;
    mesh.visible = mesh.count > 0;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [mine, part]);
  return <instancedMesh ref={ref} args={[part.geometry, part.material, MAX]} castShadow receiveShadow frustumCulled={false} />;
}
