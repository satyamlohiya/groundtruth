import {
  fetchOverpass,
  landmarkQuery,
  parseLandmarks,
  type DetailedBuilding,
  type OverpassResponse,
  type Projection,
  type Rect,
} from '@groundtruth/osm';

/** Detail cells are 500 m: an exact multiple of the 250 m render cells, so each render cell has one. */
export const DETAIL_CELL = 500;
const LOAD_WITHIN = 450;
const DROP_BEYOND = 1500;
const CACHE = 'osm-landmarks-v1';

export interface DetailCell {
  key: string;
  rect: Rect;
  buildings: DetailedBuilding[];
}

/** Cells are offset by half a cell so the starting point (the place you searched for) sits in the middle of one. */
const OFF = DETAIL_CELL / 2;
export const detailIndex = (v: number) => Math.floor((v + OFF) / DETAIL_CELL);
export const detailKey = (x: number, z: number) => `${detailIndex(x)},${detailIndex(z)}`;

/**
 * Best-effort: fetches buildings with real roof shapes / colours / materials from Overpass for
 * the 500 m cells around the player, one query at a time, nearest first, cached in the browser.
 * Public Overpass is slow and flaky, so the plain tile buildings stay until detail arrives.
 */
export class LandmarkStreamer {
  private cells = new Map<string, DetailCell>();
  private busy = false;
  private failed = new Map<string, number>();

  constructor(
    private readonly proj: Projection,
    private readonly onChange: (cells: DetailCell[]) => void,
  ) {}

  private abort = new AbortController();
  dispose() {
    this.abort.abort();
  }

  update(x: number, z: number) {
    let dropped = false;
    for (const [k, c] of this.cells) {
      const cx = (c.rect.minX + c.rect.maxX) / 2;
      const cz = (c.rect.minZ + c.rect.maxZ) / 2;
      if (Math.hypot(cx - x, cz - z) > DROP_BEYOND) {
        this.cells.delete(k);
        dropped = true;
      }
    }
    if (dropped) this.onChange([...this.cells.values()]);
    if (this.busy) return;
    // Nearest missing cell within range.
    const r = Math.ceil(LOAD_WITHIN / DETAIL_CELL);
    const ix = detailIndex(x);
    const iz = detailIndex(z);
    let best: { key: string; rect: Rect; d: number } | undefined;
    for (let i = ix - r; i <= ix + r; i++) {
      for (let j = iz - r; j <= iz + r; j++) {
        const key = `${i},${j}`;
        if (this.cells.has(key)) continue;
        const f = this.failed.get(key);
        if (f && Date.now() - f < 60_000) continue;
        const rect = { minX: i * DETAIL_CELL - OFF, maxX: (i + 1) * DETAIL_CELL - OFF, minZ: j * DETAIL_CELL - OFF, maxZ: (j + 1) * DETAIL_CELL - OFF };
        const dx = Math.max(rect.minX - x, 0, x - rect.maxX);
        const dz = Math.max(rect.minZ - z, 0, z - rect.maxZ);
        const d = Math.hypot(dx, dz);
        if (d > LOAD_WITHIN) continue;
        if (!best || d < best.d) best = { key, rect, d };
      }
    }
    if (best) void this.load(best.key, best.rect);
  }

  private async load(key: string, rect: Rect) {
    this.busy = true;
    try {
      // Query a margin around the cell so buildings crossing the edge are complete; each building
      // is kept by the cell holding its centroid.
      const m = 80;
      const query = landmarkQuery({ minX: rect.minX - m, maxX: rect.maxX + m, minZ: rect.minZ - m, maxZ: rect.maxZ + m }, this.proj);
      const cacheKey = `https://cache.local/landmarks?q=${encodeURIComponent(query)}`;
      let data: OverpassResponse | undefined;
      let cache: Cache | undefined;
      try {
        cache = await caches.open(CACHE);
        const hit = await cache.match(cacheKey);
        if (hit) data = (await hit.json()) as OverpassResponse;
      } catch {
        cache = undefined;
      }
      if (!data) {
        data = await fetchOverpass(query, { signal: this.abort.signal, perEndpointTimeoutMs: 30_000 });
        cache?.put(cacheKey, new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })).catch(() => {});
      }
      this.cells.set(key, { key, rect, buildings: parseLandmarks(data, this.proj, rect) });
      this.onChange([...this.cells.values()]);
    } catch {
      if (!this.abort.signal.aborted) this.failed.set(key, Date.now());
    } finally {
      this.busy = false;
    }
  }
}
