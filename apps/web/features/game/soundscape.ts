import { pointInRing, type Area, type World } from '@groundtruth/osm';
import { runtime } from './runtime';
import { groundY } from './terrain';
import { inWater } from './water';

/** What's around the listener, 0..1 each, for the ambient sound mix (see audio.ts). */
export interface Soundscape {
  /** Built-up: buildings near, weighted by height (city hum, crowds, distant sirens). */
  built: number;
  /** Parks, grass, woods and trees (birds by day, crickets at night). */
  green: number;
  /** Water close by (lapping). */
  water: number;
  /** Traffic you can hear: NPC cars, louder when close and fast. */
  traffic: number;
  /** Height above the ground (wind), 0 at street level, 1 at ~120 m. */
  altitude: number;
}

export const quietScape: Soundscape = { built: 0, green: 0, water: 0, traffic: 0, altitude: 0 };

type Box = { minX: number; maxX: number; minZ: number; maxZ: number; area: Area };
const GREEN = new Set(['park', 'grass', 'forest', 'cemetery', 'pitch']);
let greenCache: { world: World | null; boxes: Box[] } = { world: null, boxes: [] };

function greenAreas(world: World): Box[] {
  if (greenCache.world === world) return greenCache.boxes;
  const boxes = world.areas
    .filter((a) => GREEN.has(a.kind))
    .map((area) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const [x, z] of area.outer) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      return { minX, maxX, minZ, maxZ, area };
    });
  greenCache = { world, boxes };
  return boxes;
}

const inGreen = (boxes: Box[], x: number, z: number) =>
  boxes.some(
    (b) =>
      x >= b.minX &&
      x <= b.maxX &&
      z >= b.minZ &&
      z <= b.maxZ &&
      pointInRing([x, z], b.area.outer) &&
      !b.area.holes.some((h) => pointInRing([x, z], h)),
  );

/** Sample points around the listener: the spot itself, then rings at 15, 35 and 60 m. */
const RINGS: [number, number][] = [[0, 1]];
for (const [r, n] of [
  [15, 6],
  [35, 8],
  [60, 8],
] as const) {
  for (let i = 0; i < n; i++) RINGS.push([r, i / n]);
}

/** Slow part (buildings, areas, water): ~1 Hz. */
export function surveyPlace(
  world: World | undefined,
  x: number,
  z: number,
): Pick<Soundscape, 'built' | 'green' | 'water'> {
  if (!world) return { built: 0, green: 0, water: 0 };
  // Buildings within 80 m, by height (a 30 m block counts more than a shed).
  let mass = 0;
  for (const b of world.buildings) {
    const p = b.outer[0];
    if (!p) continue;
    const d2 = (p[0] - x) ** 2 + (p[1] - z) ** 2;
    if (d2 < 6400) mass += Math.min(40, b.height) * (1 - Math.sqrt(d2) / 80);
  }
  let trees = 0;
  for (const t of world.trees) if ((t[0] - x) ** 2 + (t[1] - z) ** 2 < 1600) trees++;
  const boxes = greenAreas(world);
  let green = 0;
  let wet = 0;
  let weight = 0;
  for (const [r, f] of RINGS) {
    const a = f * Math.PI * 2;
    const sx = x + Math.cos(a) * r;
    const sz = z + Math.sin(a) * r;
    const w = r === 0 ? 3 : 60 / (r + 20);
    weight += w;
    if (inGreen(boxes, sx, sz)) green += w;
    if (inWater(world, sx, sz)) wet += w;
  }
  return {
    // Calibrated on Soho (~76 buildings within 80 m, ~9 m tall in tile data) ≈ 0.75.
    built: Math.min(1, mass / 300),
    green: Math.min(1, green / weight + trees / 30),
    water: Math.min(1, (wet / weight) * 2.2),
  };
}

/** Fast part (traffic, height): every audio update. */
export function surveyMotion(
  x: number,
  y: number,
  z: number,
): Pick<Soundscape, 'traffic' | 'altitude'> {
  let traffic = 0;
  for (const n of runtime.npcs.values()) {
    const d = Math.hypot(n.p.x - x, n.p.z - z);
    if (d > 90) continue;
    traffic += (0.35 + Math.min(1, n.speed / 14)) * Math.min(1, (10 / Math.max(d, 4)) ** 1.4);
  }
  return {
    traffic: Math.min(1, traffic * 0.4),
    altitude: Math.max(0, Math.min(1, (y - groundY(x, z) - 4) / 120)),
  };
}
