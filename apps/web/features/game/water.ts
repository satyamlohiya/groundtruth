import { pointInRing, type World } from '@groundtruth/osm';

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

/** True if (x, z) is on a river / lake / sea. */
export function inWater(world: World | undefined, x: number, z: number): boolean {
  if (!world) return false;
  for (const r of ringsFor(world)) {
    if (x < r.minX || x > r.maxX || z < r.minZ || z > r.maxZ) continue;
    if (pointInRing([x, z], r.outer) && !r.holes.some((h) => pointInRing([x, z], h))) return true;
  }
  return false;
}
