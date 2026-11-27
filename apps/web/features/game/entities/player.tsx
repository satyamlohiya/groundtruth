'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  CapsuleCollider,
  RigidBody,
  useBeforePhysicsStep,
  useRapier,
  type RapierCollider,
  type RapierRigidBody,
} from '@react-three/rapier';
import type { KinematicCharacterController } from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3, type Group } from 'three';
import type { Vec2 } from '@groundtruth/osm';
import { axis, keys, onKeyPress } from '../input';
import { runtime } from '../runtime';
import { useGame } from '../store';
import { addWanted, hooks, useStatus } from '../wanted';
import { interior } from '../interiors/state';
import { animateWalk, Person, type PersonParts } from './models';
import { WATER_DEPTH } from '../scene/drape';
import { inWater } from '../water';
import { groundY } from '../terrain';
import { HELI_RANGE } from './helicopter';

const WALK = 3.4;
const RUN = 7.5;
const GRAVITY = 20;
const SWIM = 1.8;
const JUMP = 6.5;
/** How close you need to be to get into a car. */
export const ENTER_RANGE = 4.5;

const q = new Quaternion();
const fwd = new Vector3();

/** Yaw of a rigid body (0 = facing +x, positive = turning left). */
export function bodyHeading(r: { x: number; y: number; z: number; w: number }): number {
  fwd.set(1, 0, 0).applyQuaternion(q.set(r.x, r.y, r.z, r.w));
  return Math.atan2(-fwd.z, fwd.x);
}

/** Nearest parked/player car or NPC car within range of a point. */
export function nearestCar(
  p: Vector3,
): { kind: 'vehicle' | 'npc'; id: number; dist: number } | undefined {
  let best: { kind: 'vehicle' | 'npc'; id: number; dist: number } | undefined;
  for (const [id, v] of runtime.vehicles) {
    const t = v.body.translation();
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d < ENTER_RANGE && (!best || d < best.dist)) best = { kind: 'vehicle', id, dist: d };
  }
  for (const [id, n] of runtime.npcs) {
    const d = Math.hypot(n.p.x - p.x, n.p.z - p.z);
    if (d < ENTER_RANGE && (!best || d < best.dist)) best = { kind: 'npc', id, dist: d };
  }
  return best;
}

export function Player({ spawn }: { spawn: Vec2 }) {
  const body = useRef<RapierRigidBody>(null);
  const collider = useRef<RapierCollider>(null);
  const visual = useRef<Group>(null);
  const parts = useMemo<PersonParts>(
    () => ({ root: null, legL: null, legR: null, armL: null, armR: null }),
    [],
  );
  const kcc = useRef<KinematicCharacterController | null>(null);
  const vy = useRef(0);
  const facing = useRef(runtime.startYaw);
  const speed = useRef(0);
  const phase = useRef(0);
  const { world, rapier } = useRapier();
  const mode = useGame((s) => s.mode);
  const firstPerson = useGame((s) => s.cameraView === 'first');
  const character = useGame((s) => s.character);

  useEffect(() => {
    const c = world.createCharacterController(0.03);
    c.enableAutostep(0.45, 0.2, false);
    c.enableSnapToGround(0.4);
    c.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    c.setApplyImpulsesToDynamicBodies(true);
    c.setCharacterMass(80);
    kcc.current = c;
    runtime.playerBody = body.current;
    runtime.playerObject = visual.current;
    return () => {
      world.removeCharacterController(c);
      kcc.current = null;
    };
  }, [world]);

  // F: get in / out of cars.
  useEffect(
    () =>
      onKeyPress((code) => {
        if (code !== 'KeyF') return;
        const s = useGame.getState();
        if (s.paused || s.status !== 'ready') return;
        const b = body.current;
        if (!b) return;
        if (s.mode === 'car' && s.vehicleId !== null) {
          exitCar();
          return;
        }
        if (s.mode === 'heli') {
          exitHeli(false);
          return;
        }
        // The helicopter, if you're standing next to it.
        const heli = runtime.heli;
        const bp = b.translation();
        if (heli) {
          const t = heli.body.translation();
          if (Math.hypot(t.x - bp.x, t.z - bp.z) < HELI_RANGE && Math.abs(t.y - bp.y) < 4) {
            b.setEnabled(false);
            s.set({ mode: 'heli', vehicleId: null });
            return;
          }
        }
        const near = nearestCar(new Vector3().copy(bp as Vector3));
        if (!near) return;
        let id = near.id;
        if (near.kind === 'npc') {
          const n = runtime.npcs.get(near.id);
          if (!n) return;
          n.hijack = true;
          id = s.addVehicle({
            p: [n.p.x, n.p.z],
            heading: n.heading,
            color: n.color,
            model: n.model,
          });
          addWanted(1, 0);
        }
        if (useStatus.getState().wrecked[id]) return;
        b.setEnabled(false);
        s.set({ mode: 'car', vehicleId: id });
      }),
    [],
  );

  // Interiors move the player in and out of buildings.
  useEffect(() => {
    interior.teleport = (x, y, z, yaw) => {
      const b = body.current;
      if (!b) return;
      b.setTranslation({ x, y, z }, true);
      b.setNextKinematicTranslation({ x, y, z });
      facing.current = yaw;
      vy.current = 0;
      speed.current = 0;
    };
    return () => {
      interior.teleport = null;
    };
  }, []);

  useEffect(() => {
    hooks.exitCar = () => exitCar();
    return () => {
      hooks.exitCar = null;
    };
  });

  /**
   * Climb out of the helicopter on its left. Only once landed, unless `force` (busted / wasted),
   * which puts you on the ground below it.
   */
  function exitHeli(force: boolean) {
    const s = useGame.getState();
    const b = body.current;
    const h = runtime.heli;
    if (!b || !h || s.mode !== 'heli') return;
    if (!force && (h.altitude > 1.5 || Math.hypot(h.vel.x, h.vel.z) > 4)) return;
    const t = h.body.translation();
    const x = t.x - Math.sin(h.yaw) * 3;
    const z = t.z - Math.cos(h.yaw) * 3;
    const y = force ? groundY(x, z) + 1 : t.y - 0.3;
    b.setEnabled(true);
    b.setTranslation({ x, y, z }, true);
    b.setNextKinematicTranslation({ x, y, z });
    facing.current = h.yaw;
    vy.current = 0;
    s.set({ mode: 'foot', vehicleId: null });
  }

  /** Step out on the driver's (left) side. */
  function exitCar() {
    const s = useGame.getState();
    if (s.mode === 'heli') {
      exitHeli(true);
      return;
    }
    const b = body.current;
    if (!b || s.mode !== 'car' || s.vehicleId === null) return;
    const v = runtime.vehicles.get(s.vehicleId);
    if (!v) return;
    const t = v.body.translation();
    const h = bodyHeading(v.body.rotation());
    const lx = -Math.sin(h);
    const lz = -Math.cos(h);
    b.setEnabled(true);
    b.setTranslation({ x: t.x + lx * 2.2, y: t.y + 0.2, z: t.z + lz * 2.2 }, true);
    b.setNextKinematicTranslation({ x: t.x + lx * 2.2, y: t.y + 0.2, z: t.z + lz * 2.2 });
    facing.current = h;
    vy.current = 0;
    s.set({ mode: 'foot', vehicleId: null });
  }

  useBeforePhysicsStep((w) => {
    const b = body.current;
    const col = collider.current;
    const c = kcc.current;
    const s = useGame.getState();
    if (!b || !col || !c || s.mode !== 'foot') return;
    const dt = w.timestep;
    const input = s.paused ? 0 : 1;
    const f = axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']) * input;
    const r = axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']) * input;
    const yaw = runtime.cameraYaw;
    // Forward = (cos yaw, -sin yaw); right = (sin yaw, cos yaw) in x/z.
    let mx = Math.cos(yaw) * f + Math.sin(yaw) * r;
    let mz = -Math.sin(yaw) * f + Math.cos(yaw) * r;
    const len = Math.hypot(mx, mz);
    // Swimming: feet below the water surface over a river/lake/sea (the riverbed is carved in physics).
    const tNow = b.translation();
    const surface = groundY(tNow.x, tNow.z);
    const swimming =
      !interior.active &&
      tNow.y - 0.88 < surface - 0.3 &&
      inWater(useGame.getState().world, tNow.x, tNow.z);
    runtime.swimming = swimming;
    const target =
      len > 0
        ? swimming
          ? SWIM
          : keys.has('ShiftLeft') || keys.has('ShiftRight')
            ? RUN
            : WALK
        : 0;
    if (len > 0) {
      mx /= len;
      mz /= len;
      const want = Math.atan2(-mz, mx);
      let d = want - facing.current;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      facing.current += d * Math.min(1, dt * 12);
    }
    speed.current += (target - speed.current) * Math.min(1, dt * 10);
    runtime.playerFacing = facing.current;
    runtime.playerSpeed = len > 0 ? speed.current : 0;
    const grounded = c.computedGrounded();
    if (swimming) {
      // Float with the head just above the water.
      vy.current = (surface - 0.55 - tNow.y) * 4;
    } else {
      if (grounded) {
        vy.current = Math.max(vy.current, -1);
        if (keys.has('Space') && input) vy.current = JUMP;
      }
      vy.current -= GRAVITY * dt;
    }
    const desired = {
      x: (len > 0 ? mx : Math.cos(facing.current) * 0) * speed.current * dt,
      y: vy.current * dt,
      z: (len > 0 ? mz : 0) * speed.current * dt,
    };
    // Sensors (e.g. interior doorways that stop the camera) never block walking.
    c.computeColliderMovement(col, desired, rapier.QueryFilterFlags.EXCLUDE_SENSORS);
    const m = c.computedMovement();
    const t = b.translation();
    let nx = t.x + m.x;
    let nz = t.z + m.z;
    let ny = t.y + m.y;
    if (swimming && len > 0) {
      // Climb out onto a bank that isn't too high.
      const ax = t.x + mx * 0.9;
      const az = t.z + mz * 0.9;
      if (!inWater(useGame.getState().world, ax, az) && groundY(ax, az) < surface + 1.5) {
        nx = ax;
        nz = az;
        ny = groundY(ax, az) + 0.95;
        vy.current = 0;
      }
    }
    // Safety floor (interiors live far below, so no floor there). The ground collider only blocks
    // from above, so if it ever appears above the feet (height data arriving late, a map chunk
    // being rebuilt under you) you'd be stuck inside the road: on land, push back up onto it.
    if (!interior.active) {
      const g = groundY(nx, nz);
      const wet = swimming || inWater(useGame.getState().world, nx, nz);
      const floor = wet ? g - WATER_DEPTH - 0.5 + 0.9 : g + 0.88 - 0.4;
      if (ny < floor) {
        ny = wet ? floor : g + 0.9;
        vy.current = Math.max(vy.current, 0);
      }
    }
    b.setNextKinematicTranslation({ x: nx, y: ny, z: nz });
  });

  useFrame((_, dt) => {
    if (!visual.current) return;
    visual.current.rotation.y = facing.current;
    phase.current += dt * speed.current * 2.6;
    animateWalk(
      parts,
      phase.current,
      Math.min(1, speed.current / WALK),
      Math.max(0, Math.min(1, (speed.current - WALK) / (RUN - WALK))),
    );
  });

  return (
    <RigidBody
      ref={body}
      type="kinematicPosition"
      colliders={false}
      position={[spawn[0], groundY(spawn[0], spawn[1]) + 1.0, spawn[1]]}
      enabledRotations={[false, false, false]}
    >
      <CapsuleCollider ref={collider} args={[0.55, 0.32]} />
      <group ref={visual} position={[0, -0.88, 0]} visible={mode === 'foot' && !firstPerson}>
        <Person parts={parts} shirt="#e0642b" pants="#2a3448" skin="#c99a78" variant={character} />
      </group>
    </RigidBody>
  );
}
