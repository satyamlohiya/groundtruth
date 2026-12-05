import type { RapierRigidBody } from '@react-three/rapier';
import type { DynamicRayCastVehicleController } from '@dimforge/rapier3d-compat';
import { Object3D, Vector3 } from 'three';

/**
 * Per-frame shared state that must not go through React: positions, physics handles.
 * Components write here every frame; others read it.
 */
export interface VehicleHandle {
  body: RapierRigidBody;
  controller: DynamicRayCastVehicleController;
  /** Visual root (interpolated), for the camera. */
  object: Object3D;
}

export interface NpcCarState {
  /** Live position / heading used by others for avoidance and carjacking. */
  p: Vector3;
  heading: number;
  speed: number;
  color: string;
  model: import('./store').CarModel;
  /** Set by the player to take over this car. */
  hijack?: boolean;
}

export interface HeliHandle {
  body: RapierRigidBody;
  /** Visual root, for the camera. */
  object: Object3D;
  /** World velocity m/s. */
  vel: Vector3;
  yaw: number;
  /** Height of the skids above the ground (m). */
  altitude: number;
  /** Rotor speed 0..1 (spins up when someone's in, down when parked). */
  rotor: number;
}

export interface BikeHandle {
  id: number;
  body: RapierRigidBody;
  /** Visual root, for the camera. */
  object: Object3D;
  readonly yaw: number;
  /** Signed speed along the heading, m/s. */
  readonly speed: number;
  /** Lying on its side after a crash. */
  readonly fallen: boolean;
  /** Pedalled (no engine sound). */
  readonly pedal: boolean;
  /** Stand it back up (getting on a fallen bike). */
  pickUp(): void;
}

export const runtime = {
  /** Player (on foot) body + visual. */
  playerBody: null as RapierRigidBody | null,
  playerObject: null as Object3D | null,
  vehicles: new Map<number, VehicleHandle>(),
  heli: null as HeliHandle | null,
  bikes: new Map<number, BikeHandle>(),
  /** The one shared fire light (world position, intensity): the brightest burning car this frame claims it. */
  fx: { x: 0, y: -100, z: 0, intensity: 0 },
  /** Parked cars near the player (static scenery until you get into one). */
  parked: [] as { key: string; p: [number, number]; yaw: number; file: string; color: string; model: import('./store').CarModel }[],
  npcs: new Map<number, NpcCarState>(),
  /** What the camera follows and where it is (world space). */
  focus: new Vector3(),
  focusVelocity: new Vector3(),
  cameraYaw: 0,
  /** On foot: which way the player faces and how fast they move (m/s), for the follow camera. */
  playerFacing: 0,
  playerSpeed: 0,
  /** The player is swimming (on foot in water). */
  swimming: false,
  /** Registered by the pedestrians so the player's punches and kicks can aim at and hit people. */
  melee: null as null | {
    /** Nearest standing person within `range` m ahead of (x, z) facing (fx, fz). */
    target(x: number, z: number, fx: number, fz: number, range: number): { x: number; z: number } | null;
    /** A blow from (x, z) towards (fx, fz) reaching `reach` m; returns how many people it hit. */
    hit(x: number, z: number, fx: number, fz: number, reach: number, kind: 'punch' | 'kick', clip: string): number;
  },
  /** Which way the player (and camera) faces at the start: towards the chosen place. */
  startYaw: 0,
  /** Streams map tiles around the player (tile source only). */
  streamer: null as import('./streaming').WorldStreamer | null,
  landmarks: null as import('./landmarks-stream').LandmarkStreamer | null,
};

// Dev-only handle for debugging from the browser console / automated checks.
if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
  (window as unknown as { __game?: unknown }).__game = { runtime };
}
