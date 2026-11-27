import type { Chunk, Vec2 } from '@groundtruth/osm';
import { signsByCell } from '../scene/signs';
import type { Entrance } from './state';

const CELL = 50;
const cache = new WeakMap<Chunk, Entrance[]>();
let grid = new Map<string, Entrance[]>();

/** Entrances for a chunk: one per placed shop sign (same placement as the signs). */
function entrancesOf(chunk: Chunk): Entrance[] {
  let list = cache.get(chunk);
  if (list) return list;
  list = [];
  for (const signs of signsByCell(chunk).values()) {
    for (const s of signs) {
      // Door on the pavement 1.2 m in front of the wall, below the sign.
      list.push({ name: s.poi.name, cls: s.poi.cls, p: [s.c[0] + s.n[0] * 1.2, s.c[1] + s.n[1] * 1.2], n: s.n });
    }
  }
  cache.set(chunk, list);
  return list;
}

/** Rebuild the lookup grid for the loaded chunks. */
export function indexEntrances(chunks: Chunk[]) {
  const g = new Map<string, Entrance[]>();
  for (const c of chunks) {
    for (const e of entrancesOf(c)) {
      const k = `${Math.floor(e.p[0] / CELL)},${Math.floor(e.p[1] / CELL)}`;
      let l = g.get(k);
      if (!l) g.set(k, (l = []));
      l.push(e);
    }
  }
  grid = g;
}

/** Closest entrance within `range` metres of (x, z). */
export function nearestEntrance(x: number, z: number, range = 2.5): Entrance | undefined {
  const gx = Math.floor(x / CELL);
  const gz = Math.floor(z / CELL);
  let best: Entrance | undefined;
  let bd = range;
  for (let i = gx - 1; i <= gx + 1; i++) {
    for (let j = gz - 1; j <= gz + 1; j++) {
      for (const e of grid.get(`${i},${j}`) ?? []) {
        const d = Math.hypot(e.p[0] - x, e.p[1] - z);
        if (d < bd) {
          bd = d;
          best = e;
        }
      }
    }
  }
  return best;
}

export type { Vec2 };
