import { classifyRings, VectorTile } from '@mapbox/vector-tile';
import { regularizeBuildings } from './regularize.ts';
import { PbfReader } from 'pbf';
import { area, cleanRing, hash01, pointInRing, polylineLength, withOrientation } from './geom.ts';
import { Projection } from './projection.ts';
import { BuildingIndex, fitRoadsToBuildings, RoadClearance } from './spatial.ts';
import { stitchRoads } from './stitch.ts';
import { elevateBridges } from './bridges.ts';
import { areaKind, LEFT_HAND_TRAFFIC, roadInfo, roadSidewalk, waterClass } from './tags.ts';
import { fitRoadsToStreets } from './fit.ts';
import type { Building, Chunk, LatLon, Place, Poi, Rect, Vec2, World } from './types.ts';
import { AREA_ORDER, buildGraph, scatterInAreas } from './world.ts';

/** OpenFreeMap: free OpenMapTiles-schema vector tiles on a CDN (no key, no rate limits). */
export const TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
const Z = 14;

export interface TileLoadProgress {
  done: number;
  total: number;
  bytes: number;
  /** Tiles being retried after a slow or failed request. */
  retries: number;
}

export interface TileLoadOptions {
  signal?: AbortSignal;
  onProgress?: (p: TileLoadProgress) => void;
  tileJsonUrl?: string;
  /** Override how tiles are fetched (e.g. to add caching). Must resolve to the raw .pbf bytes. */
  fetchTile?: TileFetcher;
  /** Look up country / place names (Nominatim). Set false to skip (driving side defaults to right). */
  reverseGeocode?: boolean;
}

export interface TileId {
  x: number;
  y: number;
}

function lonToTileX(lon: number, n: number) {
  return ((lon + 180) / 360) * n;
}
function latToTileY(lat: number, n: number) {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n;
}
export function tileXToLon(x: number, n: number) {
  return (x / n) * 360 - 180;
}
export function tileYToLat(y: number, n: number) {
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
}

/** z14 tiles covering the square play area. */
export function tilesFor(center: LatLon, radius: number): TileId[] {
  const b = new Projection(center).bounds(radius + 80);
  const n = 2 ** Z;
  const x0 = Math.floor(lonToTileX(b.west, n));
  const x1 = Math.floor(lonToTileX(b.east, n));
  const y0 = Math.floor(latToTileY(b.north, n));
  const y1 = Math.floor(latToTileY(b.south, n));
  const out: TileId[] = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push({ x, y });
  return out;
}

async function defaultFetchTile(url: string, signal: AbortSignal, onHeaders: () => void) {
  const res = await fetch(url, { signal });
  onHeaders();
  if (res.status === 204 || res.status === 404) return new ArrayBuffer(0);
  if (!res.ok) throw new Error(`Tile ${res.status} at ${url}`);
  return res.arrayBuffer();
}

let templatePromise: Promise<string> | undefined;
/**
 * The current tile URL template from the TileJSON (fetched once and shared, so it takes no abort
 * signal: one caller giving up must not fail the others).
 */
export function tileTemplate(tileJsonUrl = TILEJSON_URL): Promise<string> {
  templatePromise ??= fetch(tileJsonUrl)
    .then((r) => r.json() as Promise<{ tiles: string[] }>)
    .then((tj) => {
      const t = tj.tiles[0];
      if (!t) throw new Error('Tile server returned no tile URL');
      return t;
    })
    .catch((err: unknown) => {
      templatePromise = undefined;
      throw err;
    });
  return templatePromise;
}

export const tileUrl = (template: string, t: TileId) =>
  template.replace('{z}', String(Z)).replace('{x}', String(t.x)).replace('{y}', String(t.y));

/** Fetches raw tile bytes. Call `onHeaders` as soon as the response starts (switches to the body timeout). */
export type TileFetcher = (url: string, signal: AbortSignal, onHeaders: () => void) => Promise<ArrayBuffer>;

/**
 * Fetch a tile with retries. Only a server that doesn't start answering is retried (the CDN
 * sometimes stalls on cold tiles); a slow but running download is left alone, since restarting
 * it on a slow connection only makes things worse.
 */
export async function fetchTileWithRetry(
  url: string,
  fetchTile: TileFetcher = defaultFetchTile,
  signal?: AbortSignal,
  onRetry?: () => void,
): Promise<ArrayBuffer> {
  const headerTimeouts = [10_000, 20_000, 40_000];
  const BODY_TIMEOUT = 120_000;
  for (const [attempt, ms] of headerTimeouts.entries()) {
    const ctrl = new AbortController();
    const stop = () => ctrl.abort();
    signal?.addEventListener('abort', stop);
    let timer = setTimeout(stop, ms);
    try {
      return await fetchTile(url, ctrl.signal, () => {
        clearTimeout(timer);
        timer = setTimeout(stop, BODY_TIMEOUT);
      });
    } catch (err) {
      if (signal?.aborted || attempt === headerTimeouts.length - 1) throw err;
      onRetry?.();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }
  throw new Error('unreachable');
}

/** Download vector tiles around `center` and build the game world (fast path). */
export async function loadWorldFromTiles(center: LatLon, radius: number, opts: TileLoadOptions = {}): Promise<World> {
  const template = await tileTemplate(opts.tileJsonUrl);
  const tiles = tilesFor(center, radius);
  const fetchTile = opts.fetchTile ?? defaultFetchTile;
  let done = 0;
  let bytes = 0;
  let retries = 0;
  const report = () => opts.onProgress?.({ done, total: tiles.length, bytes, retries });
  report();
  const placePromise = opts.reverseGeocode === false ? Promise.resolve(undefined) : reverseGeocode(center, opts.signal);
  const buffers = await Promise.all(
    tiles.map(async (t) => {
      const buf = await fetchTileWithRetry(tileUrl(template, t), fetchTile, opts.signal, () => {
        retries++;
        report();
      });
      done++;
      bytes += buf.byteLength;
      report();
      return { tile: t, buf };
    }),
  );
  const place = await placePromise;
  return buildWorldFromTiles(buffers, center, radius, place);
}

type Ring = { x: number; y: number }[];

/** Clip a polygon ring to the tile square [0, e] (Sutherland–Hodgman). */
function clipRing(ring: Ring, e: number): Ring {
  let out = ring;
  const edges: [(p: { x: number; y: number }) => boolean, (a: { x: number; y: number }, b: { x: number; y: number }) => { x: number; y: number }][] = [
    [(p) => p.x >= 0, (a, b) => ({ x: 0, y: a.y + ((b.y - a.y) * (0 - a.x)) / (b.x - a.x) })],
    [(p) => p.x <= e, (a, b) => ({ x: e, y: a.y + ((b.y - a.y) * (e - a.x)) / (b.x - a.x) })],
    [(p) => p.y >= 0, (a, b) => ({ x: a.x + ((b.x - a.x) * (0 - a.y)) / (b.y - a.y), y: 0 })],
    [(p) => p.y <= e, (a, b) => ({ x: a.x + ((b.x - a.x) * (e - a.y)) / (b.y - a.y), y: e })],
  ];
  for (const [inside, cut] of edges) {
    if (out.length === 0) break;
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i]!;
      const prev = input[(i + input.length - 1) % input.length]!;
      const ci = inside(cur);
      const pi = inside(prev);
      if (ci) {
        if (!pi) out.push(cut(prev, cur));
        out.push(cur);
      } else if (pi) out.push(cut(prev, cur));
    }
  }
  return out;
}

/** Clip a polyline to the tile square; returns the pieces inside. */
function clipLine(line: Ring, e: number): Ring[] {
  const pieces: Ring[] = [];
  let cur: Ring = [];
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    let t0 = 0;
    let t1 = 1;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let ok = true;
    for (const [p, q] of [
      [-dx, a.x],
      [dx, e - a.x],
      [-dy, a.y],
      [dy, e - a.y],
    ] as const) {
      if (p === 0) {
        if (q < 0) ok = false;
        continue;
      }
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
    }
    if (!ok || t0 > t1) {
      if (cur.length > 1) pieces.push(cur);
      cur = [];
      continue;
    }
    const pa = { x: a.x + dx * t0, y: a.y + dy * t0 };
    const pb = { x: a.x + dx * t1, y: a.y + dy * t1 };
    if (cur.length === 0) cur.push(pa);
    cur.push(pb);
    if (t1 < 1) {
      pieces.push(cur);
      cur = [];
    }
  }
  if (cur.length > 1) pieces.push(cur);
  return pieces;
}

/** OpenMapTiles transportation class/subclass -> OSM-like tags for roadInfo(). */
function transportTags(p: Record<string, unknown>): Record<string, string> | undefined {
  const cls = String(p.class ?? '');
  const sub = String(p.subclass ?? '');
  const tags: Record<string, string> = {};
  if (p.brunnel === 'tunnel') tags.tunnel = 'yes';
  if (p.brunnel === 'bridge') tags.bridge = 'yes';
  if (p.oneway === 1) tags.oneway = 'yes';
  if (p.oneway === -1) tags.oneway = '-1';
  if (p.service) tags.service = String(p.service);
  const ramp = p.ramp === 1;
  switch (cls) {
    case 'motorway':
    case 'trunk':
    case 'primary':
    case 'secondary':
    case 'tertiary':
      tags.highway = ramp ? `${cls}_link` : cls;
      break;
    case 'minor':
      tags.highway = sub === 'living_street' ? 'living_street' : 'residential';
      break;
    case 'service':
      tags.highway = 'service';
      break;
    case 'track':
      tags.highway = 'track';
      break;
    case 'path':
      tags.highway = ['footway', 'pedestrian', 'cycleway', 'steps', 'bridleway', 'path'].includes(sub) ? sub : 'footway';
      break;
    case 'rail':
    case 'transit':
      if (!['rail', 'tram', 'light_rail'].includes(sub)) return undefined;
      tags.railway = sub;
      break;
    default:
      return undefined;
  }
  return tags;
}

function areaTags(layer: string, p: Record<string, unknown>): Record<string, string> | undefined {
  const cls = String(p.class ?? '');
  const sub = String(p.subclass ?? '');
  if (layer === 'water') {
    if (p.brunnel === 'tunnel') return undefined;
    // OpenMapTiles water class: ocean, lake, river, pond, dock, swimming_pool.
    const water = { ocean: 'sea', lake: 'lake', pond: 'pond', river: 'river', dock: 'dock', swimming_pool: 'swimming_pool' }[cls];
    return water ? { natural: 'water', water } : { natural: 'water' };
  }
  if (layer === 'park') return cls === 'park' || cls === 'garden' ? { leisure: 'park' } : undefined;
  if (layer === 'landcover') {
    if (['park', 'garden', 'playground', 'recreation_ground', 'golf_course'].includes(sub)) return { leisure: 'park' };
    if (cls === 'wood') return { natural: 'wood' };
    if (cls === 'sand') return { natural: 'sand' };
    if (cls === 'grass' || cls === 'farmland' || cls === 'wetland') return { landuse: 'grass' };
    return undefined;
  }
  if (layer === 'landuse') {
    if (['pitch', 'playground', 'stadium', 'track'].includes(cls)) return { leisure: cls === 'playground' ? 'playground' : 'pitch' };
    if (cls === 'retail') return { landuse: 'retail' };
    return { landuse: cls };
  }
  if (layer === 'transportation' && cls === 'path' && sub === 'pedestrian') return { highway: 'pedestrian' };
  return undefined;
}

/** Stable key for a z14 tile. */
export const tileKey = (t: TileId) => `${Z}/${t.x}/${t.y}`;

/** A tile's square in local metres (Mercator tiles are not exactly square in this projection, close enough). */
export function tileRect(t: TileId, proj: Projection): Rect {
  const n = 2 ** Z;
  const [x0, z0] = proj.toLocal(tileYToLat(t.y, n), tileXToLon(t.x, n));
  const [x1, z1] = proj.toLocal(tileYToLat(t.y + 1, n), tileXToLon(t.x + 1, n));
  return { minX: Math.min(x0, x1), maxX: Math.max(x0, x1), minZ: Math.min(z0, z1), maxZ: Math.max(z0, z1) };
}

/** Distance from a point to a rectangle (0 inside). */
export function rectDistance(r: Rect, x: number, z: number): number {
  const dx = Math.max(r.minX - x, 0, x - r.maxX);
  const dz = Math.max(r.minZ - z, 0, z - r.maxZ);
  return Math.hypot(dx, dz);
}

function centroidOf(ring: Vec2[]): Vec2 {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return [x / ring.length, z / ring.length];
}

/**
 * Drop near-identical overlapping copies of a building (tile data sometimes has two). Two copies of
 * one wall z-fight: the facade appears to change as you move. Keeps the taller one; parts stacked at
 * different heights (a dome on a drum) are not duplicates and stay.
 */
function dedupeBuildings(list: Building[]): Building[] {
  const C = 30;
  const grid = new Map<string, number[]>();
  const info = list.map((b) => ({ c: centroidOf(b.outer), a: area(b.outer) }));
  list.forEach((_, i) => {
    const k = `${Math.floor(info[i]!.c[0] / C)},${Math.floor(info[i]!.c[1] / C)}`;
    let l = grid.get(k);
    if (!l) grid.set(k, (l = []));
    l.push(i);
  });
  const drop = new Set<number>();
  list.forEach((b, i) => {
    if (drop.has(i)) return;
    const { c, a } = info[i]!;
    const gx = Math.floor(c[0] / C);
    const gz = Math.floor(c[1] / C);
    for (let x = gx - 1; x <= gx + 1; x++) {
      for (let z = gz - 1; z <= gz + 1; z++) {
        for (const j of grid.get(`${x},${z}`) ?? []) {
          if (j <= i || drop.has(j)) continue;
          const o = list[j]!;
          const r = info[j]!.a / Math.max(a, 1);
          if (r < 0.7 || r > 1.43) continue;
          if (!pointInRing(info[j]!.c, b.outer) && !pointInRing(c, o.outer)) continue;
          // Same vertical span (roughly)? Otherwise it's a part stacked on top: keep both.
          const overlap = Math.min(b.height, o.height) - Math.max(b.minHeight, o.minHeight);
          if (overlap < 0.5 * Math.min(b.height - b.minHeight, o.height - o.minHeight)) continue;
          drop.add(b.height >= o.height ? j : i);
          if (drop.has(i)) return;
        }
      }
    }
  });
  return list.filter((_, i) => !drop.has(i));
}

// Ids for features without an OSM id, unique for the session.
let synthetic = 1;
/**
 * Start this thread's made-up ids at `base`. A tile-parsing worker has its own counter, so it must
 * use a range that can't collide with the main thread's (which stitches roads with the same scheme).
 */
export function setSyntheticIdBase(base: number) {
  synthetic = Math.max(synthetic, base);
}
/** Same position (to ~0.3 m) = same node, across tiles: joins roads at seams and shared vertices. */
const vertexIds = new Map<string, number>();
function nodeId(p: Vec2) {
  const k = `${Math.round(p[0] * 3)},${Math.round(p[1] * 3)}`;
  let id = vertexIds.get(k);
  if (id === undefined) vertexIds.set(k, (id = -synthetic++));
  return id;
}

/** POI classes that get a sign on the building (street furniture, parking etc. are skipped). */
const SIGN_CLASSES = new Set([
  'shop', 'restaurant', 'cafe', 'fast_food', 'bar', 'beer', 'clothing_store', 'hairdresser', 'bank', 'pharmacy',
  'lodging', 'grocery', 'bakery', 'books', 'jewelry', 'alcohol_shop', 'ice_cream', 'cinema', 'theatre', 'art_gallery',
  'music', 'shoes', 'mobile_phone', 'convenience', 'supermarket', 'florist', 'optician', 'gift', 'furniture', 'electronics',
  'cosmetics', 'butcher', 'toys', 'sports', 'laundry', 'nightclub', 'pub', 'deli', 'chemist', 'car', 'car_repair', 'fuel',
  'hospital', 'dentist', 'doctors', 'veterinary', 'post', 'library', 'museum', 'stationery', 'photo', 'travel_agency',
]);

/** Street features (not signs): monuments, artwork, bus stops, bikes. Names optional. */
const FEATURE_CLASSES = new Set(['monument', 'bus', 'bicycle_parking', 'bicycle_rental']);
const MAX_FEATURES = 1500;

function readFeatures(vt: VectorTile, tile: TileId, proj: Projection, n: number): Poi[] {
  const layer = vt.layers.poi;
  if (!layer) return [];
  const out: Poi[] = [];
  const e = layer.extent;
  for (let i = 0; i < layer.length && out.length < MAX_FEATURES; i++) {
    const f = layer.feature(i);
    if (f.type !== 1) continue;
    const p = f.properties;
    const cls = String(p.class ?? '');
    const sub = String(p.subclass ?? '');
    const name = String(p['name:latin'] ?? p.name ?? '').trim();
    const artwork = sub === 'artwork' && !/mural|graffiti|painting/i.test(name);
    if (!FEATURE_CLASSES.has(cls) && !artwork) continue;
    if (cls === 'bus' && sub !== 'bus_stop') continue;
    const pt = f.loadGeometry()[0]?.[0];
    if (!pt || pt.x < 0 || pt.y < 0 || pt.x >= e || pt.y >= e) continue;
    const lon = tileXToLon(tile.x + pt.x / e, n);
    const lat = tileYToLat(tile.y + pt.y / e, n);
    out.push({ p: proj.toLocal(lat, lon), name, cls: artwork ? 'artwork' : cls, sub, rank: Number(p.rank ?? 99) });
  }
  return out;
}

function readPois(vt: VectorTile, tile: TileId, proj: Projection, n: number): Poi[] {
  const layer = vt.layers.poi;
  if (!layer) return [];
  const out: Poi[] = [];
  const e = layer.extent;
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    if (f.type !== 1) continue;
    const p = f.properties;
    const name = String(p['name:latin'] ?? p.name ?? '').trim();
    const cls = String(p.class ?? '');
    if (!name || name.length > 32 || !SIGN_CLASSES.has(cls)) continue;
    const pt = f.loadGeometry()[0]?.[0];
    if (!pt || pt.x < 0 || pt.y < 0 || pt.x >= e || pt.y >= e) continue;
    const lon = tileXToLon(tile.x + pt.x / e, n);
    const lat = tileYToLat(tile.y + pt.y / e, n);
    out.push({ p: proj.toLocal(lat, lon), name, cls, sub: String(p.subclass ?? ''), rank: Number(p.rank ?? 99) });
  }
  return out;
}

/** Helipads and heliports from the aeroway layer (polygons or points), as centre points inside the tile. */
function readHelipads(vt: VectorTile, tile: TileId, proj: Projection, n: number): Vec2[] {
  const layer = vt.layers.aeroway;
  if (!layer) return [];
  const out: Vec2[] = [];
  const e = layer.extent;
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    const cls = String(f.properties.class ?? '');
    if (cls !== 'helipad' && cls !== 'heliport') continue;
    const ring = f.loadGeometry()[0];
    if (!ring?.length) continue;
    let x = 0;
    let y = 0;
    for (const pt of ring) {
      x += pt.x;
      y += pt.y;
    }
    x /= ring.length;
    y /= ring.length;
    if (x < 0 || y < 0 || x >= e || y >= e) continue;
    out.push(proj.toLocal(tileYToLat(tile.y + y / e, n), tileXToLon(tile.x + x / e, n)));
  }
  return out;
}

/** Decode one z14 vector tile into a chunk (features clipped exactly to the tile). */
export function parseTile(tile: TileId, buf: ArrayBuffer, proj: Projection): Chunk {
  const n = 2 ** Z;
  const rect = tileRect(tile, proj);
  const chunk: Chunk = { key: tileKey(tile), rect, buildings: [], roads: [], areas: [], streets: [], trees: [] };
  if (buf.byteLength === 0) return chunk;
  const { buildings, roads, areas, streets, trees } = chunk;
  const vt = new VectorTile(new PbfReader(new Uint8Array(buf)));
  chunk.pois = readPois(vt, tile, proj, n);
  chunk.features = readFeatures(vt, tile, proj, n);
  chunk.helipads = readHelipads(vt, tile, proj, n);
  for (const layerName of ['building', 'transportation', 'transportation_name', 'water', 'park', 'landcover', 'landuse']) {
    const layer = vt.layers[layerName];
    if (!layer) continue;
    const e = layer.extent;
    const toLocal = (pt: { x: number; y: number }): Vec2 => {
      const lon = tileXToLon(tile.x + pt.x / e, n);
      const lat = tileYToLat(tile.y + pt.y / e, n);
      return proj.toLocal(lat, lon);
    };
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      const p = f.properties;
      const geom = f.loadGeometry();

      if (f.type === 3) {
        const tags = layerName === 'building' ? null : areaTags(layerName, p);
        if (layerName !== 'building' && !tags) continue;
        if (layerName === 'building' && p.hide_3d === true) continue;
        for (const poly of classifyRings(geom)) {
          const rings = poly
            .map((r) => clipRing(r, e))
            .filter((r) => r.length >= 3)
            .map((r) => cleanRing(r.map(toLocal)))
            .filter((r) => r.length >= 3);
          const outer = rings[0];
          if (!outer) continue;
          const holes = rings.slice(1);
          if (layerName === 'building') {
            const a = area(outer);
            if (a < 4) continue;
            // Stable look: OSM id when present, else an id derived from the footprint's position.
            const cen = centroidOf(outer);
            const id = f.id ?? 1_000_000_000 + ((Math.round(cen[0] * 2) * 73856093) ^ (Math.round(cen[1] * 2) * 19349663)) % 900_000_000;
            const height = Math.max(2.5, Number(p.render_height ?? 0) || 6 + hash01(id, 7) * 6);
            let minHeight = Number(p.render_min_height ?? 0) || 0;
            if (minHeight >= height - 0.5) minHeight = 0;
            const colour = typeof p.colour === 'string' && /^#[0-9a-f]{6}$/i.test(p.colour) ? p.colour.toLowerCase() : undefined;
            buildings.push({
              id,
              kind: height < 4 && a < 60 ? 'small' : height > 14 ? 'commercial' : a < 180 ? 'house' : 'other',
              outer: withOrientation(outer, true),
              holes: holes.map((h) => withOrientation(h, false)),
              height,
              minHeight,
              levels: Math.max(1, Math.round(height / 3.2)),
              colour,
            });
          } else {
            const kind = areaKind(tags!);
            if (!kind) continue;
            areas.push({
              id: f.id ?? synthetic++,
              kind,
              outer: withOrientation(outer, true),
              holes: holes.map((h) => withOrientation(h, false)),
              ...(kind === 'water' ? { water: waterClass(tags!) } : {}),
            });
          }
        }
        continue;
      }

      if (f.type !== 2) continue;
      if (layerName === 'transportation_name') {
        const name = String(p['name:latin'] ?? p.name ?? '');
        if (!name) continue;
        for (const line of geom) for (const piece of clipLine(line, e)) streets.push({ name, points: piece.map(toLocal) });
        continue;
      }
      if (layerName !== 'transportation') continue;
      const tags = transportTags(p);
      if (!tags) continue;
      const info = roadInfo(tags);
      if (!info) continue;
      for (const line of geom) {
        for (const piece of clipLine(line, e)) {
          let pts = piece.map(toLocal);
          if (tags.oneway === '-1') pts = pts.reverse();
          if (pts.length < 2 || polylineLength(pts) < 0.5) continue;
          roads.push({
            id: f.id ?? synthetic++,
            kind: info.kind,
            points: pts,
            nodes: pts.map(nodeId),
            width: info.width,
            lanes: info.lanes,
            oneway: info.oneway || tags.oneway === '-1',
            drivable: info.drivable,
            sidewalk: info.sidewalk,
            speed: info.speed,
            bridge: tags.bridge === 'yes',
            layer: typeof p.layer === 'number' ? p.layer : undefined,
          });
        }
      }
    }
  }
  areas.sort((a, b) => AREA_ORDER.indexOf(a.kind) - AREA_ORDER.indexOf(b.kind));
  chunk.buildings = dedupeBuildings(buildings);
  // Tile outlines are simplified: square up walls a few degrees off (shared walls stay closed, the
  // tile-edge cut stays put).
  regularizeBuildings(chunk.buildings, { pin: rect });
  // Carriageways and pavements sized to the real street (before street trees are placed along them).
  fitRoadsToStreets(roads, chunk.buildings);

  // Street trees: every ~14 m along the outer edge of sidewalks, kept out of buildings.
  const inRect = (q: Vec2) => q[0] >= rect.minX && q[0] <= rect.maxX && q[1] >= rect.minZ && q[1] <= rect.maxZ;
  const bindex = new BuildingIndex(buildings);
  fitRoadsToBuildings(roads, bindex);
  /** A building within r m of q (trunk, or the ring of the crown around it). */
  const nearBuilding = (q: Vec2, r: number) => {
    if (bindex.contains(q)) return true;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      if (bindex.contains([q[0] + Math.cos(a) * r, q[1] + Math.sin(a) * r])) return true;
    }
    return false;
  };
  for (const r of roads) {
    if (!r.sidewalk || r.kind === 'primary' || r.bridge) continue;
    // Tree pits near the curb (as on real streets): the crown overhangs the road a little, never a facade.
    const off = r.width / 2 + Math.min(1.1, roadSidewalk(r) * 0.45);
    let along = 7;
    const len = polylineLength(r.points);
    let segStart = 0;
    let seg = 0;
    while (along < len - 7 && trees.length < 3000) {
      while (seg < r.points.length - 2 && segStart + segLen(r.points, seg) < along) {
        segStart += segLen(r.points, seg);
        seg++;
      }
      const a = r.points[seg]!;
      const b = r.points[seg + 1]!;
      const l = segLen(r.points, seg) || 1;
      const t = (along - segStart) / l;
      const dx = (b[0] - a[0]) / l;
      const dz = (b[1] - a[1]) / l;
      for (const side of [-1, 1]) {
        if (hash01(Math.round(along * 10) + r.id * 7 + side, 3) > 0.55) continue;
        const q: Vec2 = [a[0] + (b[0] - a[0]) * t - dz * off * side, a[1] + (b[1] - a[1]) * t + dx * off * side];
        if (!inRect(q) || nearBuilding(q, 2.8)) continue;
        trees.push(q);
      }
      along += 14;
    }
  }
  scatterInAreas(areas, trees, 2500, inRect);
  // Keep every tree off the carriageway (road widths are estimates) and away from junctions.
  const clearance = new RoadClearance(roads);
  // ...and out of buildings (mapped trees and park scatter too: a trunk needs a little room).
  chunk.trees = trees.filter((q) => clearance.clear(q, 1.6, 9) && !nearBuilding(q, 1.5));
  return chunk;
}

/**
 * Combine loaded chunks into one world. Roads are copied and stitched across tile seams before
 * building the traffic graph (chunks themselves stay untouched, so this can run again as chunks
 * come and go).
 */
export function composeWorld(chunks: Chunk[], center: LatLon, radius: number, place?: Place, source: World['source'] = 'tiles'): World {
  const proj = new Projection(center);
  const extent: Rect = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const c of chunks) {
    extent.minX = Math.min(extent.minX, c.rect.minX);
    extent.maxX = Math.max(extent.maxX, c.rect.maxX);
    extent.minZ = Math.min(extent.minZ, c.rect.minZ);
    extent.maxZ = Math.max(extent.maxZ, c.rect.maxZ);
  }
  const roads = chunks.flatMap((c) => c.roads.map((r) => ({ ...r, points: r.points.slice(), nodes: r.nodes.slice() })));
  stitchRoads(roads, () => -synthetic++);
  elevateBridges(roads, () => -synthetic++);
  return {
    center,
    radius,
    bounds: proj.bounds(radius),
    extent,
    place: place ?? { names: [], drivingSide: 'right' },
    buildings: chunks.flatMap((c) => c.buildings),
    roads,
    areas: chunks.flatMap((c) => c.areas),
    trees: chunks.flatMap((c) => c.trees),
    streets: chunks.flatMap((c) => c.streets),
    pois: chunks.flatMap((c) => c.pois ?? []),
    features: chunks.flatMap((c) => c.features ?? []),
    helipads: chunks.flatMap((c) => c.helipads ?? []),
    street: chunks.flatMap((c) => c.street ?? []),
    streetCoverage: chunks.flatMap((c) => c.streetCoverage ?? []),
    graph: buildGraph(roads),
    source,
  };
}

/** Build the world from already-downloaded z14 tiles. */
export function buildWorldFromTiles(
  tiles: { tile: TileId; buf: ArrayBuffer }[],
  center: LatLon,
  radius: number,
  place?: Place,
): World {
  const proj = new Projection(center);
  return composeWorld(
    tiles.map((t) => parseTile(t.tile, t.buf, proj)),
    center,
    radius,
    place,
  );
}

function segLen(pts: Vec2[], i: number) {
  return Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]);
}

/** Country (for driving side) and place names from Nominatim. Never throws. */
export async function reverseGeocode(center: LatLon, signal?: AbortSignal): Promise<Place | undefined> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&accept-language=en&lat=${center.lat.toFixed(5)}&lon=${center.lon.toFixed(5)}`;
    // Never hold the game up for names: give up after a few seconds.
    const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(4000)]) : AbortSignal.timeout(4000);
    const res = await fetch(url, { signal: sig, headers: { Accept: 'application/json' } });
    if (!res.ok) return undefined;
    const j = (await res.json()) as { address?: Record<string, string> };
    const a = j.address ?? {};
    const code = a.country_code?.toUpperCase();
    const names = [a.country, a.state, a.city ?? a.town ?? a.village, a.suburb ?? a.neighbourhood ?? a.quarter].filter(
      (x): x is string => !!x,
    );
    return { names, countryCode: code, drivingSide: code && LEFT_HAND_TRAFFIC.has(code) ? 'left' : 'right' };
  } catch {
    return undefined;
  }
}
