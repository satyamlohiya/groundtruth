import type { Road, Vec2 } from './types.ts';

/**
 * Vector tiles are simplified and cut at tile edges, so roads that meet don't always share a
 * vertex (and so a node id). This rebuilds junctions between drivable roads:
 *  - roads that cross get a shared vertex at the crossing (unless one is a bridge);
 *  - road ends that stop on (or just short of) another road snap onto it;
 *  - road ends that touch other road ends (tile seams) are merged.
 * Mutates `roads` in place (points and nodes).
 */
export function stitchRoads(roads: Road[], newId: () => number): void {
  const drivable = roads.filter((r) => r.drivable && r.points.length >= 2);
  const CELL = 25;
  interface Seg {
    road: number;
    i: number;
  }
  const grid = new Map<string, Seg[]>();
  const key = (x: number, z: number) => `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
  drivable.forEach((r, ri) => {
    for (let i = 0; i < r.points.length - 1; i++) {
      const a = r.points[i]!;
      const b = r.points[i + 1]!;
      const minX = Math.floor((Math.min(a[0], b[0]) - 2) / CELL);
      const maxX = Math.floor((Math.max(a[0], b[0]) + 2) / CELL);
      const minZ = Math.floor((Math.min(a[1], b[1]) - 2) / CELL);
      const maxZ = Math.floor((Math.max(a[1], b[1]) + 2) / CELL);
      for (let x = minX; x <= maxX; x++) {
        for (let z = minZ; z <= maxZ; z++) {
          const k = `${x},${z}`;
          let list = grid.get(k);
          if (!list) grid.set(k, (list = []));
          list.push({ road: ri, i });
        }
      }
    }
  });

  /** Points to insert: per road, per segment, at parameter t with a node id. */
  const inserts = new Map<number, { i: number; t: number; p: Vec2; id: number }[]>();
  const addInsert = (road: number, i: number, t: number, p: Vec2, id: number) => {
    let list = inserts.get(road);
    if (!list) inserts.set(road, (list = []));
    list.push({ i, t, p, id });
  };

  // 1. Crossings.
  const seen = new Set<string>();
  for (const list of grid.values()) {
    for (let x = 0; x < list.length; x++) {
      for (let y = x + 1; y < list.length; y++) {
        const s1 = list[x]!;
        const s2 = list[y]!;
        if (s1.road === s2.road) continue;
        const pair = s1.road < s2.road ? `${s1.road}:${s1.i}|${s2.road}:${s2.i}` : `${s2.road}:${s2.i}|${s1.road}:${s1.i}`;
        if (seen.has(pair)) continue;
        seen.add(pair);
        const r1 = drivable[s1.road]!;
        const r2 = drivable[s2.road]!;
        // Roads on different levels (a flyover over a street, stacked bridges) only pass over each other.
        if (!sameLevel(r1, r2)) continue;
        const hit = intersect(r1.points[s1.i]!, r1.points[s1.i + 1]!, r2.points[s2.i]!, r2.points[s2.i + 1]!);
        if (!hit) continue;
        // Skip crossings that are really the shared end vertex (already a junction by id).
        const id = sharedId(r1, s1.i, hit.t, r2, s2.i, hit.u) ?? newId();
        addInsert(s1.road, s1.i, hit.t, hit.p, id);
        addInsert(s2.road, s2.i, hit.u, hit.p, id);
      }
    }
  }

  // 2. Dangling ends near another road.
  drivable.forEach((r, ri) => {
    for (const end of [0, r.points.length - 1]) {
      const p = r.points[end]!;
      let best: { road: number; i: number; t: number; q: Vec2; d: number } | undefined;
      for (const s of grid.get(key(p[0], p[1])) ?? []) {
        if (s.road === ri) continue;
        const o = drivable[s.road]!;
        const a = o.points[s.i]!;
        const b = o.points[s.i + 1]!;
        const h = closest(p, a, b);
        // A street ending under a flyover must not snap up onto it: across levels, only end to end.
        if (!sameLevel(r, o) && !(s.i === 0 && h.t < 0.01) && !(s.i === o.points.length - 2 && h.t > 0.99)) continue;
        if (h.d < 3 && (!best || h.d < best.d)) best = { road: s.road, i: s.i, t: h.t, q: h.q, d: h.d };
      }
      if (!best) continue;
      const o = drivable[best.road]!;
      // Reuse an existing vertex of the other road when close to one.
      let id: number;
      const va = o.points[best.i]!;
      const vb = o.points[best.i + 1]!;
      if (dist(best.q, va) < 1) {
        id = o.nodes[best.i]!;
        best.q = va;
      } else if (dist(best.q, vb) < 1) {
        id = o.nodes[best.i + 1]!;
        best.q = vb;
      } else {
        id = newId();
        addInsert(best.road, best.i, best.t, best.q, id);
      }
      r.points[end] = best.q;
      r.nodes[end] = id;
    }
  });

  // 3. Apply inserts.
  for (const [ri, list] of inserts) {
    const r = drivable[ri]!;
    list.sort((a, b) => a.i - b.i || a.t - b.t);
    const pts: Vec2[] = [];
    const ids: number[] = [];
    let k = 0;
    for (let i = 0; i < r.points.length; i++) {
      pushPoint(pts, ids, r.points[i]!, r.nodes[i]!);
      while (k < list.length && list[k]!.i === i) {
        pushPoint(pts, ids, list[k]!.p, list[k]!.id);
        k++;
      }
    }
    r.points = pts;
    r.nodes = ids;
  }
}

/** Append a vertex; a vertex within 0.5 m of the previous one replaces it (keeping a junction id). */
function pushPoint(pts: Vec2[], ids: number[], p: Vec2, id: number) {
  const last = pts[pts.length - 1];
  if (last && dist(last, p) < 0.5) {
    // Prefer ids shared with other roads (positive or inserted) over plain shape vertices: keep the newer one.
    ids[ids.length - 1] = id;
    return;
  }
  pts.push(p);
  ids.push(id);
}

function sharedId(r1: Road, i1: number, t: number, r2: Road, i2: number, u: number): number | undefined {
  const n1 = t < 0.01 ? r1.nodes[i1] : t > 0.99 ? r1.nodes[i1 + 1] : undefined;
  const n2 = u < 0.01 ? r2.nodes[i2] : u > 0.99 ? r2.nodes[i2 + 1] : undefined;
  if (n1 !== undefined && n1 === n2) return n1;
  return undefined;
}

function sameLevel(a: Road, b: Road) {
  return a.bridge === b.bridge && (a.layer ?? 0) === (b.layer ?? 0);
}

function dist(a: Vec2, b: Vec2) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function closest(p: Vec2, a: Vec2, b: Vec2) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
  const q: Vec2 = [a[0] + dx * t, a[1] + dz * t];
  return { t, q, d: dist(p, q) };
}

function intersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): { p: Vec2; t: number; u: number } | undefined {
  const rx = b[0] - a[0];
  const rz = b[1] - a[1];
  const sx = d[0] - c[0];
  const sz = d[1] - c[1];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return undefined;
  const t = ((c[0] - a[0]) * sz - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * rz - (c[1] - a[1]) * rx) / den;
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return undefined;
  return { p: [a[0] + rx * t, a[1] + rz * t], t, u };
}
