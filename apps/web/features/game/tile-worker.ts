/// <reference lib="webworker" />
/**
 * Map tile work off the main thread: parsing vector tiles into chunks (roads, buildings, areas,
 * trees...), loading + smoothing elevation, and laying out the street furniture of the composed
 * world. The main thread only fetches, composes and builds meshes.
 */
import { parseTile, Projection, setSyntheticIdBase, type LatLon, type TileId } from '@groundtruth/osm';
import { loadElevation } from './scene/terrain-data';
import { layoutProps, type LayoutInput } from './scene/props/layout';
import type { Junction } from './signals';

// Made-up ids from a range the main thread never reaches (see setSyntheticIdBase).
setSyntheticIdBase(1_000_000_000);

export type TileRequest =
  | { id: number; kind: 'parse'; tile: TileId; buf: ArrayBuffer; center: LatLon }
  | { id: number; kind: 'elevation'; tile: TileId; center: LatLon }
  | { id: number; kind: 'layout'; input: LayoutInput; junctions: Junction[] };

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
    if (req.kind === 'layout') {
      // Street furniture for the whole loaded world: 100-500 ms, redone whenever a tile arrives.
      ctx.postMessage({ id: req.id, ok: true, value: layoutProps(req.input, { junctions: req.junctions }) });
    } else if (req.kind === 'parse') {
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
