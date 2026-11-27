import { tileRect, type Projection, type TileId } from '@groundtruth/osm';
import type { HeightGrid } from '../terrain';

/**
 * Free elevation tiles (AWS Terrain Tiles, "Terrarium" encoding: height = R*256 + G + B/256 - 32768 m),
 * same z14 grid as the map tiles, so each chunk has exactly one. Cached in the browser like map tiles.
 */
const URL_TEMPLATE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/14/{x}/{y}.png';
const CACHE = 'osm-terrain-v1';
/** Grid resolution per tile (samples per side). 129 ≈ 9–12 m spacing at mid latitudes. */
export const GRID = 129;

async function fetchPng(url: string, signal?: AbortSignal): Promise<Blob> {
  let cache: Cache | undefined;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(url);
    if (hit) return await hit.blob();
  } catch {
    cache = undefined;
  }
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`terrain ${res.status}`);
  const blob = await res.blob();
  cache?.put(url, new Response(blob.slice(0))).catch(() => {});
  return blob;
}

/** Raw elevation (metres above sea level) for a tile, as a GRID×GRID grid over its local rect. */
export async function loadElevation(tile: TileId, proj: Projection, signal?: AbortSignal): Promise<HeightGrid> {
  const url = URL_TEMPLATE.replace('{x}', String(tile.x)).replace('{y}', String(tile.y));
  const blob = await fetchPng(url, signal);
  // No colour management: the RGB values are data, not colours.
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const px = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  const W = bmp.width;
  const H = bmp.height;
  const raw = (x: number, y: number) => {
    const i = (Math.min(H - 1, y) * W + Math.min(W - 1, x)) * 4;
    return px[i]! * 256 + px[i + 1]! + px[i + 2]! / 256 - 32768;
  };
  const heights = new Float32Array(GRID * GRID);
  for (let r = 0; r < GRID; r++) {
    const fy = (r / (GRID - 1)) * (H - 1);
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    for (let c = 0; c < GRID; c++) {
      const fx = (c / (GRID - 1)) * (W - 1);
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const a = raw(x0, y0) * (1 - tx) + raw(x0 + 1, y0) * tx;
      const b = raw(x0, y0 + 1) * (1 - tx) + raw(x0 + 1, y0 + 1) * tx;
      heights[r * GRID + c] = a * (1 - ty) + b * ty;
    }
  }
  // Tile pixel rows run north -> south = local -z -> +z, columns west -> east = local x: same as the grid.
  const rect = tileRect(tile, proj);
  return { minX: rect.minX, maxX: rect.maxX, minZ: rect.minZ, maxZ: rect.maxZ, size: GRID, heights };
}

/** Shift a raw elevation grid so heights are relative to `origin` metres (the start's ground). */
export function relativeTo(grid: HeightGrid, origin: number): HeightGrid {
  const h = new Float32Array(grid.heights.length);
  for (let i = 0; i < h.length; i++) h[i] = grid.heights[i]! - origin;
  return { ...grid, heights: h };
}
