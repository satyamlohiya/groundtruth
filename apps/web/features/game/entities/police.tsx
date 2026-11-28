'use client';

import { useEffect, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { RigidBody, useBeforePhysicsStep, useRapier, type RapierRigidBody } from '@react-three/rapier';
import type { DynamicRayCastVehicleController } from '@dimforge/rapier3d-compat';
import type { Group, Mesh, MeshBasicMaterial } from 'three';
import {
  BuildingIndex,
  mainNetwork,
  nearestEdge,
  nextEdge,
  sampleAt,
  type GraphEdge,
  type Vec2,
  type World,
} from '@groundtruth/osm';
import { runtime } from '../runtime';
import { useGame } from '../store';
import { crashDamage, createCarController, driveCar, ChassisCollider, ENGINE, BRAKE, syncWheels, WHEELS, DamageFx } from './vehicle';
import { damagePlayer, policeBodies, showOverlay, useStatus } from '../wanted';
import { bodyHeading } from './player';
import { CAR, CarBody, Wheel, useRealCars } from './models';
import { groundY } from '../terrain';

interface Cop {
  id: number;
  p: Vec2;
  heading: number;
}

const SIGHT = 120;
const SPAWN_MIN = 120;
const SPAWN_MAX = 250;
const DESPAWN = 400;
let nextId = 900_000;

/** Where the player (or their car) is right now. */
function playerPos(): { x: number; z: number; speed: number } {
  const s = useGame.getState();
  if (s.mode === 'car' && s.vehicleId !== null) {
    const v = runtime.vehicles.get(s.vehicleId);
    if (v) {
      const t = v.body.translation();
      const l = v.body.linvel();
      return { x: t.x, z: t.z, speed: Math.hypot(l.x, l.z) };
    }
  }
  return { x: runtime.focus.x, z: runtime.focus.z, speed: runtime.focusVelocity.length() };
}

/** Police: spawn while wanted, chase, bust; plus the wanted-level clock and the wasted/busted flow. */
export function Police({ world }: { world: World }) {
  const wanted = useGame((s) => s.wanted);
  const [cops, setCops] = useState<Cop[]>([]);
  const lastSeen = useRef(performance.now());
  const lastTick = useRef(0);
  const bustTimer = useRef(0);
  const respawning = useRef(false);

  // Spawn/despawn about once a second.
  useFrame(() => {
    const now = performance.now();
    if (now - lastTick.current < 1000) return;
    lastTick.current = now;
    const s = useGame.getState();
    if (s.status !== 'ready' || s.paused) return;
    const me = playerPos();
    const want = s.wanted > 0 ? Math.min(2 + s.wanted, 6) : 0;
    setCops((list) => {
      let next = list.filter((c) => {
        const b = policeBodies.get(c.id);
        if (!b) return true;
        const t = b.translation();
        const d = Math.hypot(t.x - me.x, t.z - me.z);
        // Leave when too far, or (once you're clean) when out of sight.
        return d < DESPAWN && !(want === 0 && d > 60);
      });
      if (next.length < want) {
        const edges = mainNetwork(world.graph).filter((e) => e.length > 20);
        for (let tries = 0; tries < 30 && next.length < want; tries++) {
          const e = edges[Math.floor(Math.random() * edges.length)];
          if (!e) break;
          const smp = sampleAt(e.points, e.length / 2);
          const d = Math.hypot(smp.p[0] - me.x, smp.p[1] - me.z);
          if (d < SPAWN_MIN || d > SPAWN_MAX) continue;
          next = [...next, { id: nextId++, p: smp.p, heading: Math.atan2(-smp.dir[1], smp.dir[0]) }];
        }
      }
      return next.length === list.length && next.every((c, i) => c === list[i]) ? list : next;
    });
  });

  // Wanted clock, busted check, hit-and-run on foot, wasted.
  useFrame((_, rawDt) => {
    const s = useGame.getState();
    if (s.status !== 'ready' || s.paused) return;
    const dt = Math.min(rawDt, 0.05);
    const now = performance.now();
    const st = useStatus.getState();
    const me = playerPos();

    // Respawn when the overlay ends.
    if (st.overlay) {
      if (now > st.overlay.until && !respawning.current) {
        respawning.current = true;
        respawn(world);
        useStatus.setState({ overlay: null, searching: false });
        respawning.current = false;
      }
      return;
    }

    let nearest = Infinity;
    for (const b of policeBodies.values()) {
      const t = b.translation();
      nearest = Math.min(nearest, Math.hypot(t.x - me.x, t.z - me.z));
    }

    if (s.wanted > 0) {
      if (nearest < SIGHT) {
        lastSeen.current = now;
        if (st.searching) useStatus.setState({ searching: false });
      } else {
        if (!st.searching) useStatus.setState({ searching: true });
        // Lose one star per (10 s × stars) out of sight.
        if (now - lastSeen.current > s.wanted * 10_000) {
          lastSeen.current = now;
          s.set({ wanted: s.wanted - 1 });
          if (s.wanted - 1 === 0) useStatus.setState({ searching: false });
        }
      }
      // Busted: stopped next to a police car for 3 s.
      // (Not while hovering over them in the helicopter.)
      const airborne = s.mode === 'heli' && (runtime.heli?.altitude ?? 0) > 3;
      if (nearest < 6 && me.speed < 1 && !airborne) {
        bustTimer.current += dt;
        if (bustTimer.current > 3) {
          bustTimer.current = 0;
          showOverlay('busted');
          return;
        }
      } else bustTimer.current = 0;
    } else {
      lastSeen.current = now;
      bustTimer.current = 0;
    }

    // On foot: being hit by a moving car hurts.
    if (s.mode === 'foot' && runtime.playerBody) {
      const p = runtime.playerBody.translation();
      const hit = (x: number, z: number, speed: number) => {
        if (speed > 6 && Math.hypot(x - p.x, z - p.z) < 2.4) damagePlayer((speed - 4) * 4, 900);
      };
      for (const n of runtime.npcs.values()) hit(n.p.x, n.p.z, n.speed);
      for (const v of [...runtime.vehicles.values(), ...[...policeBodies.values()].map((body) => ({ body }))]) {
        const t = v.body.translation();
        const l = v.body.linvel();
        hit(t.x, t.z, Math.hypot(l.x, l.z));
      }
    }

    if (s.health <= 0) showOverlay('wasted');
  });

  // Clean: no cops at all once the overlay respawn cleared the stars and they drove off.
  useEffect(() => {
    if (wanted === 0) lastSeen.current = performance.now();
  }, [wanted]);

  return (
    <>
      {cops.map((c) => (
        <PoliceCar key={c.id} cop={c} world={world} />
      ))}
    </>
  );
}

/** Put the player back on foot near a road 100–200 m away, fined, healed and clean. */
function respawn(world: World) {
  const s = useGame.getState();
  const me = playerPos();
  const index = new BuildingIndex(world.buildings);
  const edges = mainNetwork(world.graph);
  let spot: Vec2 = [me.x, me.z];
  for (let tries = 0; tries < 200; tries++) {
    const e = edges[Math.floor(Math.random() * edges.length)];
    if (!e) break;
    const smp = sampleAt(e.points, e.length / 2);
    const d = Math.hypot(smp.p[0] - me.x, smp.p[1] - me.z);
    if (d < 100 || d > 200) continue;
    const off = e.width / 2 + 1.6;
    const q: Vec2 = [smp.p[0] - smp.dir[1] * off, smp.p[1] + smp.dir[0] * off];
    if (index.boxBlocked(q, 0, 0.6, 0.6, 0)) continue;
    spot = q;
    break;
  }
  const b = runtime.playerBody;
  if (b) {
    b.setEnabled(true);
    // The player switches its collider off while driving (player.tsx setOnFoot).
    for (let i = 0; i < b.numColliders(); i++) b.collider(i).setEnabled(true);
    b.setTranslation({ x: spot[0], y: 1.2, z: spot[1] }, true);
    b.setNextKinematicTranslation({ x: spot[0], y: 1.2, z: spot[1] });
  }
  runtime.focus.set(spot[0], 0, spot[1]);
  s.set({ mode: 'foot', vehicleId: null, bikeId: null, health: 100, wanted: 0, cash: Math.max(0, s.cash - 100) });
}

/** One chasing police car: ray-cast vehicle with a greedy follow-the-roads-to-the-player AI. */
function PoliceCar({ cop, world }: { cop: Cop; world: World }) {
  const realCars = useRealCars();
  const body = useRef<RapierRigidBody>(null);
  const wheelRefs = useRef<(Group | null)[]>([]);
  const ctrl = useRef<DynamicRayCastVehicleController | null>(null);
  const red = useRef<Mesh>(null);
  const blue = useRef<Mesh>(null);
  const { world: physics } = useRapier();
  const ai = useRef({ steer: 0, target: [cop.p[0], cop.p[1]] as Vec2, replan: 0, stuck: 0, reverseFor: 0, flipped: 0 });
  const health = useStatus((s) => s.carHealth[cop.id] ?? 100);
  const wrecked = useStatus((s) => !!s.wrecked[cop.id] || (s.carHealth[cop.id] ?? 100) <= 0);

  useEffect(() => {
    const b = body.current;
    if (!b) return;
    const c = createCarController(physics, b);
    ctrl.current = c;
    policeBodies.set(cop.id, b);
    return () => {
      policeBodies.delete(cop.id);
      physics.removeVehicleController(c);
      ctrl.current = null;
    };
  }, [physics, cop.id]);

  useBeforePhysicsStep((w) => {
    const c = ctrl.current;
    const b = body.current;
    if (!c || !b) return;
    const s = useGame.getState();
    const dt = w.timestep;
    const st = ai.current;
    const t = b.translation();
    const h = bodyHeading(b.rotation());
    const me = playerPos();
    const dist = Math.hypot(me.x - t.x, me.z - t.z);
    const speed = c.currentVehicleSpeed();

    // Re-plan a few times a second: straight at the player when close, otherwise along the roads.
    st.replan -= dt;
    if (st.replan <= 0) {
      st.replan = 0.35;
      st.target = dist < 45 ? [me.x, me.z] : roadTarget(world, [t.x, t.z], [me.x, me.z]);
    }
    const desired = Math.atan2(-(st.target[1] - t.z), st.target[0] - t.x);
    let diff = desired - h;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));

    // Flipped over for a while: put it back on its wheels.
    const r = b.rotation();
    const upY = 1 - 2 * (r.x * r.x + r.z * r.z);
    st.flipped = upY < 0.4 ? st.flipped + dt : 0;
    if (st.flipped > 2.5) {
      b.setTranslation({ x: t.x, y: t.y + 1.2, z: t.z }, true);
      b.setRotation({ x: 0, y: Math.sin(h / 2), z: 0, w: Math.cos(h / 2) }, true);
      b.setAngvel({ x: 0, y: 0, z: 0 }, true);
      st.flipped = 0;
    }

    let engine = 0;
    let brake = 0;
    let steer = Math.max(-0.6, Math.min(0.6, diff * 1.6));
    const chasing = s.wanted > 0 && !s.paused && !wrecked;
    if (!chasing) {
      brake = s.wanted > 0 ? BRAKE : 4;
    } else if (st.reverseFor > 0) {
      st.reverseFor -= dt;
      engine = -ENGINE * 0.8;
      steer = -steer;
    } else if (dist < 7 && me.speed < 2) {
      brake = BRAKE; // box them in
    } else {
      engine = Math.abs(diff) > 1.9 && dist < 25 ? -ENGINE * 0.7 : ENGINE * (dist > 60 ? 1.15 : 0.95);
      // Stuck against something: back up and try another angle.
      st.stuck = Math.abs(speed) < 0.8 ? st.stuck + dt : 0;
      if (st.stuck > 2) {
        st.stuck = 0;
        st.reverseFor = 1.3;
      }
    }
    st.steer += (steer - st.steer) * Math.min(1, dt * 8);
    driveCar(c, b, dt, { engine, brake, steer: st.steer });
  });

  useFrame((state) => {
    if (ctrl.current) syncWheels(ctrl.current, wheelRefs.current);
    const on = Math.floor(state.clock.elapsedTime * 6) % 2 === 0 && useGame.getState().wanted > 0 && !wrecked;
    if (red.current) (red.current.material as MeshBasicMaterial).color.setScalar(0).setRGB(on ? 3 : 0.25, 0.02, 0.02);
    if (blue.current) (blue.current.material as MeshBasicMaterial).color.setRGB(0.02, 0.05, on ? 0.25 : 3);
  });

  return (
    <RigidBody
      ref={body}
      colliders={false}
      position={[cop.p[0], groundY(cop.p[0], cop.p[1]) + 1.1, cop.p[1]]}
      rotation={[0, cop.heading, 0]}
      canSleep={false}
      ccd
      linearDamping={0.05}
      angularDamping={0.6}
      userData={{ kind: 'police', id: cop.id }}
      onContactForce={(p) => crashDamage(cop.id, p, false)}
    >
      <ChassisCollider />
      <group>
        <CarBody color={wrecked ? '#1c1a19' : '#16181c'} model="sedan" police={!wrecked} />
        {/* White doors band and a light bar */}
        <mesh position={[0, 0.02, 0]}>
          <boxGeometry args={[CAR.halfLength * 1.1, 0.34, CAR.halfWidth * 2.02]} />
          <meshStandardMaterial color="#f2f2f2" roughness={0.4} metalness={0.2} />
        </mesh>
        <mesh ref={red} position={[-0.25, 0.98, -0.28]}>
          <boxGeometry args={[0.32, 0.12, 0.5]} />
          <meshBasicMaterial toneMapped={false} />
        </mesh>
        <mesh ref={blue} position={[-0.25, 0.98, 0.28]}>
          <boxGeometry args={[0.32, 0.12, 0.5]} />
          <meshBasicMaterial toneMapped={false} />
        </mesh>
        {WHEELS.map((w, i) => (
          <Wheel key={i} side={w.z > 0 ? 1 : -1} ref={(g) => void (wheelRefs.current[i] = g)} visible={!realCars} />
        ))}
        <DamageFx health={health} wrecked={wrecked} />
      </group>
    </RigidBody>
  );
}

/** Greedy road following: along the nearest road, in the direction that heads towards `goal`. */
function roadTarget(world: World, from: Vec2, goal: Vec2): Vec2 {
  const hit = nearestEdge(world.graph, from);
  if (!hit || hit.dist > 25) return goal;
  const pick = (e: GraphEdge) => {
    const end = e.points[e.points.length - 1]!;
    return Math.hypot(end[0] - goal[0], end[1] - goal[1]);
  };
  let edge = hit.edge;
  let along = hit.along;
  const rev = edge.reverse !== undefined ? world.graph.edges[edge.reverse] : undefined;
  if (rev && pick(rev) < pick(edge)) {
    edge = rev;
    along = rev.length - hit.along;
  }
  const ahead = 14;
  if (along + ahead < edge.length) return sampleAt(edge.points, along + ahead).p;
  // Near the end: choose the next road whose far end is closest to the goal.
  const node = world.graph.nodes[edge.to];
  const options = (node?.out ?? []).map((i) => world.graph.edges[i]!).filter((e) => e.id !== edge.reverse);
  const next = options.sort((a, b) => pick(a) - pick(b))[0] ?? nextEdge(world.graph, edge);
  if (!next) return goal;
  return sampleAt(next.points, Math.min(next.length, along + ahead - edge.length + 2)).p;
}
