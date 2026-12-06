import { pointInRing } from './geom.ts';
import type { Building, Road, Vec2 } from './types.ts';

const CELL = 40;
/** Integer key of a grid cell (|cell| < 2^21, i.e. any map within ±80 000 km at 40 m cells). */
const cellKey = (x: number, z: number) => (x + 2097152) * 4194304 + (z + 2097152);

interface Indexed {
  b: Building;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Grid index of building footprints for fast "is this point inside a building?" checks. */
export class BuildingIndex {
  // Numeric keys and a bounding box per footprint: this runs hundreds of thousands of times per
  // tile (road fitting, tree placement), where string keys and testing every polygon in a dense
  // 40 m cell were most of the cost.
  private grid = new Map<number, Indexed[]>();

  constructor(buildings: Building[]) {
    for (const b of buildings) {
      if (b.minHeight > 2) continue; // overhangs don't block the street
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const [x, z] of b.outer) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      const item: Indexed = { b, minX, maxX, minZ, maxZ };
      for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++) {
        for (let z = Math.floor(minZ / CELL); z <= Math.floor(maxZ / CELL); z++) {
          const k = cellKey(x, z);
          let list = this.grid.get(k);
          if (!list) this.grid.set(k, (list = []));
          list.push(item);
        }
      }
    }
  }

  contains(p: Vec2): boolean {
    const list = this.grid.get(cellKey(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL)));
    if (!list) return false;
    const x = p[0];
    const z = p[1];
    for (const it of list) {
      if (x < it.minX || x > it.maxX || z < it.minZ || z > it.maxZ) continue;
      if (pointInRing(p, it.b.outer) && !it.b.holes.some((h) => pointInRing(p, h))) return true;
    }
    return false;
  }

  /** True if an oriented box (centre, yaw, half length along heading, half width) overlaps any building. */
  boxBlocked(c: Vec2, heading: number, halfLength: number, halfWidth: number, margin = 0.4): boolean {
    const fx = Math.cos(heading);
    const fz = -Math.sin(heading);
    const rx = -fz;
    const rz = fx;
    const L = halfLength + margin;
    const W = halfWidth + margin;
    for (const a of [-1, -0.5, 0, 0.5, 1]) {
      for (const b of [-1, 0, 1]) {
        if (this.contains([c[0] + fx * L * a + rx * W * b, c[1] + fz * L * a + rz * W * b])) return true;
      }
    }
    return false;
  }
}

/**
 * Grid index of road segments for "is this point on (or right next to) a road?" checks.
 * Used to keep trees and props off the carriageway even where map road widths are estimates.
 */
export class RoadClearance {
  private grid = new Map<string, { a: Vec2; b: Vec2; half: number }[]>();
  private junctions: Vec2[] = [];
  private static CELL = 30;

  constructor(roads: Road[]) {
    const C = RoadClearance.CELL;
    const uses = new Map<number, number>();
    for (const r of roads) {
      if (r.kind === 'path' || r.kind === 'rail') continue;
      for (const id of r.nodes) uses.set(id, (uses.get(id) ?? 0) + 1);
      for (let i = 1; i < r.points.length; i++) {
        const a = r.points[i - 1]!;
        const b = r.points[i]!;
        const seg = { a, b, half: r.width / 2 };
        const pad = r.width / 2 + 4;
        for (let x = Math.floor((Math.min(a[0], b[0]) - pad) / C); x <= Math.floor((Math.max(a[0], b[0]) + pad) / C); x++) {
          for (let z = Math.floor((Math.min(a[1], b[1]) - pad) / C); z <= Math.floor((Math.max(a[1], b[1]) + pad) / C); z++) {
            const k = `${x},${z}`;
            let list = this.grid.get(k);
            if (!list) this.grid.set(k, (list = []));
            list.push(seg);
          }
        }
      }
    }
    for (const r of roads) r.nodes.forEach((id, i) => (uses.get(id) ?? 0) > 1 && this.junctions.push(r.points[i]!));
  }

  /** True if `p` is at least `margin` metres clear of every carriageway and `junction` m from junctions. */
  clear(p: Vec2, margin: number, junction = 0): boolean {
    const C = RoadClearance.CELL;
    for (const s of this.grid.get(`${Math.floor(p[0] / C)},${Math.floor(p[1] / C)}`) ?? []) {
      const dx = s.b[0] - s.a[0];
      const dz = s.b[1] - s.a[1];
      const l2 = dx * dx + dz * dz;
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dz) / l2));
      const d = Math.hypot(s.a[0] + dx * t - p[0], s.a[1] + dz * t - p[1]);
      if (d < s.half + margin) return false;
    }
    if (junction > 0) {
      for (const j of this.junctions) if (Math.abs(j[0] - p[0]) < junction && Math.abs(j[1] - p[1]) < junction && Math.hypot(j[0] - p[0], j[1] - p[1]) < junction) return false;
    }
    return true;
  }
}

/**
 * Narrow roads that are wider than the gap between the buildings along them (road widths are
 * estimates from the road class; old-town streets are often narrower), and drop sidewalks where
 * there's no room. Without this, buildings stand on the carriageway.
 *
 * Per road: free space to the nearest building on each side, sampled every few metres away from
 * the ends (junction corners are legitimately close); a low percentile is used so one odd sample
 * (a kiosk, a footprint error) doesn't shrink the whole street.
 */
export function fitRoadsToBuildings(roads: Road[], buildings: BuildingIndex, minWidth = 3): void {
  const STEP = 4;
  const END_SKIP = 8;
  for (const r of roads) {
    if (r.kind === 'path' || r.kind === 'rail' || r.kind === 'track' || r.bridge) continue;
    const half = r.width / 2;
    const look = half + 1; // only care whether a building comes within the carriageway (+1 m)
    const free: number[] = [];
    let total = 0;
    for (let i = 1; i < r.points.length; i++) total += Math.hypot(r.points[i]![0] - r.points[i - 1]![0], r.points[i]![1] - r.points[i - 1]![1]);
    if (total < 2 * END_SKIP + STEP) continue;
    let along = 0;
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1]!;
      const b = r.points[i]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) continue;
      const dx = (b[0] - a[0]) / len;
      const dz = (b[1] - a[1]) / len;
      for (let t = (STEP - (along % STEP)) % STEP; t < len; t += STEP) {
        const s = along + t;
        if (s < END_SKIP || s > total - END_SKIP) continue;
        const p: Vec2 = [a[0] + dx * t, a[1] + dz * t];
        // If the centre line itself is inside a building, the map data is off here: skip the sample.
        if (buildings.contains(p)) continue;
        let d = look;
        for (const side of [-1, 1]) {
          for (let k = 0.5; k < d; k += 0.5) {
            if (buildings.contains([p[0] - dz * k * side, p[1] + dx * k * side])) {
              d = k;
              break;
            }
          }
        }
        free.push(d);
      }
      along += len;
    }
    if (free.length < 3) continue;
    free.sort((p, q) => p - q);
    const room = free[Math.floor(free.length * 0.2)]!;
    if (room >= look) continue;
    // Narrower carriageway (keeping a little gap to the walls); no sidewalk squeezed in.
    r.width = Math.max(minWidth, Math.min(r.width, 2 * room - 0.4));
    r.sidewalk = false;
  }
}
