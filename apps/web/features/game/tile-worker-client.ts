import { parseTile, Projection, type Chunk, type LatLon, type TileId } from '@groundtruth/osm';
import { prof } from './prof';
import type { HeightGrid } from './terrain';
import { loadElevation } from './scene/terrain-data';
import { layoutProps, type LayoutInput, type PropLayout } from './scene/props/layout';
import type { Junction } from './signals';

/**
 * Runs tile parsing / elevation in a Web Worker (one, so road junction ids stay consistent across
 * tiles). Falls back to the main thread if workers aren't available.
 */
let worker: Worker | null | undefined;
/** Requests wait for the worker's "ready" message (messages sent earlier would be lost). */
let ready: Promise<void> = Promise.resolve();
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  // The dev server's bundler doesn't finish loading a worker that imports shared chunks (it just
  // never starts), so development parses on the main thread; production builds use the worker.
  if (process.env.NODE_ENV !== 'production') return (worker = null);
  try {
    worker = new Worker(new URL('./tile-worker.ts', import.meta.url), { type: 'module' });
    let markReady = () => {};
    ready = new Promise((r) => (markReady = r));
    // No "ready" within 10 s: give up on the worker and parse on the main thread.
    const timeout = setTimeout(() => worker?.onerror?.(new ErrorEvent('error')), 10_000);
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; value?: unknown; error?: string; ready?: boolean }>) => {
      if (e.data.ready) {
        clearTimeout(timeout);
        (globalThis as Record<string, unknown>).__tileWorker = 'ready';
        markReady();
        return;
      }
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data.value);
      else p.reject(new Error(e.data.error ?? 'worker failed'));
    };
    worker.onerror = () => {
      // Broken worker (e.g. bundling issue): reject what's waiting and use the main thread from now on.
      clearTimeout(timeout);
      (globalThis as Record<string, unknown>).__tileWorker = 'failed';
      for (const p of pending.values()) p.reject(new Error('tile worker crashed'));
      pending.clear();
      worker?.terminate();
      worker = null;
      markReady();
    };
  } catch {
    worker = null;
  }
  return worker;
}

function call<T>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> | null {
  const w = getWorker();
  if (!w) return null;
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    void ready.then(() => {
      if (!pending.has(id)) return; // the worker failed meanwhile (already rejected)
      w.postMessage({ ...msg, id }, transfer);
    });
  });
}

const projections = new Map<string, Projection>();
const projFor = (c: LatLon) => {
  const k = `${c.lat},${c.lon}`;
  let p = projections.get(k);
  if (!p) projections.set(k, (p = new Projection(c)));
  return p;
};

/** Parse a vector tile into a chunk (in the worker; the buffer is transferred, don't reuse it). */
export async function parseTileOffThread(tile: TileId, buf: ArrayBuffer, center: LatLon): Promise<Chunk> {
  const job = call<Chunk>({ kind: 'parse', tile, buf, center }, [buf]);
  if (!job) return prof('parseTile', () => parseTile(tile, buf, projFor(center)));
  try {
    return await job;
  } catch (err) {
    // Worker gone before it got the tile (buffer still here): do it here. Otherwise the streamer
    // marks the tile failed and fetches it again.
    if (buf.byteLength > 0) return parseTile(tile, buf, projFor(center));
    throw err;
  }
}

/** Elevation grid for a tile, smoothed (in the worker). */
export async function loadElevationOffThread(tile: TileId, center: LatLon, signal?: AbortSignal): Promise<HeightGrid> {
  const job = call<HeightGrid>({ kind: 'elevation', tile, center });
  if (job) {
    try {
      const grid = await job;
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
      return grid;
    } catch (err) {
      if (signal?.aborted) throw err;
    }
  }
  return loadElevation(tile, projFor(center), signal);
}

/** Street furniture layout for the composed world (in the worker; on the main thread without one). */
export async function layoutPropsOffThread(input: LayoutInput, junctions: Junction[]): Promise<PropLayout> {
  const job = call<PropLayout>({ kind: 'layout', input, junctions });
  if (job) {
    try {
      return await job;
    } catch {
      // Worker gone: do it here.
    }
  }
  return prof('layoutProps', () => layoutProps(input, { junctions }));
}
