/**
 * Ground height anywhere in the loaded world (metres, relative to the starting point's ground).
 * Filled per map tile from free elevation data (see scene/terrain-data.ts); 0 where nothing is loaded.
 *
 * Use `groundY(x, z)` for anything placed on the ground (props, NPCs, boats, interiors' doors...).
 */
export interface HeightGrid {
  /** Local-metre rectangle the grid covers. */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Samples per side (square grid), row-major from minZ to maxZ, minX to maxX. */
  size: number;
  heights: Float32Array;
}

const grids = new Map<string, HeightGrid>();
let version = 0;

export function setHeightGrid(key: string, grid: HeightGrid | null) {
  if (grid) grids.set(key, grid);
  else grids.delete(key);
  lastGrid = null;
  version++;
}

/** Changes whenever a grid is added or removed (cheap cache key for geometry built on terrain). */
export function terrainVersion() {
  return version;
}

function sample(g: HeightGrid, x: number, z: number): number {
  const fx = ((x - g.minX) / (g.maxX - g.minX)) * (g.size - 1);
  const fz = ((z - g.minZ) / (g.maxZ - g.minZ)) * (g.size - 1);
  const x0 = Math.max(0, Math.min(g.size - 2, Math.floor(fx)));
  const z0 = Math.max(0, Math.min(g.size - 2, Math.floor(fz)));
  const tx = Math.max(0, Math.min(1, fx - x0));
  const tz = Math.max(0, Math.min(1, fz - z0));
  const h = g.heights;
  const i = z0 * g.size + x0;
  const a = h[i]! * (1 - tx) + h[i + 1]! * tx;
  const b = h[i + g.size]! * (1 - tx) + h[i + g.size + 1]! * tx;
  return a * (1 - tz) + b * tz;
}

let lastGrid: HeightGrid | null = null;

/** Ground height at local (x, z), bilinear; 0 outside loaded tiles. */
export function groundY(x: number, z: number): number {
  const g = lastGrid;
  if (g && x >= g.minX && x <= g.maxX && z >= g.minZ && z <= g.maxZ) return sample(g, x, z);
  for (const grid of grids.values()) {
    if (x >= grid.minX && x <= grid.maxX && z >= grid.minZ && z <= grid.maxZ) {
      lastGrid = grid;
      return sample(grid, x, z);
    }
  }
  return 0;
}

/** The height grid registered for a chunk key, if any. */
export function heightGridFor(key: string): HeightGrid | undefined {
  return grids.get(key);
}
