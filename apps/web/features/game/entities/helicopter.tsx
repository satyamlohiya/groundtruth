'use client';

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import { CuboidCollider, RigidBody, useBeforePhysicsStep, useRapier, type RapierCollider, type RapierRigidBody } from '@react-three/rapier';
import type { KinematicCharacterController } from '@dimforge/rapier3d-compat';
import {
  BoxGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Quaternion,
  RingGeometry,
  SphereGeometry,
  Vector3,
  type Group,
  type Mesh,
  type Object3D,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BASE } from '@/lib/site';
import { trackedGltf } from '../load-progress';
import type { Vec2 } from '@groundtruth/osm';
import { axis } from '../input';
import { runtime, type HeliHandle } from '../runtime';
import { useGame } from '../store';
import { groundY } from '../terrain';

/** Body origin sits this far above the skids. */
export const HELI_SKID = 1.3;
/** How close you need to be to get in. */
export const HELI_RANGE = 7;

const MAX_FORWARD = 45; // m/s (~160 km/h)
const MAX_BACK = 12;
const CLIMB = 11; // m/s
const TURN = 1.3; // rad/s
const CEILING = 500; // m above the ground

const q = new Quaternion();
const up = new Vector3(0, 1, 0);

/**
 * A helicopter parked on a helipad near the start. F gets in / out (only when landed).
 * W/S forward / back, A/D turn, Space / E climb, Shift / Q descend; it holds its height when you let go.
 * Kinematic body moved by a character controller: slides along buildings, lands on roofs.
 */
export function Helicopter({ pad }: { pad: Vec2 }) {
  const body = useRef<RapierRigidBody>(null);
  const collider = useRef<RapierCollider>(null);
  const visual = useRef<Group>(null);
  const tilt = useRef<Group>(null);
  const mainRotor = useRef<Group>(null);
  const tailRotor = useRef<Group>(null);
  const disc = useRef<MeshBasicMaterial>(null);
  const kcc = useRef<KinematicCharacterController | null>(null);
  const { world, rapier } = useRapier();
  const padY = useMemo(() => groundY(pad[0], pad[1]), [pad]);
  const state = useRef<HeliHandle | null>(null);
  const input = useRef({ f: 0, turn: 0 });

  useEffect(() => {
    const c = world.createCharacterController(0.05);
    c.setApplyImpulsesToDynamicBodies(true);
    c.setMaxSlopeClimbAngle(0.6);
    kcc.current = c;
    if (body.current && visual.current) {
      state.current = { body: body.current, object: visual.current, vel: new Vector3(), yaw: Math.PI / 2, altitude: 0, rotor: 0 };
      runtime.heli = state.current;
    }
    return () => {
      world.removeCharacterController(c);
      kcc.current = null;
      runtime.heli = null;
    };
  }, [world]);

  useBeforePhysicsStep((w) => {
    const h = state.current;
    const b = body.current;
    const col = collider.current;
    const c = kcc.current;
    if (!h || !b || !col || !c) return;
    const dt = w.timestep;
    const s = useGame.getState();
    const piloted = s.mode === 'heli' && !s.paused;
    const t = b.translation();
    const ground = groundY(t.x, t.z);
    h.altitude = t.y - HELI_SKID - ground;

    // Rotor: ~2.5 s to spin up before it can lift; slower to wind down when parked.
    h.rotor += ((piloted ? 1 : 0) - h.rotor) * Math.min(1, dt * (piloted ? 0.9 : 0.3));
    const power = Math.max(0, Math.min(1, (h.rotor - 0.6) / 0.35));

    const f = piloted ? axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']) : 0;
    const turn = piloted ? axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']) : 0;
    const lift = piloted ? axis(['ShiftLeft', 'ShiftRight', 'KeyQ'], ['Space', 'KeyE']) : 0;
    input.current.f = f * power;
    input.current.turn = turn * power;
    const grounded = h.altitude < 0.2 || c.computedGrounded();

    if (!grounded || lift > 0) h.yaw += turn * TURN * power * dt;
    const airborne = !grounded || lift > 0;
    const want = airborne ? (f > 0 ? f * MAX_FORWARD : f * MAX_BACK) * power : 0;
    const fx = Math.cos(h.yaw);
    const fz = -Math.sin(h.yaw);
    // Inertia: it takes a few seconds to reach full speed or stop.
    const k = Math.min(1, dt * (grounded ? 4 : 0.8));
    h.vel.x += (fx * want - h.vel.x) * k;
    h.vel.z += (fz * want - h.vel.z) * k;

    // Vertical: climb / descend on input, otherwise hold height. Without power it sinks gently.
    let vy = lift * CLIMB * power;
    if (!piloted && !grounded) vy = -4;
    else if (power < 1 && !grounded) vy = Math.min(vy, -(1 - power) * 6);
    if (h.altitude > CEILING) vy = Math.min(vy, 0);
    h.vel.y += (vy - h.vel.y) * Math.min(1, dt * 2.5);
    if (grounded && h.vel.y < 0) h.vel.y = 0;

    c.computeColliderMovement(col, { x: h.vel.x * dt, y: h.vel.y * dt, z: h.vel.z * dt }, rapier.QueryFilterFlags.EXCLUDE_SENSORS);
    const m = c.computedMovement();
    // Blocked by a wall / roof: lose that part of the speed instead of pushing forever.
    if (dt > 0) {
      if (Math.abs(m.x) < Math.abs(h.vel.x * dt) * 0.5) h.vel.x = m.x / dt;
      if (Math.abs(m.z) < Math.abs(h.vel.z * dt) * 0.5) h.vel.z = m.z / dt;
    }
    const nx = t.x + m.x;
    const nz = t.z + m.z;
    const ny = Math.max(t.y + m.y, groundY(nx, nz) + HELI_SKID);
    b.setNextKinematicTranslation({ x: nx, y: ny, z: nz });
    b.setNextKinematicRotation(q.setFromAxisAngle(up, h.yaw));
  });

  useFrame((_, dt) => {
    const h = state.current;
    if (!h) return;
    // Nose dips when speeding up, banks into turns.
    if (tilt.current) {
      const pitchTo = -input.current.f * 0.16;
      const rollTo = -input.current.turn * 0.18 * Math.min(1, Math.hypot(h.vel.x, h.vel.z) / 15 + 0.3);
      tilt.current.rotation.z += (pitchTo - tilt.current.rotation.z) * Math.min(1, dt * 2.5);
      tilt.current.rotation.x += (rollTo - tilt.current.rotation.x) * Math.min(1, dt * 2.5);
    }
    if (mainRotor.current) mainRotor.current.rotation.y += h.rotor * dt * 38;
    if (tailRotor.current) tailRotor.current.rotation.z += h.rotor * dt * 70;
    if (disc.current) disc.current.opacity = Math.max(0, h.rotor - 0.5) * 0.16;
  });

  return (
    <>
      <Helipad pad={pad} y={padY} />
      <RigidBody ref={body} type="kinematicPosition" colliders={false} position={[pad[0], padY + HELI_SKID + 0.02, pad[1]]} rotation={[0, Math.PI / 2, 0]}>
        <CuboidCollider ref={collider} args={[2.6, 1.25, 1.05]} position={[0, -0.05, 0]} />
        <group ref={visual}>
          <group ref={tilt}>
            <HeliBody mainRotor={mainRotor} tailRotor={tailRotor} disc={disc} />
          </group>
        </group>
      </RigidBody>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Model: the Sketchfab EC135 (public/models/vehicles/helicopter.glb,   */
/* see tools/models/convert.py) with the procedural one as fallback.    */
/* ------------------------------------------------------------------ */

/** The GLB's main rotor hub sits this far forward of its centre; shift so it's over our origin (x = -0.1). */
const GLB_SHIFT_X = -2.42;

let heliGltf: Promise<Object3D | null> | null = null;
function loadHeli() {
  heliGltf ??= trackedGltf(new GLTFLoader(), `${BASE}/models/vehicles/helicopter.glb`)
    .then((g) => {
      g.scene.traverse((o) => {
        if ((o as Mesh).isMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      return g.scene;
    })
    .catch(() => null);
  return heliGltf;
}

function HeliBody(props: { mainRotor: RefObject<Group | null>; tailRotor: RefObject<Group | null>; disc: RefObject<MeshBasicMaterial | null> }) {
  const [scene, setScene] = useState<Object3D | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    loadHeli().then((s) => alive && setScene(s));
    return () => {
      alive = false;
    };
  }, []);
  // The rotor nodes become the spinning groups: wrap each in a group at its hub so rotating the
  // ref'd group spins it about the hub (main about y, tail about z, like the procedural model).
  const parts = useMemo(() => {
    if (!scene) return null;
    const root = scene.clone(true);
    const main = root.getObjectByName('rotor_main');
    const tail = root.getObjectByName('rotor_tail');
    if (!main || !tail) return null;
    return { root, main, tail };
  }, [scene]);
  if (scene === undefined) return null;
  if (!parts) return <HeliModel {...props} />;
  return <GlbHeli parts={parts} {...props} />;
}

function GlbHeli({
  parts,
  mainRotor,
  tailRotor,
  disc,
}: {
  parts: { root: Object3D; main: Object3D; tail: Object3D };
  mainRotor: RefObject<Group | null>;
  tailRotor: RefObject<Group | null>;
  disc: RefObject<MeshBasicMaterial | null>;
}) {
  // Hand the rotor objects to the shared spin code (it only touches rotation.y / rotation.z).
  useEffect(() => {
    (mainRotor as { current: Object3D | null }).current = parts.main;
    (tailRotor as { current: Object3D | null }).current = parts.tail;
  }, [parts, mainRotor, tailRotor]);
  return (
    <group position={[GLB_SHIFT_X, -HELI_SKID, 0]}>
      <primitive object={parts.root} />
      <mesh geometry={G.disc} position={[parts.main.position.x, parts.main.position.y + 0.15, parts.main.position.z]} renderOrder={2}>
        <meshBasicMaterial ref={disc} color="#1a1c1f" transparent opacity={0} depthWrite={false} side={DoubleSide} />
      </mesh>
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* Procedural fallback (metres, nose along +x, origin = fuselage centre)  */
/* ------------------------------------------------------------------ */

const paint = new MeshStandardMaterial({ color: '#f1f0ea', roughness: 0.35, metalness: 0.25 });
const stripe = new MeshStandardMaterial({ color: '#1d3557', roughness: 0.4, metalness: 0.3 });
const accent = new MeshStandardMaterial({ color: '#d62828', roughness: 0.4, metalness: 0.2 });
const dark = new MeshStandardMaterial({ color: '#25282c', roughness: 0.5, metalness: 0.6 });
const glass = new MeshPhysicalMaterial({ color: '#1b2a36', roughness: 0.05, metalness: 0.2, clearcoat: 1, transparent: true, opacity: 0.85 });
const blade = new MeshStandardMaterial({ color: '#2b2e33', roughness: 0.6, metalness: 0.4 });

const G = {
  body: new SphereGeometry(1, 24, 16).scale(2.1, 1.05, 1.0),
  canopy: new SphereGeometry(1, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.62).scale(1.25, 0.95, 0.92),
  stripe: new SphereGeometry(1.005, 24, 4, 0, Math.PI * 2, Math.PI * 0.52, Math.PI * 0.1).scale(2.1, 1.05, 1.0),
  boom: new CylinderGeometry(0.13, 0.26, 4.8, 12).rotateZ(Math.PI / 2),
  fin: new BoxGeometry(0.95, 1.25, 0.08),
  stab: new BoxGeometry(0.55, 0.05, 1.6),
  engine: new BoxGeometry(1.6, 0.45, 0.9),
  mast: new CylinderGeometry(0.09, 0.12, 0.45, 10),
  hub: new CylinderGeometry(0.22, 0.22, 0.12, 12),
  blade: new BoxGeometry(10.8, 0.04, 0.26),
  disc: new CircleGeometry(5.4, 48).rotateX(-Math.PI / 2),
  tailBlade: new BoxGeometry(0.07, 1.4, 0.14),
  skid: new CylinderGeometry(0.06, 0.06, 3.6, 8).rotateZ(Math.PI / 2),
  strut: new CylinderGeometry(0.05, 0.05, 0.8, 8),
  light: new SphereGeometry(0.07, 8, 6),
};

function HeliModel({
  mainRotor,
  tailRotor,
  disc,
}: {
  mainRotor: RefObject<Group | null>;
  tailRotor: RefObject<Group | null>;
  disc: RefObject<MeshBasicMaterial | null>;
}) {
  return (
    <group>
      <mesh geometry={G.body} material={paint} position={[0.2, 0.15, 0]} castShadow receiveShadow />
      <mesh geometry={G.stripe} material={stripe} position={[0.2, 0.15, 0]} />
      <mesh geometry={G.canopy} material={glass} position={[1.15, 0.2, 0]} rotation={[0, 0, -0.35]} castShadow />
      <mesh geometry={G.engine} material={paint} position={[-0.2, 1.05, 0]} castShadow />
      <mesh geometry={G.boom} material={paint} position={[-3.6, 0.45, 0]} castShadow />
      <mesh geometry={G.fin} material={accent} position={[-5.75, 1.0, 0]} rotation={[0, 0, -0.35]} castShadow />
      <mesh geometry={G.stab} material={accent} position={[-5.1, 0.45, 0]} castShadow />
      <mesh geometry={G.mast} material={dark} position={[-0.1, 1.45, 0]} />
      {/* Main rotor (two long blades = four), plus a faint blur disc once it's spinning. */}
      <group ref={mainRotor} position={[-0.1, 1.72, 0]}>
        <mesh geometry={G.hub} material={dark} />
        <mesh geometry={G.blade} material={blade} castShadow />
        <mesh geometry={G.blade} material={blade} rotation={[0, Math.PI / 2, 0]} castShadow />
      </group>
      <mesh geometry={G.disc} position={[-0.1, 1.74, 0]} renderOrder={2}>
        <meshBasicMaterial ref={disc} color="#1a1c1f" transparent opacity={0} depthWrite={false} side={DoubleSide} />
      </mesh>
      <group ref={tailRotor} position={[-5.85, 1.15, 0.12]}>
        <mesh geometry={G.tailBlade} material={blade} />
        <mesh geometry={G.tailBlade} material={blade} rotation={[0, 0, Math.PI / 2]} />
      </group>
      {/* Skids. */}
      {[0.85, -0.85].map((z) => (
        <group key={z}>
          <mesh geometry={G.skid} material={dark} position={[0.3, -HELI_SKID + 0.06, z]} castShadow />
          <mesh geometry={G.strut} material={dark} position={[1.0, -0.85, z * 0.85]} rotation={[z > 0 ? -0.25 : 0.25, 0, 0]} />
          <mesh geometry={G.strut} material={dark} position={[-0.5, -0.85, z * 0.85]} rotation={[z > 0 ? -0.25 : 0.25, 0, 0]} />
        </group>
      ))}
      {/* Navigation lights: red on the left (-z, left of +x travel), green on the right (+z). */}
      <mesh geometry={G.light} position={[0.3, 0.2, -1.02]}>
        <meshBasicMaterial color={new Color('#ff2a14').multiplyScalar(2)} toneMapped={false} />
      </mesh>
      <mesh geometry={G.light} position={[0.3, 0.2, 1.02]}>
        <meshBasicMaterial color={new Color('#1dff6a').multiplyScalar(2)} toneMapped={false} />
      </mesh>
    </group>
  );
}

/** Painted helipad: dark disc, yellow ring and a white H, flat on the ground. */
function Helipad({ pad, y }: { pad: Vec2; y: number }) {
  const geo = useMemo(
    () => ({
      disc: new CircleGeometry(7.6, 48).rotateX(-Math.PI / 2),
      ring: new RingGeometry(6.6, 7.2, 48).rotateX(-Math.PI / 2),
      bar: new BoxGeometry(0.9, 0.01, 5.2),
      mid: new BoxGeometry(2.6, 0.01, 0.9),
    }),
    [],
  );
  const flat = { depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 };
  return (
    <group position={[pad[0], y + 0.07, pad[1]]}>
      <mesh geometry={geo.disc} renderOrder={-14} receiveShadow>
        <meshStandardMaterial color="#3a3d40" roughness={0.9} {...flat} />
      </mesh>
      <mesh geometry={geo.ring} renderOrder={-13} receiveShadow>
        <meshStandardMaterial color="#f2c12e" roughness={0.7} {...flat} />
      </mesh>
      {/* "H" reads correctly when approaching from the south. */}
      <mesh geometry={geo.bar} position={[-1.3, 0, 0]} renderOrder={-13}>
        <meshStandardMaterial color="#f4f1ea" roughness={0.7} {...flat} />
      </mesh>
      <mesh geometry={geo.bar} position={[1.3, 0, 0]} renderOrder={-13}>
        <meshStandardMaterial color="#f4f1ea" roughness={0.7} {...flat} />
      </mesh>
      <mesh geometry={geo.mid} renderOrder={-13}>
        <meshStandardMaterial color="#f4f1ea" roughness={0.7} {...flat} />
      </mesh>
    </group>
  );
}
