import { area } from './geom.ts';
import type { Building, Rect, Vec2 } from './types.ts';

/**
 * Straighten building footprints: walls a few degrees off their building's main direction (tile
 * simplification, hand-traced outlines) are snapped to it, so corners come out square.
 *
 * Neighbours that share a wall share its corners: every corner is a node shared by all the
 * footprints that use it (and a neighbour's corner lying on a wall is inserted into that wall), each
 * wall gets one straightened line, and each node moves once, to the point that best fits the lines
 * of its walls. So party walls stay closed: no gaps or overlaps between terraced houses.
 *
 * Corners on the tile edge (`pin`) never move: the other half of a building cut by a tile edge lives
 * in the next tile. A corner moves at most `maxMove`; a footprint that would fold over itself or
 * change area by more than 5% is left as it was. Holes (courtyards) are kept as they are.
 */
export interface RegularizeOptions {
  /** Snap walls within this many degrees of the building's axes. */
  toleranceDeg?: number;
  /** Largest corner move (m). */
  maxMove?: number;
  /** Tile rectangle: corners on its edges stay put. */
  pin?: Rect;
}

const MERGE = 0.05;
/** Integer key of a grid cell (|cell| < 2^25: ±1 600 km at 5 cm cells). */
const cellKey = (x: number, z: number) => (x + 33554432) * 67108864 + (z + 33554432);

export function regularizeBuildings(buildings: Building[], opts: RegularizeOptions = {}): void {
  const tol = ((opts.toleranceDeg ?? 8) * Math.PI) / 180;
  const maxMove = opts.maxMove ?? 0.8;
  const pin = opts.pin;
  if (buildings.length === 0) return;

  // --- Shared nodes: corners within 5 cm are one node. ---
  const pos: Vec2[] = [];
  const grid = new Map<number, number[]>();
  const nodeAt = (p: Vec2): number => {
    const gx = Math.floor(p[0] / MERGE);
    const gz = Math.floor(p[1] / MERGE);
    for (let x = gx - 1; x <= gx + 1; x++) {
      for (let z = gz - 1; z <= gz + 1; z++) {
        const list = grid.get(cellKey(x, z));
        if (!list) continue;
        for (const n of list) {
          const q = pos[n]!;
          const dx = q[0] - p[0];
          const dz = q[1] - p[1];
          if (dx * dx + dz * dz <= MERGE * MERGE) return n;
        }
      }
    }
    const n = pos.length;
    pos.push([p[0], p[1]]);
    const k = cellKey(gx, gz);
    const list = grid.get(k);
    if (list) list.push(n);
    else grid.set(k, [n]);
    return n;
  };
  let rings: number[][] = buildings.map((b) => b.outer.map(nodeAt));

  // --- T-junctions: a neighbour's corner on my wall becomes a corner of my wall too. ---
  const EDGE_CELL = 8;
  const edgeGrid = new Map<number, number[]>();
  const nodeBuildings = new Map<number, number[]>();
  rings.forEach((r, bi) => {
    for (const n of r) {
      const l = nodeBuildings.get(n);
      if (l) l.push(bi);
      else nodeBuildings.set(n, [bi]);
    }
  });
  // Only footprints that touch another can have a T-junction: index nodes of those.
  const touching = new Set<number>();
  for (const l of nodeBuildings.values()) if (l.length > 1) for (const b of l) touching.add(b);
  for (const n of nodeBuildings.keys()) {
    const p = pos[n]!;
    const k = cellKey(Math.floor(p[0] / EDGE_CELL), Math.floor(p[1] / EDGE_CELL));
    const l = edgeGrid.get(k);
    if (l) l.push(n);
    else edgeGrid.set(k, [n]);
  }
  rings = rings.map((r, bi) => {
    if (!touching.has(bi) || r.length < 3) return r;
    const out: number[] = [];
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      out.push(a);
      const pa = pos[a]!;
      const pb = pos[b]!;
      const dx = pb[0] - pa[0];
      const dz = pb[1] - pa[1];
      const l2 = dx * dx + dz * dz;
      if (l2 < 0.25) continue;
      const found: { t: number; n: number }[] = [];
      const x0 = Math.floor((Math.min(pa[0], pb[0]) - MERGE) / EDGE_CELL);
      const x1 = Math.floor((Math.max(pa[0], pb[0]) + MERGE) / EDGE_CELL);
      const z0 = Math.floor((Math.min(pa[1], pb[1]) - MERGE) / EDGE_CELL);
      const z1 = Math.floor((Math.max(pa[1], pb[1]) + MERGE) / EDGE_CELL);
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          for (const n of edgeGrid.get(cellKey(x, z)) ?? []) {
            if (n === a || n === b) continue;
            const p = pos[n]!;
            const t = ((p[0] - pa[0]) * dx + (p[1] - pa[1]) * dz) / l2;
            if (t <= 0.01 || t >= 0.99) continue;
            const d = Math.hypot(pa[0] + dx * t - p[0], pa[1] + dz * t - p[1]);
            if (d <= MERGE && !found.some((f) => f.n === n)) found.push({ t, n });
          }
        }
      }
      found.sort((u, v) => u.t - v.t);
      for (const f of found) out.push(f.n);
    }
    return out;
  });

  // --- Each footprint's main direction (mod 90°): the one most wall length agrees with, refined
  // over just those walls (a plain average let a genuinely skewed wall tilt the square ones). ---
  const theta = rings.map((r) => {
    const walls: { ang: number; len: number }[] = [];
    for (let i = 0; i < r.length; i++) {
      const a = pos[r[i]!]!;
      const b = pos[r[(i + 1) % r.length]!]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len > 0.3) walls.push({ ang: Math.atan2(b[1] - a[1], b[0] - a[0]), len });
    }
    const off = (u: number, v: number) => {
      const d = (((u - v) % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
      return Math.min(d, Math.PI / 2 - d);
    };
    let best = 0;
    let bestScore = -1;
    // The main direction is one of the long walls: trying only the longest few keeps complex
    // outlines (hundreds of corners) from costing n².
    const candidates = walls.length > 8 ? [...walls].sort((u, v) => v.len - u.len).slice(0, 8) : walls;
    for (const w of candidates) {
      let score = 0;
      for (const o of walls) if (off(o.ang, w.ang) < tol) score += o.len;
      if (score > bestScore) {
        bestScore = score;
        best = w.ang;
      }
    }
    let cx = 0;
    let cy = 0;
    for (const o of walls) {
      if (off(o.ang, best) >= tol) continue;
      cx += o.len * Math.cos(4 * o.ang);
      cy += o.len * Math.sin(4 * o.ang);
    }
    return cx || cy ? Math.atan2(cy, cx) / 4 : best;
  });
  const perimeter = rings.map((r) => {
    let s = 0;
    for (let i = 0; i < r.length; i++) {
      const a = pos[r[i]!]!;
      const b = pos[r[(i + 1) % r.length]!]!;
      s += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return s;
  });

  // --- One line per wall (shared walls once): snapped direction through the wall's midpoint. ---
  // Normal form: n·x = c. The owner (longest footprint using the wall) decides the axes.
  const onPin = (p: Vec2) =>
    !!pin &&
    (Math.abs(p[0] - pin.minX) < 0.02 || Math.abs(p[0] - pin.maxX) < 0.02 || Math.abs(p[1] - pin.minZ) < 0.02 || Math.abs(p[1] - pin.maxZ) < 0.02);
  const walls = new Map<number, { a: number; b: number; owner: number }>();
  rings.forEach((r, bi) => {
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const b = r[(i + 1) % r.length]!;
      if (a === b) continue;
      const key = a < b ? a * 67108864 + b : b * 67108864 + a;
      const w = walls.get(key);
      if (!w) walls.set(key, { a, b, owner: bi });
      else if (perimeter[bi]! > perimeter[w.owner]!) w.owner = bi;
    }
  });
  // Per node: accumulated normal equations (sum n nᵀ, sum n c) of its walls' lines.
  const nn = new Float64Array(pos.length * 3);
  const nc = new Float64Array(pos.length * 2);
  const pinned = new Uint8Array(pos.length);
  for (let n = 0; n < pos.length; n++) if (onPin(pos[n]!)) pinned[n] = 1;
  for (const w of walls.values()) {
    const pa = pos[w.a]!;
    const pb = pos[w.b]!;
    const dx = pb[0] - pa[0];
    const dz = pb[1] - pa[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const ang = Math.atan2(dz, dx);
    const th = theta[w.owner]!;
    const k = Math.round((ang - th) / (Math.PI / 2));
    const snapped = th + (k * Math.PI) / 2;
    // A wall along the tile edge is the cut, not a real wall: keep it exactly where it is.
    const cut = pinned[w.a] && pinned[w.b];
    const dir = !cut && len > 0.3 && Math.abs(ang - snapped) < tol ? snapped : ang;
    const nx = -Math.sin(dir);
    const nz = Math.cos(dir);
    const c = nx * (pa[0] + pb[0]) * 0.5 + nz * (pa[1] + pb[1]) * 0.5;
    // Long walls pull harder than short jogs.
    const wt = Math.min(len, 10);
    for (const n of [w.a, w.b]) {
      nn[n * 3] = nn[n * 3]! + wt * nx * nx;
      nn[n * 3 + 1] = nn[n * 3 + 1]! + wt * nx * nz;
      nn[n * 3 + 2] = nn[n * 3 + 2]! + wt * nz * nz;
      nc[n * 2] = nc[n * 2]! + wt * nx * c;
      nc[n * 2 + 1] = nc[n * 2 + 1]! + wt * nz * c;
    }
  }

  // --- Move each node to the least-squares fit of its lines (a weak pull to where it was settles
  // collinear walls). ---
  const next: Vec2[] = pos.map((p, n) => {
    if (pinned[n]) return p;
    const lam = 0.02;
    const a = nn[n * 3]! + lam;
    const b = nn[n * 3 + 1]!;
    const d = nn[n * 3 + 2]! + lam;
    const rx = nc[n * 2]! + lam * p[0];
    const rz = nc[n * 2 + 1]! + lam * p[1];
    const det = a * d - b * b;
    if (Math.abs(det) < 1e-9) return p;
    const x = (d * rx - b * rz) / det;
    const z = (a * rz - b * rx) / det;
    return Math.hypot(x - p[0], z - p[1]) <= maxMove ? [x, z] : p;
  });

  // --- Keep footprints that stay valid; put back the corners of any that don't. ---
  for (let pass = 0; pass < 2; pass++) {
    let reverted = false;
    rings.forEach((r, bi) => {
      const before = buildings[bi]!.outer;
      const after = r.map((n) => next[n]!);
      const a0 = area(before);
      if (Math.abs(area(after) - a0) <= 0.05 * a0 && !selfIntersects(after)) return;
      for (const n of r) {
        if (next[n] !== pos[n]) {
          next[n] = pos[n]!;
          reverted = true;
        }
      }
    });
    if (!reverted) break;
  }

  rings.forEach((r, bi) => {
    const b = buildings[bi]!;
    const out = dropCollinear(r.map((n) => next[n]!));
    if (out.length >= 3) b.outer = out;
  });
}

/** Drop repeated points and corners where the wall runs straight on (within ~1°). */
function dropCollinear(ring: Vec2[]): Vec2[] {
  const pts: Vec2[] = [];
  for (const p of ring) {
    const l = pts[pts.length - 1];
    if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 0.02) pts.push(p);
  }
  if (pts.length > 1 && Math.hypot(pts[0]![0] - pts[pts.length - 1]![0], pts[0]![1] - pts[pts.length - 1]![1]) <= 0.02) pts.pop();
  let changed = true;
  let out = pts;
  while (changed && out.length > 3) {
    changed = false;
    const keep: Vec2[] = [];
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length]!;
      const p = out[i]!;
      const c = out[(i + 1) % out.length]!;
      const ux = p[0] - a[0];
      const uz = p[1] - a[1];
      const vx = c[0] - p[0];
      const vz = c[1] - p[1];
      const cross = ux * vz - uz * vx;
      const dot = ux * vx + uz * vz;
      if (dot > 0 && Math.abs(cross) < 0.017 * Math.hypot(ux, uz) * Math.hypot(vx, vz)) {
        changed = true;
        continue;
      }
      keep.push(p);
    }
    if (keep.length < 3) break;
    out = keep;
  }
  return out;
}

function selfIntersects(r: Vec2[]): boolean {
  const n = r.length;
  if (n < 4) return false;
  const orient = (p: Vec2, q: Vec2, s: Vec2) => Math.sign((q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]));
  for (let i = 0; i < n; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % n]!;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = r[j]!;
      const d = r[(j + 1) % n]!;
      if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return true;
    }
  }
  return false;
}
