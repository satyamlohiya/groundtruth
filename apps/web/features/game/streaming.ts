import {
  composeWorld,
  fetchTileWithRetry,
  mapillaryTileUrls,
  parseMapillaryTile,
  Projection,
  rectDistance,
  reverseGeocode,
  tileKey,
  tileRect,
  tilesFor,
  tileTemplate,
  tileUrl,
  type Chunk,
  type LatLon,
  type Place,
  type TileId,
  type World,
} from '@groundtruth/osm';
import { prof } from './prof';
import { relativeTo } from './scene/terrain-data';
import { loadElevationOffThread, parseTileOffThread } from './tile-worker-client';
import { heightGridFor, setHeightGrid, type HeightGrid } from './terrain';

const CACHE = 'osm-data-v1';
/** Free Mapillary client token: real street lights, benches, bins, signs from street-level photos. */
const MAPILLARY_TOKEN = process.env.NEXT_PUBLIC_MAPILLARY_TOKEN;

/** Raw grid height at a point inside the grid's rect, or undefined. */
function sampleRaw(g: HeightGrid, x: number, z: number): number | undefined {
  if (x < g.minX || x > g.maxX || z < g.minZ || z > g.maxZ) return undefined;
  const c = Math.round(((x - g.minX) / (g.maxX - g.minX)) * (g.size - 1));
  const r = Math.round(((z - g.minZ) / (g.maxZ - g.minZ)) * (g.size - 1));
  return g.heights[r * g.size + c];
}
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Keep chunks this much further than the view distance before unloading (hysteresis). */
const UNLOAD_MARGIN = 900;
/**
 * Tiles dropped behind you are kept (parsed, with their height grid and generated meshes, see
 * chunkMemo) for this many tiles, so driving back doesn't download, parse and rebuild them again.
 */
const KEEP_UNLOADED = 24;
/** Wait before retrying a tile that failed. */
const RETRY_AFTER_MS = 8000;

export async function cachedFetch(url: string, signal: AbortSignal, onHeaders: () => void): Promise<ArrayBuffer> {
  let cache: Cache | undefined;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(url);
    if (hit) {
      onHeaders();
      return await hit.arrayBuffer();
    }
  } catch {
    cache = undefined;
  }
  const res = await fetch(url, { signal });
  onHeaders();
  if (res.status === 204 || res.status === 404) return new ArrayBuffer(0);
  if (!res.ok) throw new Error(`Map tile server answered ${res.status}`);
  const buf = await res.arrayBuffer();
  cache?.put(url, new Response(buf.slice(0))).catch(() => {});
  return buf;
}

export interface StreamStatus {
  loading: number;
  retries: number;
}

/**
 * Keeps the map loaded around the player: z14 vector tiles within the view distance are
 * downloaded (browser-cached, retried), parsed into chunks and composed into one world; chunks
 * far behind are dropped. The local coordinate origin stays at the starting point.
 */
export class WorldStreamer {
  readonly proj: Projection;
  private chunks = new Map<string, Chunk>();
  /** Recently unloaded tiles, oldest first (see KEEP_UNLOADED). */
  private unloaded = new Map<string, { chunk: Chunk; grid: HeightGrid | undefined }>();
  private pending = new Set<string>();
  private failedAt = new Map<string, number>();
  private place: Place | undefined;
  private composeTimer: ReturnType<typeof setTimeout> | undefined;
  private retries = 0;
  private abort = new AbortController();
  /** Raw elevation (m above sea level) of the start point; everything is relative to it. */
  private elevationOrigin: number | undefined;

  constructor(
    readonly center: LatLon,
    readonly radius: number,
    private readonly onWorld: (world: World, chunks: Chunk[]) => void,
    private readonly onStatus: (s: StreamStatus) => void,
  ) {
    this.proj = new Projection(center);
  }

  dispose() {
    this.abort.abort();
    clearTimeout(this.composeTimer);
  }

  /**
   * First load: just the tile(s) around the start so you can play quickly; everything else
   * within the view distance streams in right after.
   */
  async start(): Promise<World> {
    const placeP = reverseGeocode(this.center, this.abort.signal);
    // Zero level = the ground at the start point (so the player starts at y = 0).
    const startTile = tilesFor(this.center, 1)[0];
    if (startTile) {
      const g = await loadElevationOffThread(startTile, this.center, this.abort.signal).catch(() => null);
      // If it fails, the first height grid that does load sets the zero level instead (never 0: that
      // would leave the map hundreds of metres up wherever the land isn't at sea level).
      if (g) this.elevationOrigin = sampleRaw(g, 0, 0);
    }
    await this.ensure(0, 0, true, 150);
    this.place = await placeP;
    const world = this.compose();
    void this.ensure(0, 0, false);
    return world;
  }

  /** Call regularly with the player's position: loads what's needed, unloads what's far. */
  update(x: number, z: number) {
    let changed = false;
    for (const [key, c] of this.chunks) {
      if (rectDistance(c.rect, x, z) > this.radius + UNLOAD_MARGIN) {
        this.chunks.delete(key);
        this.unloaded.set(key, { chunk: c, grid: heightGridFor(key) });
        if (this.unloaded.size > KEEP_UNLOADED) this.unloaded.delete(this.unloaded.keys().next().value!);
        setHeightGrid(key, null);
        changed = true;
      }
    }
    if (changed) this.scheduleCompose();
    void this.ensure(x, z, false);
  }

  private needed(x: number, z: number, radius = this.radius): TileId[] {
    return tilesFor(this.proj.toLatLon(x, z), radius);
  }

  private async ensure(x: number, z: number, initial: boolean, radius = this.radius) {
    const now = Date.now();
    let restored = false;
    const todo = this.needed(x, z, radius).filter((t) => {
      const key = tileKey(t);
      // Back to a tile we had: as it was (no download, parse or mesh building).
      const kept = this.unloaded.get(key);
      if (kept && !this.chunks.has(key)) {
        this.unloaded.delete(key);
        if (kept.grid) setHeightGrid(key, kept.grid);
        this.chunks.set(key, kept.chunk);
        restored = true;
        return false;
      }
      if (this.chunks.has(key) || this.pending.has(key)) return false;
      const failed = this.failedAt.get(key);
      return !failed || now - failed > RETRY_AFTER_MS;
    });
    if (restored && !initial) this.scheduleCompose();
    if (todo.length === 0) return;
    const template = await tileTemplate();
    await Promise.all(
      todo.map(async (t) => {
        const key = tileKey(t);
        this.pending.add(key);
        this.status();
        try {
          // Elevation for the same tile, in parallel (best effort: flat if it fails).
          const elevation = loadElevationOffThread(t, this.center, this.abort.signal).catch(() => null);
          const buf = await fetchTileWithRetry(tileUrl(template, t), cachedFetch, this.abort.signal, () => {
            this.retries++;
            this.status();
          });
          const grid = await elevation;
          if (grid) {
            // The first height loaded at the start point becomes y = 0 (the city sits around 0).
            this.elevationOrigin ??= sampleRaw(grid, clamp(0, grid.minX, grid.maxX), clamp(0, grid.minZ, grid.maxZ)) ?? 0;
            setHeightGrid(key, relativeTo(grid, this.elevationOrigin));
          }
          // Parsed in the worker (the buffer is handed over to it).
          const chunk = await parseTileOffThread(t, buf, this.center);
          if (this.abort.signal.aborted) return;
          this.chunks.set(key, chunk);
          this.failedAt.delete(key);
          // Real street furniture arrives later (optional; never holds up the map).
          void this.loadStreetFeatures(t, key);
          if (!initial) this.scheduleCompose();
        } catch (err) {
          if (initial) throw err;
          this.failedAt.set(key, Date.now());
        } finally {
          this.pending.delete(key);
          this.status();
        }
      }),
    );
  }

  /** Mapillary detections for a loaded tile: attached to its chunk, then the world is recomposed. */
  private async loadStreetFeatures(t: TileId, key: string) {
    if (!MAPILLARY_TOKEN) return;
    try {
      const urls = mapillaryTileUrls(t, MAPILLARY_TOKEN);
      const [points, signs] = await Promise.all(
        [urls.points, urls.signs].map((u) => fetchTileWithRetry(u, cachedFetch, this.abort.signal)),
      );
      const chunk = this.chunks.get(key);
      if (!chunk || !points || !signs) return;
      const m = prof('parseMapillaryTile', () => parseMapillaryTile(t, points, signs, this.proj));
      // Mutated in place: the chunk's meshes don't depend on it, only the street props do.
      chunk.street = m.features;
      chunk.streetCoverage = m.coverage;
      this.scheduleCompose();
    } catch {
      // Optional data: the procedural street furniture stays.
    }
  }

    private status() {
    this.onStatus({ loading: this.pending.size, retries: this.retries });
  }

  /** Several tiles often finish together: compose once for all of them. */
  private scheduleCompose() {
    clearTimeout(this.composeTimer);
    this.composeTimer = setTimeout(() => this.compose(), 60);
  }

  private compose(): World {
    const chunks = [...this.chunks.values()];
    const world = prof('composeWorld', () => composeWorld(chunks, this.center, this.radius, this.place));
    this.onWorld(world, chunks);
    return world;
  }

  loadedChunks(): Chunk[] {
    return [...this.chunks.values()];
  }

  /** Is the tile under this point loaded? (Used to keep NPCs off unloaded ground.) */
  isLoaded(x: number, z: number): boolean {
    for (const c of this.chunks.values()) if (rectDistance(c.rect, x, z) === 0) return true;
    return false;
  }

  rectOf(t: TileId) {
    return tileRect(t, this.proj);
  }
}
