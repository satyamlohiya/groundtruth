'use client';

import { useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { CuboidCollider, RigidBody, useBeforePhysicsStep, type RapierRigidBody } from '@react-three/rapier';
import { BoxGeometry, Color, Euler, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3, type BufferGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash01, polylineLength, sampleAt, type Vec2, type World } from '@groundtruth/osm';
import { runtime } from '../runtime';
import { useGame } from '../store';
import { groundY } from '../terrain';

/**
 * Trains / trams on the railway lines: rail ways are chained into longer lines; a few trains run
 * back and forth near the player. Carriages are kinematic bodies, so cars can hit them.
 */

const MAX_TRAINS = 4;
const SPAWN_WITHIN = 600;
const DESPAWN = 900;
const CARS = 3;
const CAR_LEN = 14;
const GAP = 1.2;
const SPEED = 11;

interface Line {
  points: Vec2[];
  length: number;
}

/** Join rail polylines that share end nodes into longer lines. */
function railLines(world: World): Line[] {
  const rails = world.roads.filter((r) => r.kind === 'rail' && r.points.length >= 2);
  const used = new Set<number>();
  const byNode = new Map<number, number[]>();
  rails.forEach((r, i) => {
    for (const id of [r.nodes[0]!, r.nodes[r.nodes.length - 1]!]) {
      let l = byNode.get(id);
      if (!l) byNode.set(id, (l = []));
      l.push(i);
    }
  });
  const lines: Line[] = [];
  rails.forEach((r, start) => {
    if (used.has(start)) return;
    used.add(start);
    let pts = r.points.slice();
    let nodes = r.nodes.slice();
    // Extend at both ends while exactly one unused neighbour continues the line.
    for (const atEnd of [true, false]) {
      for (let guard = 0; guard < 200; guard++) {
        const id = atEnd ? nodes[nodes.length - 1]! : nodes[0]!;
        const next = (byNode.get(id) ?? []).filter((i) => !used.has(i));
        if (next.length !== 1) break;
        const o = rails[next[0]!]!;
        used.add(next[0]!);
        // `o` touches the line at node `id`; orient it to continue outward from there.
        const startsHere = o.nodes[0] === id;
        if (atEnd) {
          const op = startsHere ? o.points : o.points.slice().reverse();
          const on = startsHere ? o.nodes : o.nodes.slice().reverse();
          pts = pts.concat(op.slice(1));
          nodes = nodes.concat(on.slice(1));
        } else {
          const op = startsHere ? o.points.slice().reverse() : o.points;
          const on = startsHere ? o.nodes.slice().reverse() : o.nodes;
          pts = op.slice(0, -1).concat(pts);
          nodes = on.slice(0, -1).concat(nodes);
        }
      }
    }
    const length = polylineLength(pts);
    if (length > CARS * (CAR_LEN + GAP) + 40) lines.push({ points: pts, length });
  });
  return lines;
}

interface Train {
  id: number;
  line: Line;
  d: number;
  dir: 1 | -1;
  livery: number;
}

const LIVERY_COLORS = () => LIVERIES.map((l) => ({ body: new Color(l.body), win: new Color(l.band).lerp(new Color('#1c2630'), 0.65) }));
const LIVERIES = [
  { body: '#e9e9e4', band: '#c0392b' },
  { body: '#d7dbe0', band: '#1f4e8c' },
  { body: '#f2c12e', band: '#2c3e50' },
  { body: '#3b6e45', band: '#e9e9e4' },
];

function carGeometries() {
  const body = new BoxGeometry(CAR_LEN, 2.6, 2.7).translate(0, 0.55 + 1.3, 0);
  const windows = new BoxGeometry(CAR_LEN - 1.4, 0.9, 2.74).translate(0, 2.35, 0);
  const roof = mergeGeometries([
    new BoxGeometry(CAR_LEN - 0.2, 0.25, 2.4).translate(0, 3.27, 0),
    new BoxGeometry(2.2, 0.35, 1.2).translate(-CAR_LEN / 4, 3.5, 0),
  ])!;
  const bogies = mergeGeometries([
    new BoxGeometry(2.4, 0.55, 2.2).translate(CAR_LEN / 2 - 2.2, 0.28, 0),
    new BoxGeometry(2.4, 0.55, 2.2).translate(-CAR_LEN / 2 + 2.2, 0.28, 0),
  ])!;
  return { body, windows, roof, bogies };
}

const MAT = {
  body: new MeshStandardMaterial({ color: '#ffffff', roughness: 0.4, metalness: 0.3 }),
  windows: new MeshStandardMaterial({ color: '#1c2630', roughness: 0.1, metalness: 0.5 }),
  roof: new MeshStandardMaterial({ color: '#8d9399', roughness: 0.6, metalness: 0.4 }),
  bogies: new MeshStandardMaterial({ color: '#222222', roughness: 0.8 }),
};

const q = new Quaternion();
const e = new Euler();
const m4 = new Matrix4();
const v3 = new Vector3();
const one = new Vector3(1, 1, 1);

/** Position + yaw of a carriage centre at distance `d` along a line. */
function carPose(line: Line, d: number): { p: Vec2; yaw: number } {
  const a = sampleAt(line.points, Math.max(0, d - CAR_LEN / 2 + 2));
  const b = sampleAt(line.points, Math.min(line.length, d + CAR_LEN / 2 - 2));
  const dx = b.p[0] - a.p[0];
  const dz = b.p[1] - a.p[1];
  return { p: [(a.p[0] + b.p[0]) / 2, (a.p[1] + b.p[1]) / 2], yaw: Math.atan2(-dz, dx) };
}

export function Trains({ world }: { world: World }) {
  const lines = useMemo(() => railLines(world), [world]);
  const geos = useMemo(() => carGeometries(), []);
  const colors = useMemo(() => LIVERY_COLORS(), []);
  const trains = useRef<Train[]>([]);
  const [count, setCount] = useState(0);
  const bodies = useRef<(RapierRigidBody | null)[]>([]);
  const meshes = useRef<Record<string, InstancedMesh | null>>({});
  const nextId = useRef(1);
  const lastCheck = useRef(0);

  // Spawn / despawn trains near the player (cheap check once a second).
  useFrame(() => {
    const now = performance.now();
    if (now - lastCheck.current < 1000) return;
    lastCheck.current = now;
    const f = runtime.focus;
    const near = (l: Line, r: number) => l.points.some((p, i) => i % 4 === 0 && Math.hypot(p[0] - f.x, p[1] - f.z) < r);
    let list = trains.current.filter((t) => near(t.line, DESPAWN));
    const candidates = lines.filter((l) => near(l, SPAWN_WITHIN) && !list.some((t) => t.line === l));
    while (list.length < MAX_TRAINS && candidates.length) {
      const l = candidates.splice(Math.floor(Math.random() * candidates.length), 1)[0]!;
      const id = nextId.current++;
      list = [...list, { id, line: l, d: CARS * (CAR_LEN + GAP) + Math.random() * (l.length - 2 * CARS * (CAR_LEN + GAP)), dir: Math.random() < 0.5 ? 1 : -1, livery: Math.floor(hash01(id, 3) * LIVERIES.length) }];
    }
    trains.current = list;
    if (list.length * CARS !== count) setCount(list.length * CARS);
  });

  if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
    ((window as unknown as { __life?: Record<string, unknown> }).__life ??= {}).trains = trains;
    ((window as unknown as { __life?: Record<string, unknown> }).__life ??= {}).lines = lines.length;
  }
  useBeforePhysicsStep((w) => {
    const s = useGame.getState();
    if (s.paused) return;
    const dt = w.timestep;
    const span = CARS * (CAR_LEN + GAP);
    trains.current.forEach((t, ti) => {
      t.d += t.dir * SPEED * dt;
      // Ping-pong between the line's ends, keeping the whole train (lead car at d, the rest
      // trailing behind it) on the line. On reversing, the last car becomes the lead.
      if (t.dir > 0 && t.d > t.line.length - 2) {
        t.d -= span - GAP;
        t.dir = -1;
      } else if (t.dir < 0 && t.d < 2) {
        t.d += span - GAP;
        t.dir = 1;
      }
      for (let c = 0; c < CARS; c++) {
        // Lead car at d, others trail behind in the direction of travel.
        const dc = t.d - t.dir * c * (CAR_LEN + GAP);
        const { p, yaw } = carPose(t.line, Math.min(t.line.length, Math.max(0, dc)));
        const y = groundY(p[0], p[1]);
        const k = ti * CARS + c;
        const b = bodies.current[k];
        q.setFromEuler(e.set(0, yaw, 0));
        if (b) {
          b.setNextKinematicTranslation({ x: p[0], y: y + 1.8, z: p[1] });
          b.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
        }
        m4.compose(v3.set(p[0], y, p[1]), q, one);
        for (const part of ['body', 'windows', 'roof', 'bogies']) {
          const mesh = meshes.current[part];
          if (!mesh) continue;
          mesh.setMatrixAt(k, m4);
          if (part === 'body') mesh.setColorAt(k, colors[t.livery]!.body);
          if (part === 'windows') mesh.setColorAt(k, colors[t.livery]!.win);
        }
      }
    });
    for (const mesh of Object.values(meshes.current)) {
      if (!mesh) continue;
      mesh.count = trains.current.length * CARS;
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  });

  if (lines.length === 0) return null;
  const capacity = MAX_TRAINS * CARS;
  return (
    <>
      {(['body', 'windows', 'roof', 'bogies'] as const).map((part) => (
        <instancedMesh
          key={part}
          ref={(m) => void (meshes.current[part] = m)}
          args={[geos[part] as BufferGeometry, MAT[part], capacity]}
          castShadow
          receiveShadow
          frustumCulled={false}
        />
      ))}
      {Array.from({ length: count }, (_, k) => (
        <RigidBody key={k} ref={(b) => void (bodies.current[k] = b)} type="kinematicPosition" colliders={false} position={[0, -100, 0]}>
          <CuboidCollider args={[CAR_LEN / 2, 1.6, 1.35]} />
        </RigidBody>
      ))}
    </>
  );
}
