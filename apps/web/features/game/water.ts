import { closestOnSegment, pointInRing, type Road, type Vec2, type World } from '@groundtruth/osm';
import { SIDEWALK } from './scene/geometry';

/** Water areas with bounding boxes, for fast "is this point in water?" checks. */
let cache: { world: World | null; rings: { minX: number; maxX: number; minZ: number; maxZ: number; outer: [number, number][]; holes: [number, number][][] }[] } = {
  world: null,
  rings: [],
};

function ringsFor(world: World) {
  if (cache.world === world) return cache.rings;
  const rings = world.areas
    .filter((a) => a.kind === 'water')
    .map((a) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const [x, z] of a.outer) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      return { minX, maxX, minZ, maxZ, outer: a.outer, holes: a.holes };
    });
  cache = { world, rings };
  return rings;
}

/**
 * Roads (with their sidewalks) are always dry land: map water outlines are simplified and often
 * overlap a riverside road or a bridge, which would make you swim (or sink) on the road.
 */
export class RoadMask {
  private grid = new Map<string, { a: Vec2; b: Vec2; r: number }[]>();
  private readonly cell = 25;

  constructor(roads: Road[], margin = 0) {
    for (const road of roads) {
      if (road.kind === 'rail') continue;
      const r = road.width / 2 + (road.sidewalk ? SIDEWALK : 0) + margin;
      for (let i = 1; i < road.points.length; i++) {
        const a = road.points[i - 1]!;
        const b = road.points[i]!;
        const x0 = Math.floor((Math.min(a[0], b[0]) - r) / this.cell);
        const x1 = Math.floor((Math.max(a[0], b[0]) + r) / this.cell);
        const z0 = Math.floor((Math.min(a[1], b[1]) - r) / this.cell);
        const z1 = Math.floor((Math.max(a[1], b[1]) + r) / this.cell);
        for (let x = x0; x <= x1; x++) {
          for (let z = z0; z <= z1; z++) {
            const k = `${x},${z}`;
            let list = this.grid.get(k);
            if (!list) this.grid.set(k, (list = []));
            list.push({ a, b, r });
          }
        }
      }
    }
  }

  covers(x: number, z: number): boolean {
    const list = this.grid.get(`${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`);
    if (!list) return false;
    for (const s of list) if (closestOnSegment([x, z], s.a, s.b).d2 < s.r * s.r) return true;
    return false;
  }
}

let maskCache: { world: World | null; mask: RoadMask | null } = { world: null, mask: null };
function roadMask(world: World) {
  if (maskCache.world !== world) maskCache = { world, mask: new RoadMask(world.roads, 0.5) };
  return maskCache.mask!;
}

/** True if (x, z) is on a river / lake / sea (never on a road or bridge). */
export function inWater(world: World | undefined, x: number, z: number): boolean {
  if (!world) return false;
  if (roadMask(world).covers(x, z)) return false;
  for (const r of ringsFor(world)) {
    if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ) continue;
    if (pointInRing([x, z], r.outer) && !r.holes.some((h) => pointInRing([x, z], h))) return true;
  }
  return false;
}
