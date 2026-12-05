import { area, BuildingIndex, centroid, closestOnSegment, COVERAGE_CELL, hash01, pointInRing, polylineLength, sampleAt, roadSidewalk, type Building, type Road, type Vec2, type World } from '@groundtruth/osm';
import type { Junction } from '../../signals';
import { signFace } from './sign-faces';

/** A placed prop: position on the ground and yaw (local +x faces `yaw`, see VehicleSpawn.heading). */
export interface Placement {
  p: Vec2;
  yaw: number;
}

export interface SignalHead extends Placement {
  junction: number;
  group: 0 | 1;
  /** Pole height to the bottom of the head. */
  height: number;
}

/** A real traffic sign (Mapillary): plate faces oncoming traffic. */
export interface SignPlacement extends Placement {
  /** Which drawn face (see sign-faces.ts). */
  face: string;
}

export interface PropLayout {
  lamps: Placement[];
  signals: SignalHead[];
  benches: Placement[];
  bins: Placement[];
  hydrants: Placement[];
  bollards: Placement[];
  shelters: Placement[];
  signs: SignPlacement[];
  /** Parked two-wheelers on the sidewalk (long side along local x). */
  bicycles: Placement[];
  scooters: Placement[];
  motorbikes: Placement[];
  planters: Placement[];
  /** Centrepieces of squares and parks. */
  statues: Placement[];
  fountains: Placement[];
  /** Crosswalk stripes and stop lines: flat quads as 4 corners each. */
  markings: [Vec2, Vec2, Vec2, Vec2][];
}

/** Spatial index of carriageways: is a point on a road (where props must not go)? */
class RoadIndex {
  private grid = new Map<string, Seg[]>();
  private cell = 30;

  constructor(roads: Road[]) {
    for (const r of roads) {
      if (r.kind === 'path' || r.kind === 'rail') continue;
      const hw = r.width / 2;
      for (let i = 1; i < r.points.length; i++) {
        const a = r.points[i - 1]!;
        const b = r.points[i]!;
        const x0 = Math.floor((Math.min(a[0], b[0]) - hw) / this.cell);
        const x1 = Math.floor((Math.max(a[0], b[0]) + hw) / this.cell);
        const z0 = Math.floor((Math.min(a[1], b[1]) - hw) / this.cell);
        const z1 = Math.floor((Math.max(a[1], b[1]) + hw) / this.cell);
        for (let x = x0; x <= x1; x++) {
          for (let z = z0; z <= z1; z++) {
            const k = `${x},${z}`;
            let list = this.grid.get(k);
            if (!list) this.grid.set(k, (list = []));
            list.push({ a, b, hw, sw: roadSidewalk(r), oneway: r.oneway });
          }
        }
      }
    }
  }

  /** True if `p` is within `margin` of any carriageway. */
  onRoad(p: Vec2, margin: number): boolean {
    const list = this.grid.get(`${Math.floor(p[0] / this.cell)},${Math.floor(p[1] / this.cell)}`);
    if (!list) return false;
    for (const s of list) {
      const h = closestOnSegment(p, s.a, s.b);
      if (h.d2 < (s.hw + margin) ** 2) return true;
    }
    return false;
  }

  /** Closest carriageway segment to `p` (within one grid cell, so ≤ 30 m), or undefined. */
  nearest(p: Vec2, maxDist: number): { seg: Seg; h: Vec2; d: number } | undefined {
    const cx = Math.floor(p[0] / this.cell);
    const cz = Math.floor(p[1] / this.cell);
    let best: { seg: Seg; h: Vec2; d: number } | undefined;
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let z = cz - 1; z <= cz + 1; z++) {
        for (const s of this.grid.get(`${x},${z}`) ?? []) {
          const c = closestOnSegment(p, s.a, s.b);
          // Distance from the kerb, so wide roads aren't penalised.
          const d = Math.max(0, Math.sqrt(c.d2) - s.hw);
          if (d <= maxDist && (!best || d < best.d)) best = { seg: s, h: c.p, d };
        }
      }
    }
    return best;
  }
}

interface Seg {
  a: Vec2;
  b: Vec2;
  hw: number;
  /** Sidewalk width. */
  sw: number;
  oneway: boolean;
}

/** Points in a hash grid, for "is anything within r of p?" checks. */
class PointGrid {
  private cells = new Map<string, Vec2[]>();
  constructor(private readonly cell: number) {}

  add(p: Vec2) {
    const k = `${Math.floor(p[0] / this.cell)},${Math.floor(p[1] / this.cell)}`;
    let l = this.cells.get(k);
    if (!l) this.cells.set(k, (l = []));
    l.push(p);
  }

  /** Any point within `r` of `p` (a circle if `round`, else the square |dx|, |dz| < r). */
  anyWithin(p: Vec2, r: number, round: boolean): boolean {
    const x0 = Math.floor((p[0] - r) / this.cell);
    const x1 = Math.floor((p[0] + r) / this.cell);
    const z0 = Math.floor((p[1] - r) / this.cell);
    const z1 = Math.floor((p[1] + r) / this.cell);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        for (const q of this.cells.get(`${x},${z}`) ?? []) {
          const dx = Math.abs(q[0] - p[0]);
          const dz = Math.abs(q[1] - p[1]);
          if (dx < r && dz < r && (!round || dx * dx + dz * dz < r * r)) return true;
        }
      }
    }
    return false;
  }
}

/** Unit right-of-travel normal for direction d: (-dz, dx). */
const right = (d: Vec2): Vec2 => [-d[1], d[0]];
const yawOf = (v: Vec2) => Math.atan2(-v[1], v[0]);

/**
 * What the layout reads from the world: plain data only, small enough to post to the worker (see
 * tile-worker.ts) without copying whole buildings (tags, colours, roof data...).
 */
export interface LayoutInput {
  buildings: Pick<Building, 'outer' | 'holes' | 'minHeight'>[];
  roads: Road[];
  areas: World['areas'];
  trees: World['trees'];
  extent: World['extent'];
  place: Pick<World['place'], 'drivingSide' | 'countryCode'>;
  /** Junction points (graph nodes with 3+ roads). */
  junctionPts: Vec2[];
  street?: World['street'];
  streetCoverage?: World['streetCoverage'];
  /** Bike racks and rental docks (OSM bicycle_parking / bicycle_rental points). */
  bikeDocks?: { p: Vec2; rental: boolean }[];
}

export function layoutInput(world: World): LayoutInput {
  return {
    buildings: world.buildings.map((b) => ({ outer: b.outer, holes: b.holes, minHeight: b.minHeight })),
    roads: world.roads,
    areas: world.areas,
    trees: world.trees,
    extent: world.extent,
    place: { drivingSide: world.place.drivingSide, countryCode: world.place.countryCode },
    junctionPts: world.graph.nodes.filter((n) => n.out.length >= 3).map((n) => n.p),
    street: world.street,
    streetCoverage: world.streetCoverage,
    bikeDocks: (world.features ?? [])
      .filter((f) => f.cls === 'bicycle_parking' || f.cls === 'bicycle_rental')
      .map((f) => ({ p: f.p, rental: f.cls === 'bicycle_rental' })),
  };
}

export function layoutProps(world: LayoutInput, signals: { junctions: Junction[] }): PropLayout {
  const out: PropLayout = {
    lamps: [],
    signals: [],
    benches: [],
    bins: [],
    hydrants: [],
    bollards: [],
    shelters: [],
    signs: [],
    bicycles: [],
    scooters: [],
    motorbikes: [],
    planters: [],
    statues: [],
    fountains: [],
    markings: [],
  };
  const buildings = new BuildingIndex(world.buildings as Building[]);
  const roadIndex = new RoadIndex(world.roads);
  const ext = world.extent;
  const side = world.place.drivingSide === 'left' ? -1 : 1;
  const junctionPts = world.junctionPts;
  // Grid lookups: with thousands of props and junctions, scanning every one per check was quadratic.
  const junctionGrid = new PointGrid(20);
  for (const j of junctionPts) junctionGrid.add(j);
  const nearJunction = (p: Vec2, r: number) => junctionGrid.anyWithin(p, r, true);
  const taken = new PointGrid(6);
  const free = (p: Vec2, clearance: number) => {
    if (p[0] < ext.minX + 5 || p[0] > ext.maxX - 5 || p[1] < ext.minZ + 5 || p[1] > ext.maxZ - 5) return false;
    if (buildings.contains(p)) return false;
    if (roadIndex.onRoad(p, 0.25)) return false;
    if (taken.anyWithin(p, clearance, false)) return false;
    return true;
  };
  const take = (p: Vec2) => taken.add(p);
  // Litter bins: real streets have one every block or so, not every few metres.
  const binGrid = new PointGrid(20);
  const binOk = (p: Vec2, spacing: number) => !binGrid.anyWithin(p, spacing, true);
  const addBin = (p: Vec2, yaw: number) => {
    out.bins.push({ p, yaw });
    binGrid.add(p);
    take(p);
  };

  /* ---- Signals, crosswalks, stop lines ---- */
  const crossings: Vec2[] = [];
  // A crossing must not land inside another junction or on top of another crossing
  // (close junctions, dual carriageways, roundabouts).
  const crossingClear = (p: Vec2, own: number) =>
    !signals.junctions.some((o, oi) => oi !== own && Math.hypot(o.p[0] - p[0], o.p[1] - p[1]) < o.crossHalf + 4) &&
    !crossings.some((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) < 8);
  for (const [ji, j] of signals.junctions.entries()) {
    for (const a of j.approaches) {
      const n = right(a.dir);
      // Pole at the kerb on the driving side, just before the stop line, head facing oncoming cars.
      const off = (a.width / 2 + 0.7) * (a.oneway ? 1 : side);
      const pole: Vec2 = [a.stop[0] + n[0] * off - a.dir[0] * 0.5, a.stop[1] + n[1] * off - a.dir[1] * 0.5];
      if (!buildings.contains(pole)) {
        out.signals.push({ p: pole, yaw: yawOf([-a.dir[0], -a.dir[1]]), junction: ji, group: a.group, height: 3.1 });
        take(pole);
      }
      // Stop line across the incoming half (whole road if one-way).
      const l0 = a.oneway ? -a.width / 2 + 0.3 : 0.15 * side;
      const l1 = a.oneway ? a.width / 2 - 0.3 : (a.width / 2 - 0.3) * side;
      out.markings.push(quad(a.stop, a.dir, n, -0.2, 0.2, Math.min(l0, l1), Math.max(l0, l1)));
    }
    for (const arm of j.arms) {
      const d = j.crossHalf + 2.2;
      if (arm.length < d + 4 || arm.width < 5) continue;
      const s = sampleAt(arm.points, d);
      const n = right(s.dir);
      if (!crossingClear(s.p, ji)) continue;
      crossings.push(s.p);
      // Zebra: 0.5 m bars every metre across the road, 3 m long.
      for (let x = -arm.width / 2 + 0.6; x <= arm.width / 2 - 0.5; x += 1) {
        out.markings.push(quad(s.p, s.dir, n, -1.5, 1.5, x, x + 0.5));
      }
      // Bollards on both kerbs at the crossing.
      for (const sd of [-1, 1]) {
        for (const k of [-1.2, 1.2]) {
          const b: Vec2 = [s.p[0] + n[0] * sd * (arm.width / 2 + 0.45) + s.dir[0] * k, s.p[1] + n[1] * sd * (arm.width / 2 + 0.45) + s.dir[1] * k];
          if (free(b, 0.6)) {
            out.bollards.push({ p: b, yaw: 0 });
            take(b);
          }
        }
      }
    }
  }

  /* ---- Real street furniture and signs (Mapillary detections), snapped to the nearest kerb ---- */
  for (const f of world.street ?? []) {
    const near = roadIndex.nearest(f.p, f.kind === 'bench' ? 14 : 10);
    if (!near) continue;
    const { seg, h } = near;
    const len = Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]) || 1;
    const dir: Vec2 = [(seg.b[0] - seg.a[0]) / len, (seg.b[1] - seg.a[1]) / len];
    const n = right(dir);
    // Which side of the road it stands on (+1 = right of the segment direction).
    const sd = (f.p[0] - h[0]) * n[0] + (f.p[1] - h[1]) * n[1] >= 0 ? 1 : -1;
    const kerb = (off: number): Vec2 => [h[0] + n[0] * sd * (seg.hw + off), h[1] + n[1] * sd * (seg.hw + off)];
    const towardRoad = yawOf([-n[0] * sd, -n[1] * sd]);
    switch (f.kind) {
      case 'lamp': {
        const p = kerb(0.55);
        // Detections of one lamp from several photos land a few metres apart: keep one per 12 m.
        if (nearJunction(p, 5) || !free(p, 12)) break;
        out.lamps.push({ p, yaw: towardRoad });
        take(p);
        break;
      }
      case 'hydrant': {
        const p = kerb(0.45);
        if (!free(p, 1.5)) break;
        out.hydrants.push({ p, yaw: yawOf(dir) });
        take(p);
        break;
      }
      case 'bin': {
        // Detections of one bin from several photos land a few metres apart: keep one per 15 m.
        const p = kerb(0.8);
        if (!free(p, 1.5) || !binOk(p, 15)) break;
        addBin(p, yawOf(dir));
        break;
      }
      case 'bench': {
        const p = kerb(Math.max(0.8, seg.sw - 0.45));
        if (!free(p, 2.5)) break;
        out.benches.push({ p, yaw: towardRoad });
        take(p);
        break;
      }
      case 'sign': {
        const face = signFace(f.value, world.place.countryCode);
        if (!face) break;
        const p = kerb(0.35);
        if (!free(p, 1.2)) break;
        // Traffic it is for: drives with the sign on its own driving side (one-ways: along the road).
        const forward = seg.oneway || sd === side;
        const faceDir: Vec2 = forward ? [-dir[0], -dir[1]] : dir;
        out.signs.push({ p, yaw: yawOf(faceDir), face });
        take(p);
        break;
      }
    }
  }
  // Where the street was photographed, lamps come only from the photos (no made-up ones in between).
  const covered = new Set((world.streetCoverage ?? []).map((c) => `${Math.floor(c[0] / COVERAGE_CELL)},${Math.floor(c[1] / COVERAGE_CELL)}`));
  const isCovered = (p: Vec2) => {
    const cx = Math.floor(p[0] / COVERAGE_CELL);
    const cz = Math.floor(p[1] / COVERAGE_CELL);
    for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) if (covered.has(`${x},${z}`)) return true;
    return false;
  };

  /* ---- Along sidewalks ---- */
  for (const r of world.roads) {
    if (!r.sidewalk || r.bridge) continue;
    const len = polylineLength(r.points);
    if (len < 15) continue;
    const hw = r.width / 2;
    const sw = roadSidewalk(r);
    const major = r.kind === 'primary' || r.kind === 'secondary' || r.kind === 'trunk';
    const seed = Math.abs(r.id) % 100000;

    const at = (along: number, sd: number, off: number) => {
      const s = sampleAt(r.points, along);
      const n = right(s.dir);
      return { p: [s.p[0] + n[0] * sd * off, s.p[1] + n[1] * sd * off] as Vec2, dir: s.dir, n, sd };
    };

    // Lamps: every ~26-32 m, alternating sides, at the kerb so the arm reaches over the road.
    let k = 0;
    for (let d = 10 + hash01(seed, 1) * 10; d < len - 6; d += 26 + hash01(seed + k, 2) * 6, k++) {
      const sd = k % 2 === 0 ? 1 : -1;
      const c = at(d, sd, hw + 0.55);
      if (nearJunction(c.p, 9) || isCovered(c.p) || !free(c.p, 6)) continue;
      // Arm points back over the road.
      out.lamps.push({ p: c.p, yaw: yawOf([-c.n[0] * sd, -c.n[1] * sd]) });
      take(c.p);
    }

    // Hydrants, bins, benches at hashed spots.
    for (let d = 8, i = 0; d < len - 8; d += 9, i++) {
      const h = hash01(seed * 31 + i, 5);
      const sd = hash01(seed * 31 + i, 6) < 0.5 ? 1 : -1;
      if (h < 0.07) {
        const c = at(d, sd, hw + 0.45);
        if (!nearJunction(c.p, 6) && free(c.p, 2)) {
          out.hydrants.push({ p: c.p, yaw: yawOf(c.dir) });
          take(c.p);
        }
      } else if (h < 0.11) {
        // Set back from the kerb edge so it reads as on the pavement, not the road.
        const c = at(d, sd, hw + Math.min(0.8, sw * 0.45));
        if (!nearJunction(c.p, 6) && free(c.p, 2) && binOk(c.p, 45)) addBin(c.p, yawOf(c.dir));
      } else if (h < 0.16) {
        // (Nothing here: was more bins.)
      } else if (h < 0.22) {
        // Benches back onto the building side, facing the road.
        const c = at(d, sd, hw + Math.max(0.8, sw - 0.45));
        if (!nearJunction(c.p, 8) && free(c.p, 3) && !buildings.contains([c.p[0] + c.n[0] * sd * 0.8, c.p[1] + c.n[1] * sd * 0.8])) {
          out.benches.push({ p: c.p, yaw: yawOf([-c.n[0] * sd, -c.n[1] * sd]) });
          take(c.p);
        }
      } else if (h < 0.245) {
        // One or two bicycles at the kerb, front wheels toward the road (as at a rack).
        const n = 1 + Math.floor(hash01(seed * 31 + i, 7) * 2);
        for (let b = 0; b < n; b++) {
          const c = at(d + b * 0.75, sd, hw + Math.min(1.05, sw - 0.5));
          if (nearJunction(c.p, 8) || !free(c.p, 0.6)) break;
          out.bicycles.push({ p: c.p, yaw: yawOf([-c.n[0] * sd, -c.n[1] * sd]) + (hash01(seed + i * 7 + b, 8) - 0.5) * 0.15 });
          take(c.p);
        }
      } else if (h < 0.33) {
        // A scooter or motorbike parked along the kerb, slightly angled.
        const c = at(d, sd, hw + Math.min(0.8, sw - 0.6));
        if (!nearJunction(c.p, 8) && free(c.p, 2)) {
          const back = hash01(seed * 31 + i, 9) < 0.5;
          const yaw = yawOf(back ? [-c.dir[0], -c.dir[1]] : c.dir) + 0.35 * sd * (back ? -1 : 1);
          (hash01(seed * 31 + i, 10) < 0.6 ? out.scooters : out.motorbikes).push({ p: c.p, yaw });
          take(c.p);
        }
      } else if (h < 0.36 && sw >= 1.7) {
        // Flower urns on wide sidewalks (roads ~10 m+), against the building side.
        const c = at(d, sd, hw + sw - 0.6);
        if (!nearJunction(c.p, 8) && free(c.p, 2)) {
          out.planters.push({ p: c.p, yaw: yawOf(c.dir) });
          take(c.p);
        }
      }
    }

    // Bus shelters on bigger roads, roughly every 250 m.
    if (major) {
      for (let d = 40 + hash01(seed, 9) * 120; d < len - 20; d += 220 + hash01(seed, 10) * 80) {
        const sd = side;
        const c = at(d, sd, hw + Math.max(1.3, sw - 0.9));
        if (nearJunction(c.p, 15) || !free(c.p, 5)) continue;
        // Shelter needs room behind it.
        if (buildings.contains([c.p[0] + c.n[0] * sd * 1, c.p[1] + c.n[1] * sd * 1])) continue;
        out.shelters.push({ p: c.p, yaw: yawOf([-c.n[0] * sd, -c.n[1] * sd]) });
        take(c.p);
      }
    }
  }

  /* ---- Squares and parks: a fountain in the middle of some (no made-up statues) ---- */
  const trees = new PointGrid(10);
  for (const t of world.trees) trees.add(t);
  const monuments = new PointGrid(60);
  for (const a of world.areas) {
    if (a.kind !== 'plaza' && a.kind !== 'park') continue;
    const size = area(a.outer);
    // Fountains (about 5 m across) need a big enough open space.
    if (size <= 1500 || hash01(a.id, 11) >= 0.55) continue;
    const c = centroid(a.outer);
    if (!pointInRing(c, a.outer) || a.holes.some((h) => pointInRing(c, h))) continue;
    const r = 3.3;
    // Ring of points around it: all inside the area, off roads and out of buildings.
    const ring = Array.from({ length: 8 }, (_, k): Vec2 => [c[0] + Math.cos((k * Math.PI) / 4) * r, c[1] + Math.sin((k * Math.PI) / 4) * r]);
    if (!free(c, r + 1) || trees.anyWithin(c, r + 1.5, true) || monuments.anyWithin(c, 150, true)) continue;
    if (ring.some((p) => !pointInRing(p, a.outer) || buildings.contains(p) || roadIndex.onRoad(p, 0.5))) continue;
    out.fountains.push({ p: c, yaw: hash01(a.id, 12) * Math.PI * 2 });
    take(c);
    monuments.add(c);
  }

  // Bike racks and rental docks: a few bicycles side by side (rentals in the dock's blue).
  for (const dock of world.bikeDocks ?? []) {
    const seed = hash01(Math.round(dock.p[0] * 11 + dock.p[1] * 7), 3);
    const n = dock.rental ? 3 : 1 + Math.floor(seed * 2);
    const yaw = seed * Math.PI * 2;
    // Side by side, perpendicular to the bikes' direction.
    const px = -Math.sin(yaw);
    const pz = -Math.cos(yaw);
    for (let i = 0; i < n; i++) {
      const o = (i - (n - 1) / 2) * 0.75;
      const p: Vec2 = [dock.p[0] + px * o, dock.p[1] + pz * o];
      if (!free(p, 0.6)) continue;
      out.bicycles.push({ p, yaw });
      take(p);
    }
  }

  return out;
}

/** Quad corners from a centre, along-dir span [a0,a1] and across span [l0,l1]. */
function quad(c: Vec2, dir: Vec2, n: Vec2, a0: number, a1: number, l0: number, l1: number): [Vec2, Vec2, Vec2, Vec2] {
  const pt = (a: number, l: number): Vec2 => [c[0] + dir[0] * a + n[0] * l, c[1] + dir[1] * a + n[1] * l];
  return [pt(a0, l0), pt(a1, l0), pt(a1, l1), pt(a0, l1)];
}
