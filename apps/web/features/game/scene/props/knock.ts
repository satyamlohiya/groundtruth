import { Matrix4, Quaternion, Vector3 } from 'three';
import type { Placement } from './layout';

/**
 * Street furniture that cars knock over (GTA style) instead of stopping dead on it: a hit prop
 * topples away from the car (tall posts pivot on their base, small things are flung along), the
 * car loses a little speed. Knocked props stay down for the session; they're keyed by position,
 * so they stay down when the layout is rebuilt as map tiles stream in.
 */

export type KnockKind = 'lamp' | 'signal' | 'sign' | 'bollard' | 'hydrant' | 'bin' | 'bench' | 'bicycle' | 'scooter' | 'motorbike' | 'planter';

export const KNOCK: Record<KnockKind, { r: number; tall: boolean; slow: number; damage: number; thump: number }> = {
  lamp: { r: 0.15, tall: true, slow: 0.16, damage: 3, thump: 6 },
  signal: { r: 0.12, tall: true, slow: 0.14, damage: 2, thump: 5 },
  sign: { r: 0.06, tall: true, slow: 0.03, damage: 0, thump: 2 },
  bollard: { r: 0.1, tall: true, slow: 0.1, damage: 1, thump: 4 },
  hydrant: { r: 0.2, tall: false, slow: 0.08, damage: 1, thump: 4 },
  bin: { r: 0.3, tall: false, slow: 0.03, damage: 0, thump: 2 },
  bench: { r: 0.85, tall: false, slow: 0.06, damage: 1, thump: 3 },
  bicycle: { r: 0.45, tall: false, slow: 0.02, damage: 0, thump: 2 },
  scooter: { r: 0.6, tall: false, slow: 0.08, damage: 1, thump: 4 },
  motorbike: { r: 0.65, tall: false, slow: 0.1, damage: 1, thump: 5 },
  planter: { r: 0.4, tall: false, slow: 0.12, damage: 2, thump: 5 },
};

interface Knock {
  /** performance.now() / 1000 when hit. */
  t0: number;
  /** Tipping axis (horizontal, perpendicular to the hit direction). */
  axis: Vector3;
  /** Where the base ends up relative to where it stood. */
  slide: Vector3;
  tall: boolean;
}

const knocks = new Map<string, Knock>();
export const knockState = { version: 0, last: -Infinity };

export const placeKey = (p: Placement) => `${p.p[0].toFixed(1)},${p.p[1].toFixed(1)}`;
/** Parked two-wheelers the player rode away on: no longer drawn or solid. */
const taken = new Set<string>();
export const isTaken = (p: Placement) => taken.has(placeKey(p));
/** Knocked over or ridden away (either way it no longer stands there). */
export const isKnocked = (p: Placement) => knocks.has(placeKey(p)) || taken.has(placeKey(p));

/** Parked motorbikes / scooters in the current layout, for "press F to ride". */
export const parked = { motorbikes: [] as Placement[], scooters: [] as Placement[], bicycles: [] as Placement[] };

/** The player took this parked bike: hide it (it becomes a rideable bike entity). */
export function takeParked(pl: Placement) {
  taken.add(placeKey(pl));
  knockState.version++;
}

/** Knock `pl` over, hit with velocity (vx, vz) m/s. */
export function knock(pl: Placement, tall: boolean, vx: number, vz: number) {
  const key = placeKey(pl);
  if (knocks.has(key)) return;
  const sp = Math.hypot(vx, vz) || 1;
  const dx = vx / sp;
  const dz = vz / sp;
  const fling = tall ? 0.4 : Math.min(7, sp * 0.35);
  knocks.set(key, {
    t0: performance.now() / 1000,
    axis: new Vector3(dz, 0, -dx),
    slide: new Vector3(dx * fling, 0, dz * fling),
    tall,
  });
  knockState.version++;
  knockState.last = performance.now() / 1000;
}

/** Seconds a fall takes (tall posts fall slower), so renderers know to keep updating. */
export const FALL_TIME = 1.1;
export const falling = () => performance.now() / 1000 - knockState.last < FALL_TIME + 0.1;

const rot = new Matrix4();
const q = new Quaternion();
const pivot = new Vector3();

/**
 * Turn an upright prop matrix (`out`, already composed) into its knocked-over pose, in place.
 * Returns false if the prop is standing.
 */
export function applyKnock(pl: Placement, baseY: number, out: Matrix4): boolean {
  const k = knocks.get(placeKey(pl));
  if (!k) return false;
  const t = performance.now() / 1000 - k.t0;
  const T = k.tall ? FALL_TIME : 0.55;
  const f = Math.min(1, t / T);
  // Accelerating fall for posts; small things tumble and skid to a stop.
  const angle = (Math.PI / 2 - 0.04) * (k.tall ? f * f : 1 - (1 - f) * (1 - f));
  const s = k.tall ? f : 1 - (1 - f) ** 2;
  pivot.set(pl.p[0] + k.slide.x * s, baseY + (k.tall ? 0 : 0.15 * Math.sin(f * Math.PI)), pl.p[1] + k.slide.z * s);
  // out = T(pivot) * R(axis, angle) * T(-base) * out
  rot.makeTranslation(-pl.p[0], -baseY, -pl.p[1]);
  out.premultiply(rot);
  out.premultiply(rot.makeRotationFromQuaternion(q.setFromAxisAngle(k.axis, angle)));
  out.premultiply(rot.makeTranslation(pivot.x, pivot.y, pivot.z));
  return true;
}
