// Fetch an area and print a summary (and optionally save the world JSON).
// Usage: pnpm --filter @groundtruth/osm fetch <lat> <lon> [radius=500] [out.json]   (OSM_SOURCE=overpass for Overpass)
import { writeFileSync } from 'node:fs';
import { loadWorldFromOverpass, loadWorldFromTiles } from '../src/index.ts';

const [lat, lon, radius = '500', out] = process.argv.slice(2);
if (!lat || !lon) {
  console.error('usage: fetch <lat> <lon> [radius] [out.json]');
  process.exit(1);
}
const t0 = Date.now();
const center = { lat: Number(lat), lon: Number(lon) };
const world =
  process.env.OSM_SOURCE === 'overpass'
    ? await loadWorldFromOverpass(center, Number(radius), {
        headers: { 'User-Agent': 'groundtruth-dev/0.1 (OpenStreetMap world loader)' },
        onProgress: (p) => process.stderr.write(`\r${p.stage} ${(p.loaded / 1e6).toFixed(1)} MB  `),
      })
    : await loadWorldFromTiles(center, Number(radius), {
        onProgress: (p) => process.stderr.write(`\rtiles ${p.done}/${p.total} ${(p.bytes / 1e6).toFixed(1)} MB  `),
      });
process.stderr.write('\n');
const kinds = (xs: { kind: string }[]) =>
  Object.entries(xs.reduce<Record<string, number>>((m, x) => ((m[x.kind] = (m[x.kind] ?? 0) + 1), m), {}))
    .map(([k, n]) => `${k}:${n}`)
    .join(' ');
console.log(`place      ${world.place.names.join(' / ')} (${world.place.countryCode ?? '?'}, drive ${world.place.drivingSide})`);
console.log(`buildings  ${world.buildings.length}  ${kinds(world.buildings)}`);
console.log(`roads      ${world.roads.length}  ${kinds(world.roads)}`);
console.log(`areas      ${world.areas.length}  ${kinds(world.areas)}`);
console.log(`trees      ${world.trees.length}`);
console.log(`graph      ${world.graph.nodes.length} nodes, ${world.graph.edges.length} edges`);
console.log(`time       ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (out) writeFileSync(out, JSON.stringify(world));
