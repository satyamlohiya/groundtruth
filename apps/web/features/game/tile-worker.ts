/// <reference lib="webworker" />
/**
 * Map tile work off the main thread: parsing vector tiles into chunks (roads, buildings, areas,
 * trees...) and loading + smoothing elevation. The main thread only fetches and composes.
 */
import { parseTile, Projection, setSyntheticIdBase, type LatLon, type TileId } from '@groundtruth/osm';
import { loadElevation } from './scene/terrain-data';

// Made-up ids from a range the main thread never reaches (see setSyntheticIdBase).
setSyntheticIdBase(1_000_000_000);

export type TileRequest =
  | { id: number; kind: 'parse'; tile: TileId; buf: ArrayBuffer; center: LatLon }
  | { id: number; kind: 'elevation'; tile: TileId; center: LatLon };

const projections = new Map<string, Projection>();
const projFor = (c: LatLon) => {
  const k = `${c.lat},${c.lon}`;
  let p = projections.get(k);
  if (!p) projections.set(k, (p = new Projection(c)));
  return p;
};

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = async (e: MessageEvent<TileRequest>) => {
  const req = e.data;
  try {
    if (req.kind === 'parse') {
      ctx.postMessage({ id: req.id, ok: true, value: parseTile(req.tile, req.buf, projFor(req.center)) });
    } else {
      const grid = await loadElevation(req.tile, projFor(req.center));
      ctx.postMessage({ id: req.id, ok: true, value: grid }, [grid.heights.buffer]);
    }
  } catch (err) {
    ctx.postMessage({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};

// The bundler loads this module asynchronously: messages sent before this point would be dropped,
// so the client waits for this before sending anything.
ctx.postMessage({ ready: true });
