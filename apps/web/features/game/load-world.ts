import {
  buildQuery,
  buildWorld,
  fetchOverpass,
  loadWorldFromTiles,
  type LatLon,
  type OverpassResponse,
  type World,
} from '@groundtruth/osm';

const CACHE = 'osm-data-v1';

async function openCache(): Promise<Cache | undefined> {
  try {
    return await caches.open(CACHE);
  } catch {
    return undefined;
  }
}

/**
 * Build the world for an area.
 * - `tiles` (default): OpenFreeMap vector tiles from a CDN, a few seconds even for big areas.
 * - `osm`: raw OpenStreetMap from Overpass: more detail (lanes, real trees) but public servers are
 *   slow and often overloaded (502/504).
 * Downloads are kept in the Cache API, so replaying a place is instant.
 */
export async function loadWorld(
  center: LatLon,
  radius: number,
  source: 'tiles' | 'osm',
  onProgress: (stage: string, loaded: number) => void,
  signal?: AbortSignal,
): Promise<World> {
  const cache = await openCache();
  if (source === 'tiles') {
    const world = await loadWorldFromTiles(center, radius, {
      signal,
      onProgress: (p) =>
        onProgress(
          `Downloading map tiles ${p.done}/${p.total}${p.retries ? ` (tile server is slow, retrying)` : ''}`,
          p.bytes,
        ),
      fetchTile: async (url, sig) => {
        const hit = await cache?.match(url).catch(() => undefined);
        if (hit) return hit.arrayBuffer();
        const res = await fetch(url, { signal: sig });
        if (res.status === 204 || res.status === 404) return new ArrayBuffer(0);
        if (!res.ok) throw new Error(`Map tile server answered ${res.status}`);
        const buf = await res.arrayBuffer();
        cache?.put(url, new Response(buf.slice(0))).catch(() => {});
        return buf;
      },
    });
    onProgress('Building the city', 0);
    return world;
  }

  const query = buildQuery(center, radius);
  const key = `https://cache.local/overpass?q=${encodeURIComponent(query)}`;
  let data: OverpassResponse | undefined;
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) {
    onProgress('Loading saved map data', 0);
    data = (await hit.json()) as OverpassResponse;
  }
  if (!data) {
    data = await fetchOverpass(query, {
      signal,
      onProgress: (p) =>
        onProgress(
          p.stage === 'downloading'
            ? 'Downloading OpenStreetMap data'
            : p.stage === 'retrying'
              ? `Server busy, trying ${new URL(p.endpoint).hostname}`
              : 'Waiting for Overpass (can take a minute)',
          p.loaded,
        ),
    });
    cache?.put(key, new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })).catch(() => {});
  }
  onProgress('Building the city', 0);
  await new Promise((r) => setTimeout(r, 0));
  return buildWorld(data, center, radius);
}
