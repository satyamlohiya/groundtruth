import { BuildingIndex } from './spatial.ts';
import { sidewalkWidth } from './tags.ts';
import type { Building, Road, Vec2 } from './types.ts';

/**
 * Fit roads to their street canyon. Map road widths are estimates by road class (an avenue gets the
 * same 11 m as a small-town main road), so in dense cities the carriageway ends up far narrower
 * than the space between the buildings, and the leftover reads as a huge pavement. This measures
 * where the curb really is, per road, from:
 *  - separately mapped sidewalks (footways running parallel to the road, common in big cities), and
 *  - the building lines on both sides (a real pavement is ~2.5-6 m wide),
 * then widens the carriageway to match (never narrower than the class default, capped), adds lanes,
 * and sets the pavement width so it reaches the buildings. Deterministic; runs per map tile.
 */

const FIT_KINDS = new Set(['primary', 'secondary', 'tertiary', 'residential', 'trunk']);
/** Pavement assumed between the curb and a building front when only buildings are known. */
const PAVEMENT = 3.6;
const SAMPLE_EVERY = 12;
const MAX_PROBE = 30;

interface Seg {
  a: Vec2;
  b: Vec2;
  dir: Vec2;
}

class SegGrid {
  private cells = new Map<string, Seg[]>();
  private cell = 25;
  add(a: Vec2, b: Vec2) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 0.5) return;
    const s: Seg = { a, b, dir: [(b[0] - a[0]) / L, (b[1] - a[1]) / L] };
    const x0 = Math.floor(Math.min(a[0], b[0]) / this.cell);
    const x1 = Math.floor(Math.max(a[0], b[0]) / this.cell);
    const z0 = Math.floor(Math.min(a[1], b[1]) / this.cell);
    const z1 = Math.floor(Math.max(a[1], b[1]) / this.cell);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const k = `${x},${z}`;
      let l = this.cells.get(k);
      if (!l) this.cells.set(k, (l = []));
      l.push(s);
    }
  }
  near(p: Vec2, r: number): Seg[] {
    const out = new Set<Seg>();
    const x0 = Math.floor((p[0] - r) / this.cell);
    const x1 = Math.floor((p[0] + r) / this.cell);
    const z0 = Math.floor((p[1] - r) / this.cell);
    const z1 = Math.floor((p[1] + r) / this.cell);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) for (const s of this.cells.get(`${x},${z}`) ?? []) out.add(s);
    return [...out];
  }
}

/** Distance along the ray p + t*n (t > 0) to segment s, or Infinity. */
function rayHit(p: Vec2, n: Vec2, s: Seg): number {
  const ex = s.b[0] - s.a[0];
  const ez = s.b[1] - s.a[1];
  const den = n[0] * ez - n[1] * ex;
  if (Math.abs(den) < 1e-9) return Infinity;
  const wx = s.a[0] - p[0];
  const wz = s.a[1] - p[1];
  const t = (wx * ez - wz * ex) / den;
  const u = (wx * n[1] - wz * n[0]) / den;
  return t > 0 && u >= 0 && u <= 1 ? t : Infinity;
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

export function fitRoadsToStreets(roads: Road[], buildings: Building[]): void {
  if (!roads.length) return;
  const index = new BuildingIndex(buildings);
  const paths = new SegGrid();
  for (const r of roads) {
    if (r.kind !== 'path') continue;
    for (let i = 1; i < r.points.length; i++) paths.add(r.points[i - 1]!, r.points[i]!);
  }
  for (const r of roads) {
    if (!r.drivable || !r.sidewalk || r.bridge || !FIT_KINDS.has(r.kind)) continue;
    const curb: number[] = [];
    const front: number[] = [];
    let walked = 0;
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1]!;
      const b = r.points[i]!;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 1) continue;
      const d: Vec2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      // Samples away from the segment ends (junctions: cross streets and corner gaps).
      for (let t = Math.min(6, L / 2); t < L - Math.min(6, L / 2) + 1e-6; t += SAMPLE_EVERY) {
        const p: Vec2 = [a[0] + d[0] * t, a[1] + d[1] * t];
        for (const side of [1, -1]) {
          const n: Vec2 = [-d[1] * side, d[0] * side];
          // A separately mapped sidewalk running alongside.
          let f = Infinity;
          for (const s of paths.near(p, 22)) {
            if (Math.abs(s.dir[0] * d[0] + s.dir[1] * d[1]) < 0.95) continue;
            f = Math.min(f, rayHit(p, n, s));
          }
          // The building front.
          let bd = Infinity;
          for (let k = 1.5; k <= MAX_PROBE; k += 0.75) {
            if (index.contains([p[0] + n[0] * k, p[1] + n[1] * k])) {
              bd = k;
              break;
            }
          }
          if (f >= 3 && f <= 20 && (bd === Infinity || f < bd)) curb.push(f - 1.6);
          else if (bd >= 5 && bd < MAX_PROBE) curb.push(bd - PAVEMENT);
          if (bd < MAX_PROBE) front.push(bd);
        }
      }
      walked += L;
    }
    if (curb.length < 2 || walked < 15) continue;
    const half = median(curb);
    const width = Math.min(Math.max(2 * half, r.width), Math.min(r.width * 2.4, 26));
    if (width > r.width + 0.8) {
      r.width = Math.round(width * 10) / 10;
      // More lanes for the extra width (lane markings and traffic follow it).
      r.lanes = Math.max(r.lanes, Math.min(8, Math.round(r.width / 3.4)));
    }
    if (front.length >= 2) {
      // Pavement up to the buildings (no dead strip of bare ground between pavement and facade).
      r.sidewalkWidth = Math.round(Math.min(5.5, Math.max(sidewalkWidth(r.width), median(front) - r.width / 2)) * 10) / 10;
    }
  }
}
