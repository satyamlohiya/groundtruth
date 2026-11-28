import type { Area, Rect, Vec2, WaterClass } from '@groundtruth/osm';

/**
 * Where boats can sail. All water areas (tiles cut rivers and the sea into tile-sized pieces) are
 * rasterised into one grid, a distance transform gives every wet cell its clearance (metres to the
 * nearest bank), and lanes are traced along the clearance ridge: down the middle of a river round
 * its bends, across lakes, and along the open sea. Each lane knows its narrowest clearance, so the
 * game only sends boats that fit (no cruise ship up a canal).
 */

export type LaneClass = 'sea' | 'lake' | 'river';

export interface Lane {
  points: Vec2[];
  /** Cumulative length at each point. */
  s: number[];
  len: number;
  /** Narrowest clearance (m from the middle of the lane to a bank) along the lane. */
  minClear: number;
  /** Typical clearance (median). */
  clear: number;
  cls: LaneClass;
}

const CLASS_ID: Record<WaterClass, number> = { sea: 1, lake: 2, river: 3, pool: 4 };

interface Grid {
  minX: number;
  minZ: number;
  cell: number;
  w: number;
  h: number;
  /** Clearance in metres (0 = dry). */
  clear: Float32Array;
  /** Water class id per cell (0 unknown). */
  cls: Uint8Array;
}

function rasterise(areas: Area[], ext: Rect): Grid | null {
  const water = areas.filter((a) => a.kind === 'water' && a.water !== 'pool');
  if (!water.length) return null;
  const spanX = ext.maxX - ext.minX;
  const spanZ = ext.maxZ - ext.minZ;
  const cell = Math.max(6, Math.max(spanX, spanZ) / 700);
  const w = Math.ceil(spanX / cell);
  const h = Math.ceil(spanZ / cell);
  const wet = new Uint8Array(w * h);
  const cls = new Uint8Array(w * h);
  const rows: number[][] = Array.from({ length: h }, () => []);
  for (const a of water) {
    for (const r of rows) r.length = 0;
    for (const ring of [a.outer, ...a.holes]) {
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!;
        const q = ring[(i + 1) % ring.length]!;
        const z0 = Math.min(p[1], q[1]);
        const z1 = Math.max(p[1], q[1]);
        const r0 = Math.max(0, Math.ceil((z0 - ext.minZ) / cell - 0.5));
        const r1 = Math.min(h - 1, Math.floor((z1 - ext.minZ) / cell - 0.5));
        for (let r = r0; r <= r1; r++) {
          const z = ext.minZ + (r + 0.5) * cell;
          if (z < z0 || z >= z1) continue;
          rows[r]!.push(p[0] + ((z - p[1]) / (q[1] - p[1])) * (q[0] - p[0]));
        }
      }
    }
    const id = a.water ? CLASS_ID[a.water] : 0;
    for (let r = 0; r < h; r++) {
      const xs = rows[r]!.sort((x, y) => x - y);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil((xs[k]! - ext.minX) / cell - 0.5));
        const c1 = Math.min(w - 1, Math.floor((xs[k + 1]! - ext.minX) / cell - 0.5));
        for (let c = c0; c <= c1; c++) {
          wet[r * w + c] = 1;
          if (id) cls[r * w + c] = id;
        }
      }
    }
  }
  // Chamfer distance to the nearest dry cell (the map edge doesn't count as a bank).
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = wet[i] ? INF : 0;
  const D1 = 1;
  const D2 = Math.SQRT2;
  const relax = (i: number, j: number, k: number) => {
    if (d[j]! + k < d[i]!) d[i] = d[j]! + k;
  };
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      if (!d[i]) continue;
      if (c > 0) relax(i, i - 1, D1);
      if (r > 0) {
        relax(i, i - w, D1);
        if (c > 0) relax(i, i - w - 1, D2);
        if (c < w - 1) relax(i, i - w + 1, D2);
      }
    }
  }
  for (let r = h - 1; r >= 0; r--) {
    for (let c = w - 1; c >= 0; c--) {
      const i = r * w + c;
      if (!d[i]) continue;
      if (c < w - 1) relax(i, i + 1, D1);
      if (r < h - 1) {
        relax(i, i + w, D1);
        if (c < w - 1) relax(i, i + w + 1, D2);
        if (c > 0) relax(i, i + w - 1, D2);
      }
    }
  }
  const clear = new Float32Array(w * h);
  // Open water with no bank in the loaded map: cap at 600 m.
  for (let i = 0; i < d.length; i++) clear[i] = Math.min(600, d[i]! >= INF ? 600 : d[i]! * cell);
  return { minX: ext.minX, minZ: ext.minZ, cell, w, h, clear, cls };
}

function cellOf(g: Grid, x: number, z: number): number {
  const c = Math.floor((x - g.minX) / g.cell);
  const r = Math.floor((z - g.minZ) / g.cell);
  if (c < 0 || r < 0 || c >= g.w || r >= g.h) return -1;
  return r * g.w + c;
}

function clearAt(g: Grid, x: number, z: number): number {
  const i = cellOf(g, x, z);
  return i < 0 ? 0 : g.clear[i]!;
}

/** Minimum clearance for a lane at all (smallest boats need ~4 m either side). */
const NEED = 7;

function trace(g: Grid, start: Vec2, dir: Vec2, maxLen: number): Vec2[] {
  const step = Math.max(8, g.cell * 1.5);
  const out: Vec2[] = [];
  let p = start;
  let d = dir;
  for (let n = 0; n * step < maxLen; n++) {
    let best: { q: Vec2; d: Vec2; score: number } | null = null;
    for (let a = -32; a <= 32; a += 8) {
      const t = (a * Math.PI) / 180;
      const nd: Vec2 = [d[0] * Math.cos(t) - d[1] * Math.sin(t), d[0] * Math.sin(t) + d[1] * Math.cos(t)];
      const q: Vec2 = [p[0] + nd[0] * step, p[1] + nd[1] * step];
      // Look a bit further too, so the lane doesn't steer into a dead end.
      const c = Math.min(clearAt(g, q[0], q[1]), clearAt(g, q[0] + nd[0] * step * 2, q[1] + nd[1] * step * 2) + step);
      if (c < NEED) continue;
      const score = Math.min(c, 120) - Math.abs(a) * 0.25;
      if (!best || score > best.score) best = { q, d: nd, score };
    }
    if (!best) break;
    p = best.q;
    d = best.d;
    out.push(p);
  }
  return out;
}

function classify(g: Grid, pts: Vec2[], len: number, clear: number): LaneClass | null {
  const votes = [0, 0, 0, 0, 0];
  for (const p of pts) {
    const i = cellOf(g, p[0], p[1]);
    if (i >= 0) votes[g.cls[i]!]!++;
  }
  let best = 0;
  for (let k = 1; k < votes.length; k++) if (votes[k]! > votes[best]! || (best === 0 && votes[k]! > pts.length * 0.2)) best = k;
  if (best === 4) return null;
  if (best === 1) return 'sea';
  if (best === 2) return 'lake';
  if (best === 3) return 'river';
  // Unknown: long and narrow = river, very wide open water = sea, else a lake.
  if (clear > 350) return 'sea';
  return len / Math.max(1, 2 * clear) > 5 ? 'river' : 'lake';
}

/** Up to `max` lanes over the water in `areas`, best (widest) first. */
export function findLanes(areas: Area[], ext: Rect, max = 10): Lane[] {
  const g = rasterise(areas, ext);
  if (!g) return [];
  const claimed = new Uint8Array(g.w * g.h);
  const lanes: Lane[] = [];
  const order = Array.from(g.clear.keys())
    .filter((i) => g.clear[i]! >= NEED + 3)
    .sort((a, b) => g.clear[b]! - g.clear[a]!);
  for (const seed of order) {
    if (lanes.length >= max) break;
    if (claimed[seed]) continue;
    const sx = g.minX + ((seed % g.w) + 0.5) * g.cell;
    const sz = g.minZ + (Math.floor(seed / g.w) + 0.5) * g.cell;
    // Direction along the water: the one whose clearance holds up longest both ways.
    let dir: Vec2 = [1, 0];
    let bestRun = -1;
    for (let k = 0; k < 16; k++) {
      const t = (k * Math.PI) / 16;
      const v: Vec2 = [Math.cos(t), Math.sin(t)];
      let run = 0;
      for (const sgn of [1, -1]) {
        for (let m = 1; m <= 40; m++) {
          const c = clearAt(g, sx + v[0] * sgn * m * 15, sz + v[1] * sgn * m * 15);
          if (c < NEED) break;
          run += Math.min(c, 100);
        }
      }
      if (run > bestRun) {
        bestRun = run;
        dir = v;
      }
    }
    const fwd = trace(g, [sx, sz], dir, 3500);
    const back = trace(g, [sx, sz], [-dir[0], -dir[1]], 3500);
    const points: Vec2[] = [...back.reverse(), [sx, sz], ...fwd];
    // Claim the water this lane covers so the next lane goes somewhere else.
    for (const p of points) {
      const rad = Math.min(clearAt(g, p[0], p[1]), 150) + 20;
      const cr = Math.ceil(rad / g.cell);
      const c0 = Math.floor((p[0] - g.minX) / g.cell);
      const r0 = Math.floor((p[1] - g.minZ) / g.cell);
      for (let r = r0 - cr; r <= r0 + cr; r++) {
        for (let c = c0 - cr; c <= c0 + cr; c++) {
          if (r < 0 || c < 0 || r >= g.h || c >= g.w) continue;
          if ((r - r0) ** 2 + (c - c0) ** 2 <= cr * cr) claimed[r * g.w + c] = 1;
        }
      }
    }
    const s = [0];
    for (let i = 1; i < points.length; i++) s.push(s[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
    const len = s[s.length - 1]!;
    if (len < 80) continue;
    const cs = points.map((p) => clearAt(g, p[0], p[1])).sort((a, b) => a - b);
    // Ignore the last few metres at the ends (where the trace runs into the bank).
    const minClear = cs[Math.min(cs.length - 1, Math.floor(cs.length * 0.05))]!;
    const clear = cs[Math.floor(cs.length / 2)]!;
    const cls = classify(g, points, len, clear);
    if (!cls) continue;
    lanes.push({ points, s, len, minClear, clear, cls });
  }
  return lanes;
}

/** Point and unit tangent at distance `d` along a lane. */
export function laneAt(l: Lane, d: number, out: { x: number; z: number; tx: number; tz: number }) {
  const s = l.s;
  const t = Math.max(0, Math.min(l.len, d));
  let lo = 0;
  let hi = s.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s[mid]! <= t) lo = mid;
    else hi = mid;
  }
  const a = l.points[lo]!;
  const b = l.points[hi] ?? a;
  const seg = s[hi]! - s[lo]! || 1;
  const f = (t - s[lo]!) / seg;
  out.x = a[0] + (b[0] - a[0]) * f;
  out.z = a[1] + (b[1] - a[1]) * f;
  out.tx = (b[0] - a[0]) / seg;
  out.tz = (b[1] - a[1]) / seg;
  return out;
}
