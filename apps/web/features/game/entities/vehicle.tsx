'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { CAR_GROUPS } from '../groups';
import {
  CuboidCollider,
  RigidBody,
  useBeforePhysicsStep,
  useRapier,
  type ContactForcePayload,
  type RapierRigidBody,
} from '@react-three/rapier';
import type {
  DynamicRayCastVehicleController,
  World as RapierWorld,
} from '@dimforge/rapier3d-compat';
import { Euler, Quaternion, type Group, type InstancedMesh, Matrix4, Vector3, Color, type Object3D } from 'three';
import { axis, keys, onKeyPress } from '../input';
import { runtime } from '../runtime';
import { useGame, type VehicleSpawn } from '../store';
import {
  addWanted,
  damageCar,
  damagePlayer,
  hooks,
  markWrecked,
  trafficCrash,
  useStatus,
} from '../wanted';
import { CAR, CarBody, Wheel, useRealCars } from './models';
import { groundY } from '../terrain';
import { inWater } from '../water';

export const MASS = 1200;
export const ENGINE = 4200; // N per driven (rear) wheel
export const REVERSE = 2400;
export const BRAKE = 28; // max braking impulse per wheel per step
const DRAG = 0.42; // quadratic air drag coefficient (N per (m/s)^2)
const ROLLING = 14; // N per m/s
/** Contact force (N) below which bumps don't hurt. */
const CRASH_FORCE = 160_000;

export const WHEELS = [
  { x: CAR.wheelX, z: CAR.wheelZ, front: true },
  { x: CAR.wheelX, z: -CAR.wheelZ, front: true },
  { x: -CAR.wheelX, z: CAR.wheelZ, front: false },
  { x: -CAR.wheelX, z: -CAR.wheelZ, front: false },
];

const tmpQ = new Quaternion();
const tmpE = new Euler();

/** Ray-cast vehicle controller with the game's suspension/tyre setup (player cars and police). */
export function createCarController(
  world: RapierWorld,
  body: RapierRigidBody,
): DynamicRayCastVehicleController {
  const c = world.createVehicleController(body);
  for (const w of WHEELS) {
    c.addWheel(
      { x: w.x, y: CAR.wheelY, z: w.z },
      { x: 0, y: -1, z: 0 },
      { x: 0, y: 0, z: 1 },
      CAR.suspensionRest,
      CAR.wheelRadius,
    );
  }
  for (let i = 0; i < WHEELS.length; i++) {
    c.setWheelSuspensionStiffness(i, 26);
    c.setWheelSuspensionCompression(i, 2.4);
    c.setWheelSuspensionRelaxation(i, 3.2);
    c.setWheelMaxSuspensionTravel(i, 0.3);
    c.setWheelMaxSuspensionForce(i, 80000);
    c.setWheelFrictionSlip(i, WHEELS[i]!.front ? 3.2 : 2.9);
    c.setWheelSideFrictionStiffness(i, 1);
  }
  return c;
}

/** Drive the wheels for one physics step. */
export function driveCar(
  c: DynamicRayCastVehicleController,
  b: RapierRigidBody,
  dt: number,
  input: { engine: number; brake: number; steer: number; handbrake?: boolean },
) {
  // In water (the physics ground is carved under rivers/lakes/sea): the engine floods and water
  // drag stops the car. groundY gives the water surface there (the visual level).
  const t = b.translation();
  const g = groundY(t.x, t.z);
  // Stuck under the ground on land (the ground collider only blocks from above, and a chunk can be
  // rebuilt under a car): lift it back onto the road.
  if (t.y < g - 0.6 && !inWater(useGame.getState().world, t.x, t.z)) {
    const v = b.linvel();
    b.setTranslation({ x: t.x, y: g + 1.1, z: t.z }, true);
    b.setLinvel({ x: v.x, y: 0, z: v.z }, true);
  }
  const submerged = t.y < g - 0.35;
  if (submerged) input = { ...input, engine: 0 };
  for (let i = 0; i < 4; i++) {
    const front = WHEELS[i]!.front;
    c.setWheelSteering(i, front ? input.steer : 0);
    c.setWheelEngineForce(i, front ? 0 : input.engine);
    c.setWheelBrake(i, input.handbrake && !front ? BRAKE * 1.5 : input.brake);
    // Handbrake turns: rear wheels lose side grip.
    c.setWheelSideFrictionStiffness(i, input.handbrake && !front ? 0.35 : 1);
  }
  c.updateVehicle(dt, undefined, CAR_GROUPS);
  // Air drag + rolling resistance.
  const v = b.linvel();
  const sp = Math.hypot(v.x, v.z);
  if (sp > 0.01) {
    const f = (DRAG * sp * sp + ROLLING * sp + (submerged ? 2500 * sp : 0)) * dt;
    b.applyImpulse({ x: (-v.x / sp) * f, y: 0, z: (-v.z / sp) * f }, true);
  }
}

/** Wheel visuals from the controller. */
export function syncWheels(c: DynamicRayCastVehicleController, wheels: (Group | null)[]) {
  for (let i = 0; i < 4; i++) {
    const g = wheels[i];
    if (!g) continue;
    const w = WHEELS[i]!;
    const len = c.wheelSuspensionLength(i) ?? CAR.suspensionRest;
    g.position.set(w.x, CAR.wheelY - len, w.z);
    g.rotation.set(0, c.wheelSteering(i) ?? 0, -(c.wheelRotation(i) ?? 0), 'YXZ');
  }
}

/** Chassis box with a low centre of mass so cars don't roll easily. */
export function ChassisCollider() {
  return (
    <CuboidCollider
      args={[CAR.halfLength, 0.5, CAR.halfWidth]}
      position={[0, 0.12, 0]}
      friction={0.3}
      restitution={0.1}
      collisionGroups={CAR_GROUPS}
      massProperties={{
        mass: MASS,
        centerOfMass: { x: 0, y: -0.45, z: 0 },
        principalAngularInertia: { x: 550, y: 2300, z: 2100 },
        angularInertiaLocalFrame: { x: 0, y: 0, z: 0, w: 1 },
      }}
    />
  );
}

/** Crash damage for the car `id` from a contact-force event; returns damage dealt. */
export function crashDamage(id: number, p: ContactForcePayload, isPlayerCar: boolean): number {
  const f = p.totalForceMagnitude;
  if (f < CRASH_FORCE) return 0;
  // Cars are tough: a hard crash takes at most 12 % (it took 45 %, so two hits set a car on fire).
  // Smoke starts below 50 % and flames below 20 %: about 4 hard crashes to smoke, 7 to burn.
  const dmg = Math.min(12, (f - CRASH_FORCE) / 80_000);
  damageCar(id, dmg);
  if (isPlayerCar) {
    damagePlayer(dmg * 0.35);
    const kind = (p.other.rigidBody?.userData as { kind?: string } | undefined)?.kind;
    if (kind === 'police') addWanted(1, 4000);
    else if (kind === 'npc' && dmg > 4) trafficCrash();
  }
  return dmg;
}

/** A drivable car: dynamic chassis + Rapier ray-cast vehicle controller. */
export function Vehicle({ spawn }: { spawn: VehicleSpawn }) {
  const realCars = useRealCars();
  const body = useRef<RapierRigidBody>(null);
  const root = useRef<Group>(null);
  const wheelRefs = useRef<(Group | null)[]>([]);
  const ctrl = useRef<DynamicRayCastVehicleController | null>(null);
  const steer = useRef(0);
  const { world } = useRapier();
  const health = useStatus((s) => s.carHealth[spawn.id] ?? 100);
  const wrecked = useStatus((s) => !!s.wrecked[spawn.id]);

  useEffect(() => {
    const b = body.current;
    if (!b) return;
    const c = createCarController(world, b);
    ctrl.current = c;
    if (process.env.NODE_ENV !== 'production')
      (window as unknown as { __game: { world?: unknown } }).__game.world = world;
    runtime.vehicles.set(spawn.id, { body: b, controller: c, object: root.current! });
    return () => {
      runtime.vehicles.delete(spawn.id);
      world.removeVehicleController(c);
      ctrl.current = null;
    };
  }, [world, spawn.id]);

  // Blow up at zero health: a shove, a flash, and anyone inside is thrown out and hurt.
  useEffect(() => {
    if (health > 0 || wrecked) return;
    markWrecked(spawn.id);
    const b = body.current;
    b?.applyImpulse(
      { x: (Math.random() - 0.5) * 3000, y: 9000, z: (Math.random() - 0.5) * 3000 },
      true,
    );
    b?.applyTorqueImpulse(
      { x: (Math.random() - 0.5) * 2500, y: 0, z: (Math.random() - 0.5) * 2500 },
      true,
    );
    const s = useGame.getState();
    if (s.mode === 'car' && s.vehicleId === spawn.id) {
      hooks.exitCar?.();
      damagePlayer(60);
    }
  }, [health, wrecked, spawn.id]);

  // R: put the car back on its wheels.
  useEffect(
    () =>
      onKeyPress((code) => {
        const b = body.current;
        if (code !== 'KeyR' || !b || useGame.getState().vehicleId !== spawn.id) return;
        const t = b.translation();
        const r = b.rotation();
        tmpE.setFromQuaternion(tmpQ.set(r.x, r.y, r.z, r.w), 'YXZ');
        b.setTranslation({ x: t.x, y: t.y + 1.2, z: t.z }, true);
        b.setRotation(tmpQ.setFromEuler(tmpE.set(0, tmpE.y, 0)), true);
        b.setLinvel({ x: 0, y: 0, z: 0 }, true);
        b.setAngvel({ x: 0, y: 0, z: 0 }, true);
      }),
    [spawn.id],
  );

  useBeforePhysicsStep((w) => {
    const c = ctrl.current;
    const b = body.current;
    if (!c || !b) return;
    const s = useGame.getState();
    const driving = s.vehicleId === spawn.id && s.mode === 'car' && !s.paused && !wrecked;
    const speed = c.currentVehicleSpeed();
    const dt = w.timestep;

    let engine = 0;
    let brake = 0;
    let handbrake = false;
    let steerTarget = 0;
    if (driving) {
      const throttle = axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']);
      steerTarget = axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']);
      handbrake = keys.has('Space');
      // A badly damaged engine loses power.
      const power = health < 20 ? 0.45 : health < 50 ? 0.8 : 1;
      if (throttle > 0) {
        if (speed < -0.5) brake = BRAKE;
        else engine = ENGINE * power;
      } else if (throttle < 0) {
        if (speed > 0.5) brake = BRAKE;
        else engine = -REVERSE * power;
      } else {
        brake = 0.6; // engine braking
      }
    } else {
      brake = wrecked ? 20 : 6;
    }

    // Less steering lock at speed, smoothed.
    const maxSteer = 0.62 * (1 - Math.min(Math.abs(speed) / 45, 0.62));
    steer.current += (steerTarget * maxSteer - steer.current) * Math.min(1, dt * 9);
    driveCar(c, b, dt, { engine, brake, steer: steer.current, handbrake });
  });

  useFrame(() => {
    if (ctrl.current) syncWheels(ctrl.current, wheelRefs.current);
  });

  return (
    <RigidBody
      ref={body}
      colliders={false}
      position={[spawn.p[0], groundY(spawn.p[0], spawn.p[1]) + 1.1, spawn.p[1]]}
      rotation={[0, spawn.heading, 0]}
      canSleep={false}
      ccd
      linearDamping={0.05}
      angularDamping={0.6}
      userData={{ kind: 'vehicle', id: spawn.id }}
      onContactForce={(p) => {
        const s = useGame.getState();
        crashDamage(spawn.id, p, s.mode === 'car' && s.vehicleId === spawn.id);
      }}
    >
      <ChassisCollider />
      <group ref={root}>
        <CarBody color={wrecked ? '#1c1a19' : spawn.color} model={spawn.model} file={spawn.file} />
        {WHEELS.map((w, i) => (
          <Wheel
            key={i}
            side={w.z > 0 ? 1 : -1}
            ref={(g) => void (wheelRefs.current[i] = g)}
            visible={!realCars}
          />
        ))}
        <DamageFx health={health} wrecked={wrecked} />
      </group>
    </RigidBody>
  );
}

const PUFFS = 14;
const m4 = new Matrix4();
const pos = new Vector3();
const firePos = new Vector3();
const scl = new Vector3();
const q0 = new Quaternion();
const smokeCol = new Color();

/** Smoke from the bonnet below 50 % health, flames below 20 %, a burnt-out smoulder when wrecked. */
export function DamageFx({ health, wrecked }: { health: number; wrecked: boolean }) {
  const smoke = useRef<InstancedMesh>(null);
  const fire = useRef<InstancedMesh>(null);
  const seeds = useMemo(
    () =>
      Array.from({ length: PUFFS }, (_, i) => ({
        phase: i / PUFFS,
        dx: Math.random() - 0.5,
        dz: Math.random() - 0.5,
      })),
    [],
  );
  const smoking = health < 50 || wrecked;
  const burning = (health < 20 && !wrecked) || wrecked;
  const flash = useRef(0);
  // Where the fire light sits (the scene has one shared fire light, see runtime.fx: adding a light
  // would change the light count and rebuild every shader).
  const light = useRef<Object3D>(null);
  useEffect(() => {
    if (wrecked) flash.current = 1;
  }, [wrecked]);

  useFrame((state, dt) => {
    const t = state.clock.elapsedTime;
    const heavy = wrecked || health < 20;
    if (smoke.current) {
      seeds.forEach((s, i) => {
        const k = (t * (heavy ? 0.7 : 0.45) + s.phase) % 1;
        pos.set(1.5 + s.dx * 0.5 - k * 1.2, 0.5 + k * (heavy ? 4 : 2.6), s.dz * 0.6 + k * s.dz);
        const size = 0.25 + k * (heavy ? 1.3 : 0.8);
        m4.compose(pos, q0, scl.set(size, size, size));
        smoke.current!.setMatrixAt(i, m4);
        smoke.current!.setColorAt(i, smokeCol.setScalar((heavy ? 0.12 : 0.55) * (1 - k * 0.4)));
      });
      smoke.current.instanceMatrix.needsUpdate = true;
      if (smoke.current.instanceColor) smoke.current.instanceColor.needsUpdate = true;
    }
    if (fire.current) {
      seeds.slice(0, 8).forEach((s, i) => {
        const k = (t * 1.6 + s.phase * 1.7) % 1;
        pos.set(1.4 + s.dx * 0.8, 0.45 + k * 1.1, s.dz * 1.1);
        const size = 0.35 * (1 - k) + 0.05;
        m4.compose(pos, q0, scl.set(size, size * 1.6, size));
        fire.current!.setMatrixAt(i, m4);
      });
      fire.current.instanceMatrix.needsUpdate = true;
    }
    if (light.current) {
      flash.current = Math.max(0, flash.current - dt * 0.8);
      const intensity = flash.current * 400 + (burning ? 6 + Math.sin(t * 23) * 2 : 0);
      if (intensity > runtime.fx.intensity) {
        light.current.getWorldPosition(firePos);
        Object.assign(runtime.fx, { x: firePos.x, y: firePos.y, z: firePos.z, intensity });
      }
    }
  });

  if (!smoking) return null;
  return (
    <>
      <instancedMesh ref={smoke} args={[undefined, undefined, PUFFS]} frustumCulled={false}>
        <icosahedronGeometry args={[1, 0]} />
        <meshStandardMaterial
          color="#ffffff"
          transparent
          opacity={0.55}
          depthWrite={false}
          roughness={1}
        />
      </instancedMesh>
      {burning && (
        <>
          <instancedMesh ref={fire} args={[undefined, undefined, 8]} frustumCulled={false}>
            <octahedronGeometry args={[1, 0]} />
            <meshBasicMaterial
              color="#ff7a1a"
              toneMapped={false}
              transparent
              opacity={0.9}
              depthWrite={false}
            />
          </instancedMesh>
          <object3D ref={light} position={[1.4, 1.2, 0]} />
        </>
      )}
    </>
  );
}
