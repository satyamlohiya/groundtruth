import { create } from 'zustand';
import type { Vec2 } from '@groundtruth/osm';

/** A way into a named place: on the street side of its front wall, below its sign. */
export interface Entrance {
  name: string;
  cls: string;
  /** Point on the pavement just outside the door (local metres). */
  p: Vec2;
  /** Outward wall normal (towards the street). */
  n: Vec2;
}

/** Interiors sit this far below the city so they never touch it. */
export const INTERIOR_Y = -400;

/** The place the player is currently inside, or null. */
export const useInterior = create<{ inside: Entrance | null; set: (e: Entrance | null) => void }>((set) => ({
  inside: null,
  set: (inside) => set({ inside }),
}));

/**
 * Imperative hooks shared with the player and camera (no React re-render per frame):
 * `teleport` is installed by the player; `snapYaw` makes the camera turn instantly.
 */
export const interior = {
  active: false,
  teleport: null as ((x: number, y: number, z: number, yaw: number) => void) | null,
  snapYaw: null as number | null,
};
