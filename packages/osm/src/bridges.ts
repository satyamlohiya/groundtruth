import type { Road, Vec2 } from './types.ts';

/** Clearance per level: a flyover deck (OSM layer=1) runs this high over the street below. */
export const BRIDGE_LEVEL = 6.5;
/** Steepest ramp (rise per metre) of a flyover approach. */
const GRADE = 0.075;
/** Flyover centre lines get a point at least every STEP m so the height profile is smooth. */
const STEP = 6;

/**
 * Lifts flyovers off the ground: sets `elev` (height above the ground per point) on drivable bridges
 * that pass over another road or a railway. Bridges joined end to end form one structure; where a
 * structure meets a ground-level road it ramps down to 0, elsewhere it holds BRIDGE_LEVEL × layer,
 * never steeper than GRADE. Bridges over nothing but water or open ground stay at ground level.
 *
 * Mutates `roads` (call after stitchRoads, before buildGraph): elevated pieces get extra points
 * (new node ids from `newId`) and `elev`.
 */
export function elevateBridges(roads: Road[], newId: () => number): void {
  const bridges = roads.filter((r) => r.bridge && r.drivable && r.points.length >= 2);
  if (bridges.length === 0) return;
  for (const r of bridges) delete r.elev;

  // 1. Structures: bridge pieces that share an end.
  const parent = bridges.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const endOwner = new Map<string, number>();
  bridges.forEach((r, i) => {
    for (const k of [...pointKeys(r, 0), ...pointKeys(r, r.points.length - 1)]) {
      const o = endOwner.get(k);
      if (o === undefined) endOwner.set(k, i);
      else parent[find(o)] = find(i);
    }
  });

  // 2. Which structures pass over something (a road or railway on a lower level).
  const grid = new SegmentGrid();
  for (const r of roads) {
    if (r.drivable || r.kind === 'rail') grid.add(r);
  }
  const crosses = new Set<number>();
  bridges.forEach((r, i) => {
    if (crosses.has(find(i))) return;
    for (let s = 0; s < r.points.length - 1; s++) {
      const a = r.points[s]!;
      const b = r.points[s + 1]!;
      for (const { road: o, i: j } of grid.near(a, b)) {
        if (o === r || (o.bridge && (o.layer ?? 1) >= (r.layer ?? 1))) continue;
        const t = intersect(a, b, o.points[j]!, o.points[j + 1]!);
        if (!t) continue;
        // Crossing in the open span (not where the bridge ends on the road it joins).
        if ((s === 0 && t.t < 0.02) || (s === r.points.length - 2 && t.t > 0.98)) continue;
        {
          crosses.add(find(i));
          return;
        }
      }
    }
  });
  const pieces = bridges.filter((_, i) => crosses.has(find(i)));
  if (pieces.length === 0) return;

  // 3. Smooth profiles need points along the line.
  for (const r of pieces) densify(r, newId);

  // 4. Height at each structure end: 0 where it meets the ground road network, else the deck height,
  //    limited by the ramp from the nearest ground end.
  const groundNodes = new Set<string>();
  for (const r of roads) {
    if (!r.drivable || r.bridge) continue;
    r.points.forEach((_, i) => {
      for (const k of pointKeys(r, i)) groundNodes.add(k);
    });
  }
  const level = (r: Road) => BRIDGE_LEVEL * Math.max(1, Math.min(4, r.layer ?? 1));
  const endH = new Map<string, number>();
  const vertex = (r: Road, i: number) => `n${r.nodes[i]}`;
  for (const r of pieces) {
    for (const i of [0, r.points.length - 1]) {
      const v = vertex(r, i);
      const ground = pointKeys(r, i).some((k) => groundNodes.has(k));
      endH.set(v, Math.min(endH.get(v) ?? Infinity, ground ? 0 : level(r)));
    }
  }
  // Also join ends that touch by position only (node ids can differ across tile seams).
  const byPos = new Map<string, string[]>();
  for (const r of pieces) {
    for (const i of [0, r.points.length - 1]) {
      const k = posKey(r.points[i]!);
      const list = byPos.get(k) ?? [];
      list.push(vertex(r, i));
      byPos.set(k, list);
    }
  }
  const lengths = pieces.map((r) => cumulative(r.points));
  for (let changed = true, guard = 0; changed && guard < 200; guard++) {
    changed = false;
    const relax = (v: string, h: number) => {
      if (h < endH.get(v)! - 1e-6) {
        endH.set(v, h);
        changed = true;
      }
    };
    pieces.forEach((r, n) => {
      const L = lengths[n]![lengths[n]!.length - 1]!;
      const a = vertex(r, 0);
      const b = vertex(r, r.points.length - 1);
      relax(a, endH.get(b)! + GRADE * L);
      relax(b, endH.get(a)! + GRADE * L);
    });
    for (const list of byPos.values()) {
      const lo = Math.min(...list.map((v) => endH.get(v)!));
      for (const v of list) relax(v, lo);
    }
  }

  // 5. Profile along each piece, eased so ramps start and level off smoothly.
  pieces.forEach((r, n) => {
    const s = lengths[n]!;
    const L = s[s.length - 1]!;
    const H = level(r);
    const hA = endH.get(vertex(r, 0))!;
    const hB = endH.get(vertex(r, r.points.length - 1))!;
    const raw = (d: number) => Math.max(0, Math.min(H, hA + GRADE * d, hB + GRADE * (L - d)));
    r.elev = s.map((d, i) => {
      if (i === 0) return hA;
      if (i === s.length - 1) return hB;
      const w = Math.min(14, d, L - d);
      let sum = 0;
      for (let k = -4; k <= 4; k++) sum += raw(d + (w * k) / 4);
      return sum / 9;
    });
  });
}

/** Keys for a point of a road: its node id and its rounded position. */
function pointKeys(r: Road, i: number): string[] {
  return [`n${r.nodes[i]}`, posKey(r.points[i]!)];
}

function posKey(p: Vec2) {
  return `p${Math.round(p[0])},${Math.round(p[1])}`;
}

function cumulative(points: Vec2[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) {
    out.push(out[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  }
  return out;
}

function densify(r: Road, newId: () => number) {
  const pts: Vec2[] = [r.points[0]!];
  const ids: number[] = [r.nodes[0]!];
  for (let i = 1; i < r.points.length; i++) {
    const a = r.points[i - 1]!;
    const b = r.points[i]!;
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP);
    for (let k = 1; k < n; k++) {
      pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      ids.push(newId());
    }
    pts.push(b);
    ids.push(r.nodes[i]!);
  }
  r.points = pts;
  r.nodes = ids;
}

class SegmentGrid {
  private cells = new Map<string, { road: Road; i: number }[]>();
  private static CELL = 40;

  add(r: Road) {
    for (let i = 0; i < r.points.length - 1; i++) {
      for (const k of this.keys(r.points[i]!, r.points[i + 1]!)) {
        let list = this.cells.get(k);
        if (!list) this.cells.set(k, (list = []));
        list.push({ road: r, i });
      }
    }
  }

  near(a: Vec2, b: Vec2): { road: Road; i: number }[] {
    const out = new Set<{ road: Road; i: number }>();
    for (const k of this.keys(a, b)) for (const s of this.cells.get(k) ?? []) out.add(s);
    return [...out];
  }

  private keys(a: Vec2, b: Vec2): string[] {
    const C = SegmentGrid.CELL;
    const out: string[] = [];
    for (let x = Math.floor(Math.min(a[0], b[0]) / C); x <= Math.floor(Math.max(a[0], b[0]) / C); x++) {
      for (let z = Math.floor(Math.min(a[1], b[1]) / C); z <= Math.floor(Math.max(a[1], b[1]) / C); z++) out.push(`${x},${z}`);
    }
    return out;
  }
}

/** Intersection of segments ab and cd: t along ab, u along cd. */
function intersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): { t: number; u: number } | undefined {
  const rx = b[0] - a[0];
  const rz = b[1] - a[1];
  const sx = d[0] - c[0];
  const sz = d[1] - c[1];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return undefined;
  const t = ((c[0] - a[0]) * sz - (c[1] - a[1]) * sx) / den;
  const u = ((c[0] - a[0]) * rz - (c[1] - a[1]) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return undefined;
  return { t, u };
}

/** Height above the ground at `along` metres on a polyline with per-point heights (0 without). */
export function elevationAt(points: Vec2[], elev: number[] | undefined, along: number): number {
  if (!elev) return 0;
  let d = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const l = Math.hypot(points[i + 1]![0] - points[i]![0], points[i + 1]![1] - points[i]![1]);
    if (along <= d + l || i === points.length - 2) {
      const t = l > 0 ? Math.max(0, Math.min(1, (along - d) / l)) : 0;
      return elev[i]! + (elev[i + 1]! - elev[i]!) * t;
    }
    d += l;
  }
  return elev[0] ?? 0;
}
