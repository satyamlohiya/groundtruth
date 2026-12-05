'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { CuboidCollider, RigidBody, useBeforePhysicsStep, useRapier, type RapierCollider, type RapierRigidBody } from '@react-three/rapier';
import type { KinematicCharacterController } from '@dimforge/rapier3d-compat';
import { BoxGeometry, MeshStandardMaterial, Quaternion, TorusGeometry, Vector3, type Group } from 'three';
import { axis, keys, onKeyPress } from '../input';
import { CAR_GROUPS } from '../groups';
import { runtime } from '../runtime';
import { useGame, type BikeSpawn } from '../store';
import { groundY } from '../terrain';
import { staticGroundTop } from '../physics-ground';
import { inWater } from '../water';
import { damagePlayer, hooks } from '../wanted';
import { usePropModels } from '../scene/prop-models';
import { animateRide, Person, type PersonParts } from './models';

/**
 * A rideable motorbike or scooter: arcade handling (no tipping over), a kinematic body moved by a
 * character controller so it slides along walls and climbs onto kerbs and bridges. It leans into
 * turns, lifts its nose when you open the throttle from a standstill, and throws you off if you
 * hit something hard. F gets on / off (see player.tsx).
 */

/**
 * Body origin above the ground where the bike actually rests: the collider's bottom is 0.45 below
 * the origin and the character controller keeps a 0.04 gap. (It was 0.6, which drew the model
 * ~11 cm too low: tyres sunk into the road.)
 */
export const BIKE_RIDE_Y = 0.49;
/** How close you need to be to get on. */
export const BIKE_RANGE = 3;

interface Spec {
  /** Top speed m/s, acceleration m/s², braking m/s². */
  max: number;
  accel: number;
  brake: number;
  /** Seat height (m) and how far back the rider sits from the centre. */
  seat: number;
  seatX: number;
}
const SPECS: Record<BikeSpawn['model'], Spec> = {
  motorbike: { max: 36, accel: 9.5, brake: 16, seat: 0.82, seatX: -0.2 },
  scooter: { max: 19, accel: 5.5, brake: 12, seat: 0.78, seatX: -0.15 },
  // ~30 km/h flat out, pedalling.
  bicycle: { max: 8.5, accel: 3.2, brake: 9, seat: 0.9, seatX: -0.3 },
};
const REVERSE = 3;
const GRAVITY = 20;
/** Hitting something faster than this (m/s) throws the rider off. */
/** Hitting something faster than this (m/s, ~65 km/h) throws you off. */
const CRASH_SPEED = 18;
/** The motorbike / scooter models' front is at -x: turn them round so it's at +x (the game's forward). */
export const MODEL_YAW = Math.PI;
/** Model turn per kind: the bicycle model already faces +x. */
export const modelYaw = (kind: BikeSpawn['model']) => (kind === 'bicycle' ? 0 : MODEL_YAW);

const up = new Vector3(0, 1, 0);
const q = new Quaternion();

export function Motorbike({ spawn }: { spawn: BikeSpawn }) {
  const spec = SPECS[spawn.model];
  const body = useRef<RapierRigidBody>(null);
  const collider = useRef<RapierCollider>(null);
  const visual = useRef<Group>(null);
  const tilt = useRef<Group>(null);
  const kcc = useRef<KinematicCharacterController | null>(null);
  const { world, rapier } = useRapier();
  const models = usePropModels();
  // The model of the bike you got on (variants per kind), else the kind's default.
  const model = models?.[(spawn.variant ?? spawn.model) as keyof typeof models] ?? models?.[spawn.model];
  const riding = useGame((s) => s.mode === 'bike' && s.bikeId === spawn.id);
  const character = useGame((s) => s.character);
  const parts = useMemo<PersonParts>(() => ({ root: null, legL: null, legR: null, armL: null, armR: null }), []);
  /** Placed on the real ground yet (the spawn height is only groundY's smooth guess). */
  const settled = useRef(false);
  const st = useRef({ yaw: spawn.heading, speed: 0, steer: 0, lean: 0, pitch: 0, vy: 0, fallen: false });

  useEffect(() => {
    const c = world.createCharacterController(0.04);
    c.enableAutostep(0.35, 0.2, false);
    c.enableSnapToGround(0.5);
    c.setMaxSlopeClimbAngle((45 * Math.PI) / 180);
    // Don't shove cars around (a 250 kg bike was flipping parked cars): hitting one is a crash.
    c.setApplyImpulsesToDynamicBodies(false);
    kcc.current = c;
    return () => {
      world.removeCharacterController(c);
      kcc.current = null;
    };
  }, [world]);

  // Register for the player (get on / off), camera and HUD.
  useEffect(() => {
    const b = body.current;
    if (!b || !visual.current) return;
    const s = st.current;
    runtime.bikes.set(spawn.id, {
      id: spawn.id,
      body: b,
      object: visual.current,
      get yaw() {
        return s.yaw;
      },
      get speed() {
        return s.speed;
      },
      get fallen() {
        return s.fallen;
      },
      pedal: spawn.model === 'bicycle',
      pickUp() {
        s.fallen = false;
        s.lean = 0;
      },
    });
    return () => void runtime.bikes.delete(spawn.id);
  }, [spawn.id]);

  // R: back on its wheels (same key as the car flip).
  useEffect(
    () =>
      onKeyPress((code) => {
        if (code === 'KeyR' && useGame.getState().bikeId === spawn.id) {
          st.current.fallen = false;
          st.current.speed = 0;
        }
      }),
    [spawn.id],
  );

  useBeforePhysicsStep((w) => {
    const b = body.current;
    const col = collider.current;
    const c = kcc.current;
    if (!b || !col || !c) return;
    const dt = w.timestep;
    const s = st.current;
    const g = useGame.getState();
    const on = g.mode === 'bike' && g.bikeId === spawn.id && !g.paused && !s.fallen;
    const t = b.translation();
    if (!settled.current) {
      // Start resting on the actual collider: spawned into it, the controller popped the bike up
      // (a jump as you got on); spawned above it, it dropped.
      settled.current = true;
      const top = staticGroundTop(w, rapier, t.x, t.z, groundY(t.x, t.z), col);
      if (top !== undefined && Math.abs(top + BIKE_RIDE_Y - t.y) < 1.5) {
        const p = { x: t.x, y: top + BIKE_RIDE_Y, z: t.z };
        b.setTranslation(p, true);
        b.setNextKinematicTranslation(p);
        return;
      }
    }

    // Input.
    const throttle = on ? axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']) : 0;
    const steerIn = on ? axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']) : 0;
    const handbrake = on && keys.has('Space');
    const wet = t.y - BIKE_RIDE_Y < groundY(t.x, t.z) - 0.3 && inWater(g.world, t.x, t.z);
    let a = 0;
    if (wet) a = -Math.sign(s.speed) * Math.min(Math.abs(s.speed) / dt, 12);
    else if (throttle > 0) a = s.speed < -0.3 ? spec.brake : spec.accel * (1 - Math.max(0, s.speed) / spec.max);
    else if (throttle < 0) a = s.speed > 0.3 ? -spec.brake : -REVERSE * 2;
    else a = -Math.sign(s.speed) * Math.min(Math.abs(s.speed) / dt, on ? 1.2 : 6);
    if (handbrake) a = -Math.sign(s.speed) * Math.min(Math.abs(s.speed) / dt, spec.brake * 1.2);
    const before = s.speed;
    s.speed = Math.max(-REVERSE, Math.min(spec.max, s.speed + a * dt));
    if (Math.sign(before) !== Math.sign(s.speed) && throttle === 0) s.speed = 0;

    // Steering: tight at walking pace, gentle at speed (turn rate ~ v / radius, capped).
    s.steer += (steerIn - s.steer) * Math.min(1, dt * 6);
    const v = Math.abs(s.speed);
    const rate = Math.min(2.4, v / 3.2) * (1 - Math.min(0.55, v / 70));
    s.yaw += s.steer * rate * Math.sign(s.speed || 1) * dt;

    // Gravity + move.
    s.vy -= GRAVITY * dt;
    const fx = Math.cos(s.yaw);
    const fz = -Math.sin(s.yaw);
    const want = { x: fx * s.speed * dt, y: s.vy * dt, z: fz * s.speed * dt };
    c.computeColliderMovement(col, want, rapier.QueryFilterFlags.EXCLUDE_SENSORS, CAR_GROUPS);
    const m = c.computedMovement();
    // Riding up onto a car or a train (a traffic car shunting into you, or the box's edge climbing
    // its bodywork) made the bike look like it was flying: slide off anything that moves.
    let onMover = false;
    for (let i = 0; i < c.numComputedCollisions(); i++) {
      const hit = c.computedCollision(i);
      const other = hit?.collider?.parent();
      if (!hit || !other || other.isFixed() || hit.normal1.y < 0.5) continue;
      onMover = true;
      const o = other.translation();
      const dx = t.x - o.x;
      const dz = t.z - o.z;
      const l = Math.hypot(dx, dz) || 1;
      m.x += (dx / l) * 0.12;
      m.z += (dz / l) * 0.12;
    }
    if (onMover) m.y = Math.min(m.y, 0);
    // Grounded, or falling but held up (an edge the controller doesn't call ground): stop the fall
    // speed growing.
    else if (c.computedGrounded() || (want.y < -0.002 && m.y > want.y * 0.5)) s.vy = Math.max(s.vy, -1);
    // Blocked: lose the speed; a hard hit throws the rider off.
    const planned = Math.hypot(want.x, want.z);
    const moved = Math.hypot(m.x, m.z);
    if (planned > 0.01 && moved < planned * 0.4) {
      if (on && v > CRASH_SPEED) {
        s.fallen = true;
        damagePlayer(Math.min(20, 5 + (v - CRASH_SPEED) * 1.2));
        hooks.exitCar?.();
      }
      s.speed *= 0.2;
    }
    let nx = t.x + m.x;
    let nz = t.z + m.z;
    let ny = t.y + m.y;
    // Never below the ground on land (the ground collider only blocks from above).
    const gy = groundY(nx, nz);
    if (ny < gy + BIKE_RIDE_Y - 0.25 && !inWater(g.world, nx, nz)) {
      // Compare with the real collider, not the smooth groundY guess (see staticGroundTop).
      const top = staticGroundTop(w, rapier, nx, nz, gy, col);
      if (top === undefined || ny - BIKE_RIDE_Y < top - 0.15) {
        ny = (top ?? gy) + BIKE_RIDE_Y;
        s.vy = 0;
      }
    }
    if (!Number.isFinite(nx + ny + nz)) {
      nx = t.x;
      ny = t.y;
      nz = t.z;
    }
    b.setNextKinematicTranslation({ x: nx, y: ny, z: nz });
    b.setNextKinematicRotation(q.setFromAxisAngle(up, s.yaw));
  });

  useFrame((_, dt) => {
    const s = st.current;
    // Lean into turns (more with speed), nose up under hard acceleration; lie down when fallen.
    const leanTo = s.fallen ? 1.35 : -s.steer * Math.min(1, Math.abs(s.speed) / 10) * 0.55;
    s.lean += (leanTo - s.lean) * Math.min(1, dt * (s.fallen ? 8 : 5));
    const g = useGame.getState();
    const gas = g.mode === 'bike' && g.bikeId === spawn.id && (keys.has('KeyW') || keys.has('ArrowUp'));
    const pitchTo = !s.fallen && gas && s.speed > 0.5 && s.speed < 9 && spawn.model === 'motorbike' ? 0.16 : 0;
    s.pitch += (pitchTo - s.pitch) * Math.min(1, dt * 4);
    if (tilt.current) {
      tilt.current.rotation.x = s.lean;
      tilt.current.rotation.z = s.pitch;
    }
    if (riding) animateRide(parts);
  });

  return (
    <RigidBody
      ref={body}
      type="kinematicPosition"
      colliders={false}
      position={[spawn.p[0], groundY(spawn.p[0], spawn.p[1]) + BIKE_RIDE_Y + 0.05, spawn.p[1]]}
      rotation={[0, spawn.heading, 0]}
      userData={{ kind: 'bike', id: spawn.id }}
    >
      <CuboidCollider ref={collider} args={[0.95, 0.5, 0.32]} position={[0, 0.05, 0]} collisionGroups={CAR_GROUPS} />
      <group ref={visual} position={[0, -BIKE_RIDE_Y, 0]}>
        {/* Lean pivots on the tyres' contact line; the wheelie pivots on the back wheel. */}
        <group ref={tilt}>
          {model ? (
            <group rotation-y={modelYaw(spawn.model)}>
              {model.parts.map((p, i) => (
                <mesh key={i} geometry={p.geometry} material={p.material} castShadow receiveShadow />
              ))}
            </group>
          ) : (
            <SimpleBike />
          )}
          {riding && (
            <group position={[spec.seatX, spec.seat - 0.93, 0]}>
              <Person parts={parts} shirt="#e0642b" pants="#2a3448" skin="#c99a78" variant={character} />
            </group>
          )}
        </group>
      </group>
    </RigidBody>
  );
}

const DARK = new MeshStandardMaterial({ color: '#1b1b1d', roughness: 0.6, metalness: 0.4 });
const PAINT = new MeshStandardMaterial({ color: '#b3261e', roughness: 0.35, metalness: 0.5 });
const WHEEL = new TorusGeometry(0.3, 0.09, 8, 20);
const TANK = new BoxGeometry(1.1, 0.32, 0.3);

/** Stand-in while the model loads (or if it's missing). */
function SimpleBike() {
  return (
    <group>
      <mesh geometry={WHEEL} material={DARK} position={[0.68, 0.39, 0]} castShadow />
      <mesh geometry={WHEEL} material={DARK} position={[-0.68, 0.39, 0]} castShadow />
      <mesh geometry={TANK} material={PAINT} position={[0.05, 0.75, 0]} castShadow />
    </group>
  );
}
