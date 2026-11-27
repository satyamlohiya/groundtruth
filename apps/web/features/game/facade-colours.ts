import { useSyncExternalStore } from 'react';
import {
  area,
  BuildingIndex,
  fetchTileWithRetry,
  mapillaryImageTileUrl,
  parseMapillaryImages,
  pointInRing,
  Projection,
  rectDistance,
  type Building,
  type Chunk,
  type LatLon,
  type MapillaryImage,
  type TileId,
  type Vec2,
} from '@groundtruth/osm';
import { runtime } from './runtime';
import { cachedFetch } from './streaming';

/**
 * Real facade colours from Mapillary street-level photos.
 *
 * Per loaded tile (nearest first): pick, for each building wall facing a street, a nearby photo
 * that looks at it with nothing in between; project points of the wall into the photo, read the
 * pixels (skipping sky, trees, deep shadow), and keep the median colour. Results are cached per
 * tile, so a place is only sampled once. Photos are CC BY-SA (Mapillary).
 */

const TOKEN = process.env.NEXT_PUBLIC_MAPILLARY_TOKEN;
const RESULTS = 'https://cache.local/facade-colours-v2/';
const CACHE = 'osm-data-v1';
/** Photos fetched per tile at most (each covers one or more buildings). */
const MAX_IMAGES_PER_TILE = 500;
const CAMERA_HEIGHT = 2;
const MAX_DIST = 35;

export interface FacadeColour {
  /** sRGB hex. */
  colour: string;
  /** Looks like brick (gets the brick texture). */
  brick: boolean;
}

/* ---- Shared result store (module level: survives remounts) ---- */

const colours = new Map<string, FacadeColour>();
/** Projection of the current session, for position-based building keys. */
let keyProj: Projection | undefined;
const keys = new WeakMap<Building, string>();
/**
 * Building key: map ids are not unique (one OSM site can cover hundreds of footprints), so the key
 * is the footprint's centre in lat/lon (~1 m), which also stays valid in later sessions.
 */
function keyOf(b: Building): string {
  let k = keys.get(b);
  if (k) return k;
  let x = 0;
  let z = 0;
  for (const p of b.outer) {
    x += p[0];
    z += p[1];
  }
  const ll = keyProj!.toLatLon(x / b.outer.length, z / b.outer.length);
  k = `${ll.lat.toFixed(5)},${ll.lon.toFixed(5)}`;
  keys.set(b, k);
  return k;
}
let version = 0;
const listeners = new Set<() => void>();
let bumpTimer: ReturnType<typeof setTimeout> | undefined;
/** Several results land close together: notify once. */
function bump() {
  if (bumpTimer) return;
  bumpTimer = setTimeout(() => {
    bumpTimer = undefined;
    version++;
    for (const l of listeners) l();
  }, 1500);
}

export const facadeColourOf = (b: Building) =>
  keyProj && colours.size ? colours.get(keyOf(b)) : undefined;

/** Re-renders when new facade colours arrive. */
export function useFacadeVersion() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
    () => 0,
  );
}

/* ---- Geometry helpers ---- */

const DEG = 180 / Math.PI;
/** Compass bearing (degrees clockwise from north) of a local vector (x east, z south). */
const bearing = (dx: number, dz: number) => (Math.atan2(dx, -dz) * DEG + 360) % 360;
const wrap180 = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

interface Wall {
  a: Vec2;
  b: Vec2;
  mid: Vec2;
  /** Outward unit normal. */
  n: Vec2;
}

function wallsOf(b: Building): Wall[] {
  const out: Wall[] = [];
  const ring = b.outer;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const c = ring[(i + 1) % ring.length]!;
    const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    if (len < 5) continue;
    const mid: Vec2 = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
    let n: Vec2 = [-(c[1] - a[1]) / len, (c[0] - a[0]) / len];
    if (pointInRing([mid[0] + n[0] * 0.5, mid[1] + n[1] * 0.5], ring)) n = [-n[0], -n[1]];
    out.push({ a, b: c, mid, n });
  }
  return out;
}

interface Candidate {
  building: Building;
  wall: Wall;
  image: MapillaryImage;
  score: number;
}

/** Best photos of each building's street walls (unobstructed, facing it, 4-35 m away). */
async function candidates(
  buildings: Building[],
  images: MapillaryImage[],
  blockers: BuildingIndex,
  signal: AbortSignal,
): Promise<Map<Building, Candidate[]>> {
  const CELL = 20;
  const grid = new Map<string, MapillaryImage[]>();
  for (const img of images) {
    const k = `${Math.floor(img.p[0] / CELL)},${Math.floor(img.p[1] / CELL)}`;
    let l = grid.get(k);
    if (!l) grid.set(k, (l = []));
    l.push(img);
  }
  const out = new Map<Building, Candidate[]>();
  let slice = performance.now();
  for (const b of buildings) {
    // Long loop on the main thread: let a frame render every ~8 ms of work.
    if (performance.now() - slice > 8) {
      await new Promise((r) => setTimeout(r, 0));
      if (signal.aborted) return out;
      slice = performance.now();
    }
    if (b.colour || b.minHeight > 2 || b.height < 3 || area(b.outer) < 30) continue;
    const list: Candidate[] = [];
    for (const wall of wallsOf(b)) {
      const cx = Math.floor(wall.mid[0] / CELL);
      const cz = Math.floor(wall.mid[1] / CELL);
      for (let x = cx - 2; x <= cx + 2; x++) {
        for (let z = cz - 2; z <= cz + 2; z++) {
          for (const img of grid.get(`${x},${z}`) ?? []) {
            const vx = img.p[0] - wall.mid[0];
            const vz = img.p[1] - wall.mid[1];
            const dist = Math.hypot(vx, vz);
            const front = vx * wall.n[0] + vz * wall.n[1];
            if (dist > MAX_DIST || front < 4 || front / dist < 0.5) continue;
            // Normal photos must be looking roughly at the wall; 360° photos see everything.
            const off = Math.abs(wrap180(bearing(-vx, -vz) - img.compass));
            if (!img.pano && off > 28) continue;
            const score =
              front / dist +
              img.quality * 0.5 -
              Math.abs(dist - 15) / 40 -
              (img.pano ? 0 : off / 80);
            list.push({ building: b, wall, image: img, score });
          }
        }
      }
    }
    // Line of sight is the costly check: only for the best-scoring photos, until 3 pass.
    list.sort((p, q) => q.score - p.score);
    const seen: Candidate[] = [];
    for (const c of list) {
      const d = Math.hypot(c.image.p[0] - c.wall.mid[0], c.image.p[1] - c.wall.mid[1]);
      if (!blocked(c.image.p, c.wall.mid, d, blockers)) seen.push(c);
      if (seen.length === 3) break;
    }
    if (seen.length) out.set(b, seen);
  }
  return out;
}

/** Is there a building between the camera and the wall? */
function blocked(from: Vec2, to: Vec2, dist: number, blockers: BuildingIndex) {
  for (let t = 1; t < dist - 1.2; t += 1) {
    const f = t / dist;
    if (blockers.contains([from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f]))
      return true;
  }
  return false;
}

/* ---- Mapillary photo metadata ---- */

interface ImageMeta {
  id: string;
  p: Vec2;
  compass: number;
  pano: boolean;
  /** [focal / max(w,h), k1, k2] */
  camera: [number, number, number];
  thumb: string;
}

async function fetchMeta(
  ids: string[],
  proj: Projection,
  signal: AbortSignal,
): Promise<Map<string, ImageMeta>> {
  const out = new Map<string, ImageMeta>();
  const fields =
    'computed_compass_angle,compass_angle,computed_geometry,geometry,camera_parameters,camera_type,thumb_256_url';
  // One deleted photo makes the whole request fail (400): then split it and ask again.
  const lookup = async (batch: string[]): Promise<void> => {
    const url = `https://graph.mapillary.com/?ids=${batch.join(',')}&fields=${fields}&access_token=${encodeURIComponent(TOKEN!)}`;
    const res = await fetch(url, { signal }).catch(() => null);
    if (!res) return;
    if (res.status === 400 && batch.length > 1) {
      const half = batch.length >> 1;
      await Promise.all([lookup(batch.slice(0, half)), lookup(batch.slice(half))]);
      return;
    }
    if (!res.ok) return;
    const json = (await res.json()) as Record<
      string,
      {
        computed_compass_angle?: number;
        compass_angle?: number;
        computed_geometry?: { coordinates: [number, number] };
        geometry?: { coordinates: [number, number] };
        camera_parameters?: number[];
        camera_type?: string;
        thumb_256_url?: string;
      }
    >;
    for (const [id, m] of Object.entries(json)) {
      const g = (m.computed_geometry ?? m.geometry)?.coordinates;
      const compass = m.computed_compass_angle ?? m.compass_angle;
      if (!g || compass === undefined || !m.thumb_256_url) continue;
      const pano = m.camera_type === 'spherical' || m.camera_type === 'equirectangular';
      if (!pano && m.camera_type && m.camera_type !== 'perspective' && m.camera_type !== 'brown')
        continue;
      const c = m.camera_parameters ?? [];
      out.set(id, {
        id,
        p: proj.toLocal(g[1], g[0]),
        compass,
        pano,
        camera: [c[0] ?? 0.8, c[1] ?? 0, c[2] ?? 0],
        thumb: m.thumb_256_url,
      });
    }
  };
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += 50) batches.push(ids.slice(i, i + 50));
  await pool(batches, 3, lookup);
  return out;
}

/* ---- Pixel sampling ---- */

/** Image pixel for a 3D point (local metres, y up) seen from the photo, or null if out of frame. */
function project(
  meta: ImageMeta,
  w: number,
  h: number,
  x: number,
  y: number,
  z: number,
): [number, number] | null {
  const dx = x - meta.p[0];
  const dz = z - meta.p[1];
  const d = Math.hypot(dx, dz);
  const delta = wrap180(bearing(dx, dz) - meta.compass);
  const elev = Math.atan2(y - CAMERA_HEIGHT, d);
  if (meta.pano) {
    // Equirectangular: the image centre looks along the compass direction.
    return [((((delta / 360 + 0.5) * w) % w) + w) % w, (0.5 - (elev * DEG) / 180) * h];
  }
  if (Math.abs(delta) > 75) return null;
  const dr = delta / DEG;
  let u = Math.tan(dr);
  let v = Math.tan(elev) / Math.cos(dr);
  const [f, k1, k2] = meta.camera;
  u *= f;
  v *= f;
  const r2 = u * u + v * v;
  const k = 1 + k1 * r2 + k2 * r2 * r2;
  const s = Math.max(w, h);
  const px = w / 2 + u * k * s;
  const py = h / 2 - v * k * s;
  if (px < 2 || px > w - 3 || py < 2 || py > h - 3) return null;
  return [px, py];
}

/** Median wall colour of a building in a photo, or null if too little of it is visible. */
function sampleWall(img: ImageData, meta: ImageMeta, b: Building, wall: Wall): FacadeColour | null {
  const { width: w, height: h, data } = img;
  const top = b.height - 0.5;
  // Above the ground floor (shopfronts, parked cars), below the roof line.
  const lo = b.height < 5 ? 1.3 : 3.5;
  const hi = Math.max(lo, Math.min(top, 14));
  const r: number[] = [];
  const g: number[] = [];
  const bl: number[] = [];
  let tried = 0;
  for (const f of [0.25, 0.5, 0.75]) {
    for (const yy of [lo, (lo + hi) / 2, hi]) {
      const x = wall.a[0] + (wall.b[0] - wall.a[0]) * f + wall.n[0] * 0.2;
      const z = wall.a[1] + (wall.b[1] - wall.a[1]) * f + wall.n[1] * 0.2;
      const px = project(meta, w, h, x, yy, z);
      if (!px) continue;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const ix = Math.round(px[0]) + ox;
          const iy = Math.round(px[1]) + oy;
          if (ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
          tried++;
          const o = (iy * w + ix) * 4;
          const R = data[o]!;
          const G = data[o + 1]!;
          const B = data[o + 2]!;
          const L = (R + G + B) / 3;
          if (L < 28 || L > 245) continue; // deep shadow, blown-out sky
          if (B > R + 12 && B >= G && L > 120) continue; // sky
          if (G > R + 10 && G > B + 5) continue; // trees
          r.push(R);
          g.push(G);
          bl.push(B);
        }
      }
    }
  }
  if (tried < 27 || r.length < Math.max(12, tried * 0.35)) return null;
  // Windows and shade are darker than the wall itself: average the brighter half (50-90th percentile).
  const order = r
    .map((_, i) => i)
    .sort((p, q) => r[p]! + g[p]! + bl[p]! - (r[q]! + g[q]! + bl[q]!));
  const pick = order.slice(
    Math.floor(order.length * 0.5),
    Math.max(Math.floor(order.length * 0.9), Math.floor(order.length * 0.5) + 1),
  );
  const avg = (xs: number[]) => pick.reduce((sum, i) => sum + xs[i]!, 0) / pick.length;
  return normalise(avg(r), avg(g), avg(bl));
}

/** Tame photo exposure (shadow / glare) and decide whether it reads as brick. */
function normalise(R: number, G: number, B: number): FacadeColour {
  const r = R / 255;
  const g = G / 255;
  const b = B / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let l = (max + min) / 2;
  let s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  let hue = 0;
  if (max !== min) {
    const d = max - min;
    hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hue = (hue * 60 + 360) % 360;
  }
  const brick = (hue < 40 || hue > 345) && s > 0.22 && l < 0.6;
  // Photos are usually a little underexposed next to the game's lighting.
  l = Math.min(0.84, Math.max(0.26, l * 1.1 + 0.03));
  s = Math.min(0.55, s * 0.9);
  // HSL -> RGB
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] =
    hue < 60
      ? [c, x, 0]
      : hue < 120
        ? [x, c, 0]
        : hue < 180
          ? [0, c, x]
          : hue < 240
            ? [0, x, c]
            : hue < 300
              ? [x, 0, c]
              : [c, 0, x];
  const hex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return { colour: `#${hex(r1)}${hex(g1)}${hex(b1)}`, brick };
}

async function loadPixels(url: string, signal: AbortSignal): Promise<ImageData | null> {
  const res = await fetch(url, { signal, mode: 'cors' }).catch(() => null);
  if (!res?.ok) return null;
  const bmp = await createImageBitmap(await res.blob()).catch(() => null);
  if (!bmp) return null;
  const cv = new OffscreenCanvas(bmp.width, bmp.height);
  const g = cv.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  return g.getImageData(0, 0, cv.width, cv.height);
}

/** Run `fn` over items with at most `n` at a time. */
async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]!);
    }),
  );
}

/* ---- Sampler ---- */

/** Cached per tile: building key -> [colour, brick]. */
type Stored = Record<string, [string, 0 | 1]>;

/** Works through loaded tiles, nearest to the player first, one at a time. */
export class FacadeSampler {
  private readonly proj: Projection;
  private queue: Chunk[] = [];
  private seen = new Set<string>();
  private running = false;
  private abort = new AbortController();

  constructor(readonly center: LatLon) {
    this.proj = new Projection(center);
    keyProj = this.proj;
  }

  add(chunks: Chunk[]) {
    for (const c of chunks) {
      if (this.seen.has(c.key)) continue;
      this.seen.add(c.key);
      this.queue.push(c);
    }
    void this.run();
  }

  dispose() {
    this.abort.abort();
    this.queue = [];
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length && !this.abort.signal.aborted) {
      const f = runtime.focus;
      this.queue.sort((a, b) => rectDistance(a.rect, f.x, f.z) - rectDistance(b.rect, f.x, f.z));
      const chunk = this.queue.shift()!;
      try {
        await this.sampleChunk(chunk);
      } catch {
        // Best effort: this tile keeps its made-up colours.
      }
    }
    this.running = false;
  }

  private async sampleChunk(chunk: Chunk) {
    const signal = this.abort.signal;
    const cache = await caches.open(CACHE).catch(() => undefined);
    const key = RESULTS + chunk.key;
    const hit = await cache?.match(key).catch(() => undefined);
    if (hit) {
      apply((await hit.json()) as Stored);
      return;
    }
    const [, x, y] = chunk.key.split('/').map(Number) as [number, number, number];
    const tile: TileId = { x, y };
    const buf = await fetchTileWithRetry(mapillaryImageTileUrl(tile, TOKEN!), cachedFetch, signal);
    const images = parseMapillaryImages(tile, buf, this.proj);
    const byBuilding = await candidates(
      chunk.buildings,
      images,
      new BuildingIndex(chunk.buildings),
      signal,
    );

    // Greedy: biggest buildings first; reuse an already chosen photo when it is nearly as good as
    // the building's best, otherwise add the best one (until the per-tile budget is spent).
    const chosen = new Set<string>();
    const order = [...byBuilding].sort((a, b) => area(b[0].outer) - area(a[0].outer));
    for (const [, list] of order) {
      const best = list[0]!;
      if (list.some((c) => chosen.has(c.image.id) && c.score >= best.score - 0.25)) continue;
      if (chosen.size >= MAX_IMAGES_PER_TILE) continue;
      chosen.add(best.image.id);
    }
    // Budget left: a second photo for buildings that have only one (in case it's unusable).
    for (const [, list] of order) {
      if (chosen.size >= MAX_IMAGES_PER_TILE) break;
      const have = list.filter((c) => chosen.has(c.image.id)).length;
      const spare = list.find((c) => !chosen.has(c.image.id));
      if (have < 2 && spare) chosen.add(spare.image.id);
    }
    // Per photo, the buildings it should colour (each building: its best chosen photos, in order).
    const jobs = new Map<string, Candidate[]>();
    for (const list of byBuilding.values()) {
      for (const c of list) {
        if (!chosen.has(c.image.id)) continue;
        let l = jobs.get(c.image.id);
        if (!l) jobs.set(c.image.id, (l = []));
        l.push(c);
      }
    }
    const meta = await fetchMeta([...jobs.keys()], this.proj, signal);
    const result: Stored = {};
    await pool([...jobs], 6, async ([id, list]) => {
      if (signal.aborted) return;
      const m = meta.get(id);
      if (!m) return;
      if (list.every((c) => result[keyOf(c.building)])) return;
      const pixels = await loadPixels(m.thumb, signal);
      if (!pixels) return;
      let any = false;
      for (const c of list) {
        if (result[keyOf(c.building)]) continue;
        const colour = sampleWall(pixels, m, c.building, c.wall);
        if (!colour) continue;
        result[keyOf(c.building)] = [colour.colour, colour.brick ? 1 : 0];
        colours.set(keyOf(c.building), colour);
        any = true;
      }
      if (any) bump();
    });
    if (signal.aborted) return;
    cache
      ?.put(
        key,
        new Response(JSON.stringify(result), { headers: { 'Content-Type': 'application/json' } }),
      )
      .catch(() => {});
  }
}

function apply(stored: Stored) {
  let any = false;
  for (const [id, [colour, brick]] of Object.entries(stored)) {
    colours.set(id, { colour, brick: brick === 1 });
    any = true;
  }
  if (any) bump();
}

/* ---- One sampler per play session (survives remounts of the scene) ---- */

let current: FacadeSampler | undefined;

/** The sampler for this start point (created on first use), or undefined without a Mapillary token. */
export function facadeSamplerFor(center: LatLon): FacadeSampler | undefined {
  if (!TOKEN) return undefined;
  if (current && current.center.lat === center.lat && current.center.lon === center.lon)
    return current;
  current?.dispose();
  current = new FacadeSampler(center);
  return current;
}

export function stopFacadeSampler() {
  current?.dispose();
  current = undefined;
}
