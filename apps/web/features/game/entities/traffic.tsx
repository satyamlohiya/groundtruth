'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { RigidBody, CuboidCollider, useBeforePhysicsStep, type RapierRigidBody } from '@react-three/rapier';
import { Quaternion, Vector3, Euler, type Group } from 'three';
import { elevationAt, mainNetwork, nearestEdge, nextEdge, sampleAt, type GraphEdge, type World } from '@groundtruth/osm';
import { runtime, type NpcCarState } from '../runtime';
import { groundY } from '../terrain';
import { edgeSignal, signalClock } from '../signals';
import { useGame, type CarModel } from '../store';
import { CAR, CAR_COLORS, CAR_MODELS, CarBody, StaticWheels } from './models';

interface Npc extends NpcCarState {
  id: number;
  edge: GraphEdge | null;
  along: number;
  lane: number;
  /** Physics target (kinematic). */
  target: Vector3;
  targetHeading: number;
  stuck: number;
  /** Just respawned somewhere else: jump the physics body there (no velocity), don't move it. */
  teleport: boolean;
  /** Its edge is from an older graph (streaming found no match): drive to its end, then stop. */
  stale: boolean;
  /** Stopped at the end of the road (dead end, edge of the network): leave once out of sight. */
  deadEnd: boolean;
}

const SPAWN_MIN = 40;
const SPAWN_MAX = 230;
const DESPAWN = 320;
/** Chassis height so the static wheels touch the ground. */
const NPC_Y = CAR.wheelRadius + CAR.suspensionRest * 0.6 - CAR.wheelY;
const q = new Quaternion();
const e = new Euler();

/**
 * Out of the player's sight: far away, or behind the camera. Cars only vanish / appear there, so
 * you never see one pop out of existence on the road in front of you.
 */
function unseen(x: number, z: number, focus: Vector3): boolean {
  const dx = x - focus.x;
  const dz = z - focus.z;
  const d = Math.hypot(dx, dz);
  if (d > 160) return true;
  // Camera forward = (cos yaw, -sin yaw).
  const ahead = dx * Math.cos(runtime.cameraYaw) - dz * Math.sin(runtime.cameraYaw);
  return d > 25 && ahead < -8;
}

function pick<T>(xs: T[]): T {
  return xs[Math.floor(Math.random() * xs.length)]!;
}

export function Traffic({ world }: { world: World }) {
  const graph = world.graph;
  const side = world.place.drivingSide === 'left' ? -1 : 1;
  // Fixed size as the map streams (the graph grows and shrinks around the player).
  // Dense street grids get busier traffic.
  const count = graph.edges.length >= 400 ? 46 : graph.edges.length >= 60 ? 32 : Math.floor(graph.edges.length / 2);
  const npcs = useMemo<Npc[]>(
    () =>
      Array.from({ length: count }, (_, i) => ({
        id: 100000 + i,
        edge: null,
        along: 0,
        lane: 0,
        speed: 0,
        heading: 0,
        p: new Vector3(0, -50, 0),
        target: new Vector3(0, -50, 0),
        targetHeading: 0,
        color: pick(CAR_COLORS),
        model: pick(CAR_MODELS) as CarModel,
        stuck: 0,
        teleport: true,
        stale: false,
        deadEnd: false,
      })),
    [count],
  );
  const bodies = useRef<(RapierRigidBody | null)[]>([]);

  useEffect(() => {
    for (const n of npcs) runtime.npcs.set(n.id, n);
    return () => {
      for (const n of npcs) runtime.npcs.delete(n.id);
    };
  }, [npcs]);

  const laneOffset = (edge: GraphEdge) => {
    const hw = edge.width / 2;
    const oneway = edge.reverse === undefined;
    // One-way roads 9 m+ have cars parked along both kerbs (scene/parked-cars.tsx): keep clear of the right one.
    const off = oneway ? Math.max(0, hw - 1.8 - (edge.width >= 9 ? 2.3 : 0)) : Math.min(hw / 2, 1.9);
    return off * side;
  };

  const usable = useMemo(() => mainNetwork(graph).filter((ed) => ed.length > 15), [graph]);
  // When streaming rebuilds the graph, move every car onto the matching edge of the new graph.
  useEffect(() => {
    for (const n of npcs) {
      if (!n.edge) continue;
      const fx = Math.cos(n.heading);
      const fz = -Math.sin(n.heading);
      const hit = nearestEdge(graph, [n.p.x, n.p.z], (ed) => {
        const a = ed.points[0]!;
        const b = ed.points[ed.points.length - 1]!;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return ((b[0] - a[0]) * fx + (b[1] - a[1]) * fz) / l > 0.3;
      });
      if (hit && hit.dist < 8) {
        n.edge = hit.edge;
        n.along = hit.along;
        n.lane = laneOffset(hit.edge);
        n.stale = false;
      } else if (unseen(n.p.x, n.p.z, runtime.focus)) n.edge = null;
      // In view: keep driving its old edge (it vanished mid-road before), then stop at its end.
      else n.stale = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, npcs]);

  const respawn = (n: Npc, focus: Vector3) => {
    const nearby = usable.filter((ed) => {
      const p = ed.points[0]!;
      return Math.abs(p[0] - focus.x) < SPAWN_MAX && Math.abs(p[1] - focus.z) < SPAWN_MAX;
    });
    for (let attempt = 0; attempt < 40 && nearby.length > 0; attempt++) {
      const ed = pick(nearby);
      const along = Math.random() * ed.length;
      const s = sampleAt(ed.points, along);
      const d = Math.hypot(s.p[0] - focus.x, s.p[1] - focus.z);
      if (d < SPAWN_MIN || d > SPAWN_MAX) continue;
      // Appear out of sight (fall back to anywhere if there's no such spot).
      const x = s.p[0] - s.dir[1] * laneOffset(ed);
      const z = s.p[1] + s.dir[0] * laneOffset(ed);
      if (attempt < 30 && !unseen(x, z, focus)) continue;
      // Not on top of another car.
      if (npcs.some((o) => o !== n && o.edge && o.p.distanceTo(new Vector3(s.p[0], 0, s.p[1])) < 10)) continue;
      n.edge = ed;
      n.along = along;
      n.lane = laneOffset(ed);
      n.speed = Math.min(ed.speed, 12) * 0.6;
      n.color = pick(CAR_COLORS);
      n.model = pick(CAR_MODELS) as CarModel;
      n.hijack = false;
      n.stuck = 0;
      n.teleport = true;
      n.stale = false;
      n.deadEnd = false;
      place(n, true);
      return;
    }
    n.edge = null;
    n.hijack = false;
    n.teleport = true;
    n.p.set(0, -50, 0);
    n.target.copy(n.p);
  };

  const place = (n: Npc, snap: boolean) => {
    if (!n.edge) return;
    const s = sampleAt(n.edge.points, n.along);
    // Right of travel = (-dz, dx).
    const x = s.p[0] - s.dir[1] * n.lane;
    const z = s.p[1] + s.dir[0] * n.lane;
    n.target.set(x, NPC_Y + groundY(x, z) + elevationAt(n.edge.points, n.edge.elev, n.along), z);
    n.targetHeading = Math.atan2(-s.dir[1], s.dir[0]);
    if (snap) {
      n.p.copy(n.target);
      n.heading = n.targetHeading;
    }
  };

  useBeforePhysicsStep((w) => {
    const s = useGame.getState();
    if (s.status !== 'ready') return;
    const dt = w.timestep;
    const focus = runtime.focus;
    const playerCar = s.vehicleId !== null ? runtime.vehicles.get(s.vehicleId) : undefined;

    for (const [i, n] of npcs.entries()) {
      if (n.hijack || !n.edge || n.p.distanceTo(focus) > DESPAWN || (n.deadEnd && unseen(n.p.x, n.p.z, focus))) {
        respawn(n, focus);
      }
      if (!n.edge) {
        // Parked out of the way (below the map) until a free spot comes up.
        const b = bodies.current[i];
        if (b && n.teleport) {
          n.teleport = false;
          b.setTranslation({ x: n.p.x, y: n.p.y, z: n.p.z }, true);
          b.setNextKinematicTranslation({ x: n.p.x, y: n.p.y, z: n.p.z });
        }
        continue;
      }
      if (s.paused) continue;

      // Look ahead for things to stop for.
      const fx = Math.cos(n.heading);
      const fz = -Math.sin(n.heading);
      let clear = 30;
      const check = (x: number, z: number, r: number) => {
        const dx = x - n.p.x;
        const dz = z - n.p.z;
        const ahead = dx * fx + dz * fz;
        const lateral = Math.abs(-dx * fz + dz * fx);
        if (ahead > 0 && ahead < clear && lateral < r) clear = ahead;
      };
      for (const o of npcs) if (o !== n && o.edge) check(o.p.x, o.p.z, 2.2);
      if (playerCar) {
        const t = playerCar.body.translation();
        check(t.x, t.z, 2.4);
      } else check(focus.x, focus.z, 1.8);

      // Traffic lights: stop at the stop line on red, and on amber unless too close to stop.
      const sig = edgeSignal(n.edge.id, signalClock());
      if (sig && sig.light !== 'green') {
        const toStop = n.edge.length - sig.stopBack - n.along;
        // toStop is measured from the car's centre; stop with the front bumper at the line.
        if (toStop > 1.5 && toStop < 32 && !(sig.light === 'amber' && toStop < 7)) {
          clear = Math.min(clear, Math.max(0, toStop - 2.5) + 6.5);
        }
      }

      const cruise = Math.min(n.edge.speed, 14) * 0.85;
      const safe = Math.max(0, (clear - 6.5) * 1.2);
      const want = n.deadEnd ? 0 : Math.min(cruise, safe);
      const accel = want > n.speed ? 3 : 9;
      n.speed += Math.sign(want - n.speed) * Math.min(Math.abs(want - n.speed), accel * dt);
      n.stuck = n.speed < 0.2 ? n.stuck + dt : 0;
      // Gridlocked for a long time (e.g. two cars facing each other): give up and respawn later.
      if (n.stuck > 25 && unseen(n.p.x, n.p.z, focus)) {
        n.edge = null;
        continue;
      }

      n.along += n.speed * dt;
      let edge: GraphEdge = n.edge;
      while (n.along > edge.length) {
        // A stale edge's node ids belong to the old graph: it can't be followed.
        const next: GraphEdge | undefined = n.stale ? undefined : nextEdge(graph, edge);
        if (!next) {
          // Dead end / edge of the loaded network: stop there instead of vanishing on the spot.
          n.along = edge.length;
          n.speed = 0;
          n.deadEnd = true;
          break;
        }
        n.along -= edge.length;
        edge = next;
        n.lane = laneOffset(next);
      }
      n.edge = edge;
      place(n, false);

      // Smooth towards the lane target (hides jumps at junctions).
      const k = 1 - Math.exp(-dt * 6);
      n.p.lerp(n.target, k);
      let dh = n.targetHeading - n.heading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      n.heading += dh * k;

      const b = bodies.current[i];
      if (b) {
        q.setFromEuler(e.set(0, n.heading, 0));
        if (n.teleport) {
          // A kinematic body "moved" hundreds of metres in one step gets a huge velocity and
          // launches whatever it touches (e.g. the car you just took from it): teleport instead.
          n.teleport = false;
          b.setTranslation({ x: n.p.x, y: n.p.y, z: n.p.z }, true);
          b.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
          b.setNextKinematicTranslation({ x: n.p.x, y: n.p.y, z: n.p.z });
          b.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
        } else {
          b.setNextKinematicTranslation({ x: n.p.x, y: n.p.y, z: n.p.z });
          b.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
        }
      }
    }
  });

  return (
    <>
      {npcs.map((n, i) => (
        <NpcCar key={n.id} npc={n} bodyRef={(b) => void (bodies.current[i] = b)} />
      ))}
    </>
  );
}

function NpcCar({ npc, bodyRef }: { npc: Npc; bodyRef: (b: RapierRigidBody | null) => void }) {
  // Re-render when the NPC respawns with a different look.
  const look = useLook(npc);
  // Hidden while parked below the map: the flat ground layers don't write depth, so a car under
  // them would show through the ground (it looked like a van parked at the map's centre).
  const shown = useRef<Group>(null);
  useFrame(() => {
    if (shown.current) shown.current.visible = !!npc.edge;
  });
  return (
    <RigidBody ref={bodyRef} type="kinematicPosition" colliders={false} position={[0, -50, 0]} userData={{ kind: 'npc' }}>
      <CuboidCollider args={[CAR.halfLength, 0.5, CAR.halfWidth]} position={[0, 0.12, 0]} />
      <group ref={shown} visible={false}>
        <CarBody color={look.color} model={look.model} />
        <StaticWheels />
      </group>
    </RigidBody>
  );
}

function useLook(npc: Npc) {
  const [look, setLook] = useState({ color: npc.color, model: npc.model });
  useFrame(() => {
    if (npc.color !== look.color || npc.model !== look.model) setLook({ color: npc.color, model: npc.model });
  });
  return look;
}
