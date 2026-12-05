import type { Collider, World } from '@dimforge/rapier3d-compat';
import type RAPIER from '@dimforge/rapier3d-compat';

/** How far above the terrain height the probe starts (below flyover decks, above any hill error). */
const PROBE_ABOVE = 3;
const PROBE_LEN = 9;

/**
 * Top of the static physics ground (terrain height-field, roads, kerbs) under (x, z), probing down
 * from just above `groundY`. Undefined if nothing static is there.
 *
 * `groundY` is a smooth bilinear guess; the real collider is triangulated and carved down near
 * water, so they can be a metre or more apart. Safety floors must compare against this, not
 * `groundY`, or they fight the physics (fall, get pushed up, fall again: the camera shakes and the
 * character is stuck in the air).
 */
export function staticGroundTop(
  world: World,
  rapier: typeof RAPIER,
  x: number,
  z: number,
  terrainY: number,
  exclude?: Collider,
): number | undefined {
  const from = terrainY + PROBE_ABOVE;
  const ray = new rapier.Ray({ x, y: from, z }, { x: 0, y: -1, z: 0 });
  const flags =
    rapier.QueryFilterFlags.EXCLUDE_SENSORS |
    rapier.QueryFilterFlags.EXCLUDE_DYNAMIC |
    rapier.QueryFilterFlags.EXCLUDE_KINEMATIC;
  const hit = world.castRay(ray, PROBE_LEN, false, flags, undefined, exclude);
  return hit ? from - hit.timeOfImpact : undefined;
}
