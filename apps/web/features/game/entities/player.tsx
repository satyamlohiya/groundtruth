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
import { isKnocked as isKnockedOrTaken } from '../scene/props/knock';
import { interior } from '../interiors/state';
import { animatePerson, Person, type PersonParts } from './models';
import { WATER_DEPTH } from '../scene/drape';
import { inWater } from '../water';
import { groundY } from '../terrain';
import { staticGroundTop } from '../physics-ground';
import { HELI_RANGE } from './helicopter';
import { BIKE_RANGE, modelYaw } from './motorbike';
import { parked, takeParked } from '../scene/props/knock';
import type { Placement } from '../scene/props/layout';
import type { BikeModel } from '../store';
import { bikeVariant, propModelsLoaded } from '../scene/prop-models';

/** Nearest rideable bike: one already in play, or a parked motorbike / scooter on the sidewalk. */
export function nearestBike(
  p: { x: number; z: number },
): { kind: 'bike'; id: number; dist: number } | { kind: 'parked'; pl: Placement; model: BikeModel; dist: number } | undefined {
  let best: ReturnType<typeof nearestBike>;
  for (const [id, b] of runtime.bikes) {
    const t = b.body.translation();
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d < BIKE_RANGE && (!best || d < best.dist)) best = { kind: 'bike', id, dist: d };
  }
  for (const [model, list] of [['motorbike', parked.motorbikes], ['scooter', parked.scooters], ['bicycle', parked.bicycles]] as const) {
    for (const pl of list) {
      const d = Math.hypot(pl.p[0] - p.x, pl.p[1] - p.z);
      if (d < BIKE_RANGE && (!best || d < best.dist) && !isKnockedOrTaken(pl)) best = { kind: 'parked', pl, model, dist: d };
    }
  }
  return best;
}

/** On-foot speeds (m/s): a natural walk, a run (Shift) and a sprint once Shift is held a moment. */
const WALK = 2.0;
const RUN = 5.6;
const SPRINT = 7.5;
const SPRINT_AFTER = 1.2;
const GRAVITY = 20;
const SWIM = 1.8;
/** Take-off speeds: ~0.7 m standing jump, a bit more when running. */
const JUMP = 5.2;
const JUMP_RUN = 5.6;
/** Punches / kicks turn you towards someone this close in front. */
const AIM_RANGE = 2.8;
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
): { kind: 'vehicle' | 'npc' | 'parked'; id: number; dist: number } | undefined {
  let best: { kind: 'vehicle' | 'npc' | 'parked'; id: number; dist: number } | undefined;
  // Parked cars along the kerb (id = index into runtime.parked).
  runtime.parked.forEach((c, i) => {
    const d = Math.hypot(c.p[0] - p.x, c.p[1] - p.z);
    if (d < ENTER_RANGE && (!best || d < best.dist)) best = { kind: 'parked', id: i, dist: d };
  });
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
  /** For the animation: on the ground, how fast the feet are actually moving, Shift held for. */
  const grounded = useRef(true);
  /** Held up by something last step (ground, or a ledge/edge too steep to count as ground). */
  const standing = useRef(true);
  const moveSpeed = useRef(0);
  const shiftFor = useRef(0);
  const spaceWas = useRef(false);
  /** Time of the last Space press: a tap shorter than a physics step still jumps (and a press just
   * before landing jumps on touchdown). */
  const jumpAt = useRef(-1e9);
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

  /**
   * Switch the on-foot body on / off (getting into / out of a vehicle). A disabled kinematic body
   * still blocked the car / bike you got into from the front (you had to reverse out of your own
   * invisible capsule), so it's also parked high above the map while you drive. Getting out puts it
   * back where it was; the exit code then moves it next to the vehicle.
   */
  const parkedAt = useRef<{ x: number; y: number; z: number } | null>(null);
  function setOnFoot(b: RapierRigidBody, on: boolean) {
    if (!on) {
      const t = b.translation();
      parkedAt.current = { x: t.x, y: t.y, z: t.z };
      b.setTranslation({ x: t.x, y: t.y + 2000, z: t.z }, false);
    } else if (parkedAt.current) {
      b.setTranslation(parkedAt.current, false);
      b.setNextKinematicTranslation(parkedAt.current);
      parkedAt.current = null;
    }
    b.setEnabled(on);
    collider.current?.setEnabled(on);
  }

  // Punch (left click / Z) and kick (right click / X), turning to face someone close in front.
  useEffect(
    () =>
      onKeyPress((code) => {
        if (code === 'Space') jumpAt.current = performance.now();
        const kind =
          code === 'Mouse0' || code === 'KeyZ' ? 'punch' : code === 'Mouse2' || code === 'KeyX' ? 'kick' : null;
        if (!kind) return;
        const s = useGame.getState();
        const b = body.current;
        const anim = parts.anim;
        if (!b || !anim || s.mode !== 'foot' || s.paused || s.status !== 'ready' || runtime.swimming) return;
        const wasAttacking = anim.attacking;
        if (!anim.attack(kind) || wasAttacking) return;
        const t = b.translation();
        // Aim along the stick if it's held, else the way you face.
        const f = axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']);
        const r = axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']);
        const yaw = runtime.cameraYaw;
        let ax = Math.cos(yaw) * f + Math.sin(yaw) * r;
        let az = -Math.sin(yaw) * f + Math.cos(yaw) * r;
        if (Math.hypot(ax, az) < 0.1) {
          ax = Math.cos(facing.current);
          az = -Math.sin(facing.current);
        }
        const target = runtime.melee?.target(t.x, t.z, ax, az, AIM_RANGE);
        facing.current = target ? Math.atan2(-(target.z - t.z), target.x - t.x) : Math.atan2(-az, ax);
      }),
    [parts],
  );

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
        if (s.mode === 'bike') {
          exitBike();
          return;
        }
        // The helicopter, if you're standing next to it.
        const heli = runtime.heli;
        const bp = b.translation();
        if (heli) {
          const t = heli.body.translation();
          if (Math.hypot(t.x - bp.x, t.z - bp.z) < HELI_RANGE && Math.abs(t.y - bp.y) < 4) {
            setOnFoot(b, false);
            s.set({ mode: 'heli', vehicleId: null });
            return;
          }
        }
        // A bike right next to you (closer than any car): get on, or take a parked one.
        const bike = nearestBike(bp);
        const carNear = nearestCar(new Vector3().copy(bp as Vector3));
        if (bike && (!carNear || bike.dist <= carNear.dist)) {
          let id: number;
          if (bike.kind === 'parked') {
            takeParked(bike.pl);
            id = s.addBike({ p: bike.pl.p, heading: bike.pl.yaw + modelYaw(bike.model), model: bike.model, variant: bikeVariant(bike.model, bike.pl.p, propModelsLoaded()) });
          } else {
            id = bike.id;
            runtime.bikes.get(id)?.pickUp();
          }
          setOnFoot(b, false);
          s.set({ mode: 'bike', bikeId: id });
          return;
        }
        const near = carNear;
        if (!near) return;
        let id = near.id;
        if (near.kind === 'parked') {
          // A parked car becomes a real one (same model and paint) and you get in. Not a crime here.
          const c = runtime.parked[near.id];
          if (!c) return;
          s.set({ parkedTaken: [...s.parkedTaken, c.key] });
          id = s.addVehicle({ p: c.p, heading: c.yaw, color: c.color, model: c.model, file: c.file });
        } else if (near.kind === 'npc') {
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
        setOnFoot(b, false);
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
    setOnFoot(b, true);
    b.setTranslation({ x, y, z }, true);
    b.setNextKinematicTranslation({ x, y, z });
    facing.current = h.yaw;
    vy.current = 0;
    s.set({ mode: 'foot', vehicleId: null });
  }

  /** Step off a bike on its left (or get thrown off it after a crash). */
  function exitBike() {
    const s = useGame.getState();
    const b = body.current;
    const bike = s.bikeId !== null ? runtime.bikes.get(s.bikeId) : undefined;
    if (!b || s.mode !== 'bike') return;
    if (bike) {
      const t = bike.body.translation();
      const h = bike.yaw;
      // Left of travel = (-sin h, -cos h) in x/z.
      const x = t.x - Math.sin(h) * 1.1;
      const z = t.z - Math.cos(h) * 1.1;
      const y = Math.max(t.y + 0.4, groundY(x, z) + 1);
      setOnFoot(b, true);
      b.setTranslation({ x, y, z }, true);
      b.setNextKinematicTranslation({ x, y, z });
      facing.current = h;
    } else setOnFoot(b, true);
    vy.current = 0;
    s.set({ mode: 'foot', bikeId: null });
  }

  /** Step out on the driver's (left) side. */
  function exitCar() {
    const s = useGame.getState();
    if (s.mode === 'heli') {
      exitHeli(true);
      return;
    }
    if (s.mode === 'bike') {
      exitBike();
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
    setOnFoot(b, true);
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
    const anim = parts.anim;
    const shift = keys.has('ShiftLeft') || keys.has('ShiftRight');
    shiftFor.current = shift && len > 0 ? shiftFor.current + dt : 0;
    const target =
      len > 0
        ? swimming
          ? SWIM
          : shift
            ? shiftFor.current > SPRINT_AFTER
              ? SPRINT
              : RUN
            : WALK
        : 0;
    // No turning mid-punch (the attack already faced its target).
    if (len > 0 && !anim?.attacking) {
      mx /= len;
      mz /= len;
      const want = Math.atan2(-mz, mx);
      let d = want - facing.current;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      facing.current += d * Math.min(1, dt * 12);
    } else if (len > 0) {
      mx /= len;
      mz /= len;
    }
    // Speed up gently (no instant sprint), slow down quicker.
    const k = target > speed.current ? 5 : 10;
    speed.current += (target - speed.current) * Math.min(1, dt * k);
    const scale = swimming ? 1 : (anim?.moveScale ?? 1);
    const sp = speed.current * scale;
    moveSpeed.current = len > 0 ? sp : 0;
    runtime.playerFacing = facing.current;
    runtime.playerSpeed = len > 0 ? sp : 0;
    const onGround = standing.current;
    const space = keys.has('Space') && !!input;
    if (swimming) {
      // Float with the head just above the water.
      vy.current = (surface - 0.55 - tNow.y) * 4;
    } else {
      if (onGround) {
        vy.current = Math.max(vy.current, -1);
        // One jump per press (holding Space doesn't bunny-hop), not in the middle of a punch.
        const pressed = (space && !spaceWas.current) || performance.now() - jumpAt.current < 150;
        if (pressed && input && !anim?.attacking) {
          jumpAt.current = -1e9;
          const running = len > 0 && speed.current > 3;
          vy.current = running ? JUMP_RUN : JUMP;
          anim?.jump(running, vy.current);
        }
      }
      vy.current -= GRAVITY * dt;
    }
    spaceWas.current = space;
    const desired = {
      x: (len > 0 ? mx : 0) * sp * dt,
      y: vy.current * dt,
      z: (len > 0 ? mz : 0) * sp * dt,
    };
    // Sensors (e.g. interior doorways that stop the camera) never block walking.
    c.computeColliderMovement(col, desired, rapier.QueryFilterFlags.EXCLUDE_SENSORS);
    const m = c.computedMovement();
    // Falling but blocked (on an edge or a ledge steeper than the climb angle, where the controller
    // doesn't report grounded): count it as standing. Otherwise the fall speed kept growing, the
    // fall animation never ended and jumping stopped working until you walked off.
    const blockedDown = desired.y < -0.002 && m.y > desired.y * 0.5;
    const blockedUp = desired.y > 0.002 && m.y < desired.y * 0.5;
    if (!swimming) {
      if (blockedDown) vy.current = Math.max(vy.current, -1);
      if (blockedUp) vy.current = Math.min(vy.current, 0);
    }
    standing.current = c.computedGrounded() || blockedDown;
    grounded.current = swimming || standing.current;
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
        if (wet) {
          ny = floor;
          vy.current = Math.max(vy.current, 0);
        } else {
          // groundY is only a smooth guess (the collider is carved near water, triangulated on
          // slopes): only push up if the real ground is above the feet, or there is none at all.
          // Pushing to groundY otherwise loops fall / push up / fall (shaking, stuck mid-jump).
          const top = staticGroundTop(w, rapier, nx, nz, g, col);
          if (top === undefined || ny - 0.88 < top - 0.15) {
            ny = (top ?? g) + 0.9;
            vy.current = Math.max(vy.current, 0);
          }
        }
      }
    }
    b.setNextKinematicTranslation({ x: nx, y: ny, z: nz });
  });

  useFrame((_, dt) => {
    if (!visual.current) return;
    visual.current.rotation.y = facing.current;
    if (useGame.getState().mode !== 'foot') return;
    const s = Math.min(dt, 0.1);
    phase.current += s * moveSpeed.current * 2.6;
    animatePerson(parts, s, { speed: moveSpeed.current, grounded: grounded.current, vy: vy.current }, phase.current, WALK);
    // Punches / kicks landing this frame.
    const anim = parts.anim;
    const b = body.current;
    if (!anim || !b) return;
    for (const h of anim.consumeHits()) {
      const t = b.translation();
      runtime.melee?.hit(t.x, t.z, Math.cos(facing.current), -Math.sin(facing.current), h.reach, h.kind, h.clip);
    }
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
