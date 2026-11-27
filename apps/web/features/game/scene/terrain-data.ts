import { tileRect, type Projection, type TileId } from '@groundtruth/osm';
import { prof } from '../prof';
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

/** Decoded heights (m) of one elevation tile, or null if it can't be loaded (e.g. off the map). */
async function tileHeights(x: number, y: number, signal?: AbortSignal): Promise<{ w: number; h: number; data: Float32Array } | null> {
  const n = 2 ** 14;
  if (y < 0 || y >= n) return null;
  const url = URL_TEMPLATE.replace('{x}', String(((x % n) + n) % n)).replace('{y}', String(y));
  try {
    const blob = await fetchPng(url, signal);
    // No colour management: the RGB values are data, not colours.
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const px = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    const data = new Float32Array(bmp.width * bmp.height);
    for (let i = 0; i < data.length; i++) data[i] = px[i * 4]! * 256 + px[i * 4 + 1]! + px[i * 4 + 2]! / 256 - 32768;
    return { w: bmp.width, h: bmp.height, data };
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

/** Separable Gaussian blur of a w×h grid (edges clamped). */
function blur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const r = Math.ceil(sigma * 3);
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i]! /= sum;
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) v += src[y * w + Math.min(w - 1, Math.max(0, x + i))]! * k[i + r]!;
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) v += tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x]! * k[i + r]!;
      out[y * w + x] = v;
    }
  }
  return out;
}

/** Pixels of the neighbouring tiles used around a tile, so smoothing is identical on both sides of a seam. */
const PAD = 40;
/** Fine smoothing (px, ~6-10 m each): removes single buildings / trees the radar saw as ground. */
const FINE_SIGMA = 3;
/** Wide smoothing (px): the "shape of the land" that small bumps are measured against. */
const BASE_SIGMA = 13;
/** Bumps smaller than this (m) relative to the land's shape are flattened away; real hills stay. */
const FLATTEN = 2.5;

/**
 * Ground elevation (metres above sea level) for a tile, as a GRID×GRID grid over its local rect.
 *
 * The free elevation data is a surface model (radar): in cities and forests it includes rooftops and
 * tree canopy, which makes flat land bumpy. So it is smoothed, and bumps under FLATTEN metres are
 * removed, using the 8 neighbouring tiles as padding so adjacent tiles get exactly the same heights
 * along their shared edge.
 */
export async function loadElevation(tile: TileId, proj: Projection, signal?: AbortSignal): Promise<HeightGrid> {
  const centre = await tileHeights(tile.x, tile.y, signal);
  if (!centre) throw new Error('terrain tile unavailable');
  const { w: W, h: H } = centre;
  const around = await Promise.all(
    [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => (dx || dy ? tileHeights(tile.x + dx, tile.y + dy, signal) : Promise.resolve(centre)))),
  );
  // Padded raw grid: the tile plus PAD pixels of each neighbour (missing neighbours: edge repeated).
  const PW = W + 2 * PAD;
  const PH = H + 2 * PAD;
  const raw = new Float32Array(PW * PH);
  for (let py = 0; py < PH; py++) {
    for (let px = 0; px < PW; px++) {
      let gx = px - PAD;
      let gy = py - PAD;
      const tx = gx < 0 ? -1 : gx >= W ? 1 : 0;
      const ty = gy < 0 ? -1 : gy >= H ? 1 : 0;
      let t = around[(ty + 1) * 3 + (tx + 1)];
      if (t && t.w === W && t.h === H) {
        gx -= tx * W;
        gy -= ty * H;
      } else {
        t = centre;
        gx = Math.min(W - 1, Math.max(0, gx));
        gy = Math.min(H - 1, Math.max(0, gy));
      }
      raw[py * PW + px] = t.data[gy * W + gx]!;
    }
  }
  const fine = prof('terrainBlur', () => blur(raw, PW, PH, FINE_SIGMA));
  const base = prof('terrainBlur', () => blur(fine, PW, PH, BASE_SIGMA));
  const ground = new Float32Array(fine.length);
  for (let i = 0; i < ground.length; i++) {
    const d = fine[i]! - base[i]!;
    ground[i] = base[i]! + Math.sign(d) * Math.max(0, Math.abs(d) - FLATTEN);
  }

  // Sample on the tile's true edges (pixel centres sit at i + 0.5), reading into the padding:
  // the shared edge of two neighbouring tiles then gets identical heights from both.
  const at = (x: number, y: number) => ground[(y + PAD) * PW + (x + PAD)]!;
  const heights = new Float32Array(GRID * GRID);
  for (let r = 0; r < GRID; r++) {
    const fy = (r / (GRID - 1)) * H - 0.5;
    const y0 = Math.floor(fy);
    const ty = fy - y0;
    for (let c = 0; c < GRID; c++) {
      const fx = (c / (GRID - 1)) * W - 0.5;
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const a = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
      const b = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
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
