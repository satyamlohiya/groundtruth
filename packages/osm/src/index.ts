export * from './types.ts';
export * from './projection.ts';
export * from './geom.ts';
export * from './tags.ts';
export * from './multipolygon.ts';
export * from './overpass.ts';
export * from './world.ts';
export * from './graph.ts';
export * from './route.ts';
export * from './stitch.ts';
export * from './regularize.ts';
export * from './bridges.ts';
export * from './tiles.ts';
export * from './spatial.ts';
export * from './landmarks.ts';
export * from './mapillary.ts';

import { buildQuery, fetchOverpass, type FetchOptions } from './overpass.ts';
import { buildWorld } from './world.ts';
import type { LatLon, World } from './types.ts';

/** Download raw OSM data from Overpass (slow, most detailed: lanes, trees, exact tags) and build the world. */
export async function loadWorldFromOverpass(center: LatLon, radius: number, opts: FetchOptions = {}): Promise<World> {
  const data = await fetchOverpass(buildQuery(center, radius), opts);
  return buildWorld(data, center, radius);
}
