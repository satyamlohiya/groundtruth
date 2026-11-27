import type { Vec2 } from './types.ts';

/** Signed area; positive = counter-clockwise when viewed from above (+y) in x/z (z south). */
export function signedArea(ring: Vec2[]): number {
  // With z pointing south, the usual shoelace sign flips: CCW seen from above => negative x*z sum.
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j]!;
    const b = ring[i]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return -s / 2;
}

export function area(ring: Vec2[]): number {
  return Math.abs(signedArea(ring));
}

/** Drop the closing duplicate point and consecutive duplicates. */
export function cleanRing(ring: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.05) out.push(p);
  }
  if (out.length > 1) {
    const a = out[0]!;
    const b = out[out.length - 1]!;
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 0.05) out.pop();
  }
  return out;
}

export function withOrientation(ring: Vec2[], ccw: boolean): Vec2[] {
  return signedArea(ring) > 0 === ccw ? ring : [...ring].reverse();
}

export function pointInRing(p: Vec2, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

export function polylineLength(points: Vec2[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  }
  return len;
}

export interface PolylineSample {
  p: Vec2;
  /** Unit direction of travel. */
  dir: Vec2;
  segment: number;
}

/** Point and direction at distance `d` along a polyline (clamped). */
export function sampleAt(points: Vec2[], d: number): PolylineSample {
  let rest = Math.max(0, d);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len === 0) continue;
    const dir: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    if (rest <= len || i === points.length - 1) {
      const t = Math.min(rest, len);
      return { p: [a[0] + dir[0] * t, a[1] + dir[1] * t], dir, segment: i - 1 };
    }
    rest -= len;
  }
  const p = points[0] ?? [0, 0];
  return { p, dir: [1, 0], segment: 0 };
}

/** Closest point on segment ab to p, with its parameter t in [0,1]. */
export function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): { p: Vec2; t: number; d2: number } {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2));
  const q: Vec2 = [a[0] + dx * t, a[1] + dz * t];
  return { p: q, t, d2: (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 };
}

/** Offset a polyline sideways by `off` metres (positive = right of travel direction). */
export function offsetPolyline(points: Vec2[], off: number): Vec2[] {
  const n = points.length;
  if (n < 2) return points.slice();
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const prev = points[Math.max(0, i - 1)]!;
    const next = points[Math.min(n - 1, i + 1)]!;
    const cur = points[i]!;
    const d1 = norm(i > 0 ? sub(cur, prev) : sub(next, cur));
    const d2 = norm(i < n - 1 ? sub(next, cur) : sub(cur, prev));
    // Right of travel in x/z (z south): rotate dir (dx, dz) -> (-dz, dx).
    const n1: Vec2 = [-d1[1], d1[0]];
    const n2: Vec2 = [-d2[1], d2[0]];
    let m = norm([n1[0] + n2[0], n1[1] + n2[1]]);
    let scale = 1 / Math.max(0.35, m[0] * n2[0] + m[1] * n2[1]);
    if (!Number.isFinite(scale)) {
      m = n2;
      scale = 1;
    }
    out.push([cur[0] + m[0] * off * scale, cur[1] + m[1] * off * scale]);
  }
  return out;
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return [a[0] - b[0], a[1] - b[1]];
}

export function norm(v: Vec2): Vec2 {
  const l = Math.hypot(v[0], v[1]);
  return l === 0 ? [0, 0] : [v[0] / l, v[1] / l];
}

/** Deterministic 0..1 hash of an integer (stable per OSM id). */
export function hash01(n: number, salt = 0): number {
  let h = (n ^ (salt * 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}
