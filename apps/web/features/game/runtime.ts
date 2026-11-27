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

export const runtime = {
  /** Player (on foot) body + visual. */
  playerBody: null as RapierRigidBody | null,
  playerObject: null as Object3D | null,
  vehicles: new Map<number, VehicleHandle>(),
  npcs: new Map<number, NpcCarState>(),
  /** What the camera follows and where it is (world space). */
  focus: new Vector3(),
  focusVelocity: new Vector3(),
  cameraYaw: 0,
  /** The player is swimming (on foot in water). */
  swimming: false,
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
