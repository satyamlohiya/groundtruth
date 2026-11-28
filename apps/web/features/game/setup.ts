import {
  area,
  BuildingIndex,
  centroid,
  closestOnSegment,
  mainNetwork,
  pointInRing,
  sampleAt,
  type GraphEdge,
  type Vec2,
  type World,
} from '@groundtruth/osm';
import { CAR, CAR_COLORS, CAR_MODELS } from './entities/models';
import { inZone, type HideZone } from './scene/landmarks';
import type { BikeSpawn, VehicleSpawn } from './store';

const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]!;

interface Spot {
  car: Omit<VehicleSpawn, 'id'>;
  /** A clear spot on the kerb side next to the car. */
  kerb: Vec2;
}

/** Cars you can take at the start: no vans or pickups (they still drive around in traffic). */
const START_MODELS = CAR_MODELS.filter((m) => m !== 'van');

/**
 * A parked car at `along` on an edge, pulled in to the kerb on the driving side. Tries tighter
 * offsets when buildings crowd the street (map widths are estimates). Undefined if nothing fits.
 */
function parkingSpot(
  e: GraphEdge,
  along: number,
  side: number,
  index: BuildingIndex,
): Spot | undefined {
  const s = sampleAt(e.points, Math.min(Math.max(along, 8), e.length - 8));
  const heading = Math.atan2(-s.dir[1], s.dir[0]);
  const at = (off: number): Vec2 => [
    s.p[0] - s.dir[1] * off * side,
    s.p[1] + s.dir[0] * off * side,
  ];
  for (const off of [e.width / 2 - 1.15, e.width / 2 - 1.6, Math.max(0, e.width / 4), 0]) {
    const p = at(off);
    if (index.boxBlocked(p, heading, CAR.halfLength, CAR.halfWidth)) continue;
    // The player stands between the car and the kerb, or on the road side if that's blocked.
    for (const k of [off + 2.4, off - 2.4]) {
      const kerb = at(k);
      if (!index.boxBlocked(kerb, heading, 0.5, 0.5, 0.3)) {
        return { car: { p, heading, color: pick(CAR_COLORS), model: pick(START_MODELS) }, kerb };
      }
    }
  }
  return undefined;
}

/** Where the player starts (next to a car, near the centre) and the other parked cars. */
export function setupWorld(
  world: World,
  landmarks: HideZone[] = [],
): {
  player: Vec2;
  facing: number;
  vehicles: Omit<VehicleSpawn, 'id'>[];
  heliPad: Vec2 | null;
  bike: Omit<BikeSpawn, 'id'> | undefined;
} {
  const side = world.place.drivingSide === 'left' ? -1 : 1;
  const index = new BuildingIndex(world.buildings);
  // Not on a flyover (you start at street level).
  const edges = mainNetwork(world.graph).filter((e) => e.length > 20 && !e.elev);
  const byDistance = edges
    .map((e) => ({ e, d: Math.min(...e.points.map((p) => Math.hypot(p[0], p[1]))) }))
    .sort((a, b) => a.d - b.d);

  // The player starts at the chosen place itself: on the spot, or just outside if it's inside a
  // building (searching for a landmark puts the point in the middle of it), facing it.
  const water = world.areas.filter((x) => x.kind === 'water');
  // Landmark models stand where their zone is (a few metres of margin): nothing spawns inside.
  const grown = landmarks.map((z) => ({ ...z, r: z.r + 4 }));
  const avoid = (q: Vec2) =>
    water.some((w) => pointInRing(q, w.outer) && !w.holes.some((h) => pointInRing(q, h))) ||
    inZone(q, grown);
  const ok = (q: Vec2, r = 1) => !index.boxBlocked(q, 0, r, r, 0) && !avoid(q);
  let player = clearSpotNear([0, 0], ok);
  const out = Math.hypot(player[0], player[1]);
  if (out > 1) {
    // Pushed out of a building: step back further (dry, open ground) so the landmark is in view,
    // not a wall. Prefer the direction we came out in, then try others around it.
    const base = Math.atan2(player[1], player[0]);
    search: for (const extra of [60, 45, 30, 15]) {
      for (const turn of [0, 0.4, -0.4, 0.8, -0.8, 1.3, -1.3, 1.9, -1.9, Math.PI]) {
        const a = base + turn;
        const q: Vec2 = [Math.cos(a) * (out + extra), Math.sin(a) * (out + extra)];
        if (ok(q, 1.5)) {
          player = q;
          break search;
        }
      }
    }
  }
  const facing = Math.hypot(player[0], player[1]) > 1 ? Math.atan2(player[1], -player[0]) : 0;

  // A car right beside the player, wherever that is (plazas and parks included)...
  const vehicles: Omit<VehicleSpawn, 'id'>[] = [];
  const beside = carSpotNear(player, index, avoid, world.trees);
  // A red sports coupe (never a pickup / van) waiting beside you.
  if (beside) vehicles.push({ ...beside, color: '#c0392b', model: 'sport', file: 'sport-libeccio-91' });

  // ...and more parked along the roads around.
  const nearest = byDistance.slice(0, 60);
  for (const { e } of nearest) {
    const spot = parkingSpot(e, e.length / 2, side, index);
    // Not on top of the car beside the player.
    if (
      spot &&
      !inZone(spot.car.p, grown) &&
      !vehicles.some((v) => Math.hypot(v.p[0] - spot.car.p[0], v.p[1] - spot.car.p[1]) < 7)
    ) {
      // No room right beside you: this nearest one is the red coupe instead.
      vehicles.push(beside ? spot.car : { ...spot.car, color: '#c0392b', model: 'sport', file: 'sport-libeccio-91' });
      break;
    }
  }
  const candidates = edges.filter((e) => e.length > 25 && e.width >= 5);
  for (let i = 0; i < 80 && vehicles.length < 14 && candidates.length; i++) {
    const e = pick(candidates);
    const spot = parkingSpot(e, Math.random() * e.length, side, index);
    if (!spot || inZone(spot.car.p, grown)) continue;
    const p = spot.car.p;
    if (Math.hypot(p[0], p[1]) > world.radius) continue;
    if (vehicles.some((v) => Math.hypot(v.p[0] - p[0], v.p[1] - p[1]) < 30)) continue;
    vehicles.push(spot.car);
  }
  // Off any drivable road (traffic would drive into it).
  const roads = world.roads.filter(
    (r) => r.drivable && r.points.some((q) => Math.hypot(q[0] - player[0], q[1] - player[1]) < 1000),
  );
  const onRoad = (q: Vec2) =>
    roads.some((r) =>
      r.points.some(
        (a, i) => i > 0 && closestOnSegment(q, r.points[i - 1]!, a).d2 < (r.width / 2 + 8) ** 2,
      ),
    );
  // The pad is 16 m across: keep its edge, not just its centre, off the landmark.
  const padClear = landmarks.map((z) => ({ ...z, r: z.r + 12 }));
  const heliPad = heliPadFor(
    world,
    player,
    index,
    (q) => avoid(q) || onRoad(q) || inZone(q, padClear),
    vehicles,
  );
  // A motorbike parked a few metres away too (not on top of the car).
  const bikeAt = carSpotNear(player, index, (q) => avoid(q) || vehicles.some((v) => Math.hypot(v.p[0] - q[0], v.p[1] - q[1]) < 4), world.trees);
  const bike = bikeAt ? { p: bikeAt.p, heading: bikeAt.heading, model: 'motorbike' as const } : undefined;
  return { player, facing, vehicles, heliPad, bike };
}

/**
 * Where the helicopter waits: a real helipad / heliport from the map (nearest one at ground level),
 * otherwise a clear spot in a big open square, park or car park 250–900 m away (off its centre,
 * where fountains and statues stand), never next to the player. Null if there's nowhere with a 16 m clear square (rotor 11 m wide).
 */
function heliPadFor(
  world: World,
  p: Vec2,
  index: BuildingIndex,
  blocked: (q: Vec2) => boolean,
  cars: { p: Vec2 }[],
): Vec2 | null {
  const dist = (q: Vec2) => Math.hypot(q[0] - p[0], q[1] - p[1]);
  const carClear = (q: Vec2) => !cars.some((c) => Math.hypot(c.p[0] - q[0], c.p[1] - q[1]) < 10);
  // Real ones first. Rooftop pads (inside a building footprint) are skipped: we land on the ground.
  const real = (world.helipads ?? [])
    .filter((q) => dist(q) < world.radius * 1.5 && !index.contains(q))
    .sort((a, b) => dist(a) - dist(b));
  for (const q of real) {
    // Nudge to the nearest clear spot within a few metres (map points are approximate).
    for (let r = 0; r <= 12; r += 3) {
      for (let k = 0; k < (r === 0 ? 1 : 8); k++) {
        const a = (k / 8) * Math.PI * 2;
        const c: Vec2 = [q[0] + Math.cos(a) * r, q[1] + Math.sin(a) * r];
        if (!index.boxBlocked(c, 0, 7, 7, 0) && carClear(c)) return c;
      }
    }
  }
  // Otherwise an open space some way off: biggest first.
  const open = world.areas
    .filter((a) => a.kind === 'plaza' || a.kind === 'park' || a.kind === 'parking' || a.kind === 'pitch' || a.kind === 'grass')
    .map((a) => ({ a, size: area(a.outer), c: centroid(a.outer) }))
    .filter(({ a, size, c }) => size > 900 && dist(c) > 250 && dist(c) < 900 && pointInRing(c, a.outer))
    .sort((x, y) => y.size - x.size);
  // Monuments / statues from the map, and the centres of squares and parks (where the game puts a
  // fountain or statue): keep the pad well away from all of them.
  const monuments: Vec2[] = [
    ...(world.features ?? []).filter((f) => f.cls === 'monument' || f.cls === 'artwork').map((f) => f.p),
    ...open.map((o) => o.c),
  ];
  for (const { a, c } of open) {
    const inside = (q: Vec2) => pointInRing(q, a.outer) && !a.holes.some((h) => pointInRing(q, h));
    for (const r of [16, 20, 24, 30, 36]) {
      for (let k = 0; k < 12; k++) {
        const t = (k / 12) * Math.PI * 2;
        const q: Vec2 = [c[0] + Math.cos(t) * r, c[1] + Math.sin(t) * r];
        const corners: Vec2[] = [
          [q[0] - 8, q[1] - 8],
          [q[0] + 8, q[1] - 8],
          [q[0] + 8, q[1] + 8],
          [q[0] - 8, q[1] + 8],
        ];
        if (!corners.every(inside)) continue;
        if (index.boxBlocked(q, 0, 8, 8, 0) || blocked(q) || !carClear(q)) continue;
        if (monuments.some((m) => Math.hypot(m[0] - q[0], m[1] - q[1]) < 14)) continue;
        if (world.trees.some((t) => Math.abs(t[0] - q[0]) < 9 && Math.abs(t[1] - q[1]) < 9)) continue;
        return q;
      }
    }
  }
  return null;
}

/** The nearest point to `p` that passes `ok` (not in a building or water), by spiral search. */
function clearSpotNear(p: Vec2, ok: (q: Vec2) => boolean): Vec2 {
  if (ok(p)) return p;
  for (let r = 3; r <= 400; r += 3) {
    const steps = Math.max(12, Math.round(r / 2));
    for (let k = 0; k < steps; k++) {
      const a = (k / steps) * Math.PI * 2;
      const q: Vec2 = [p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r];
      if (ok(q)) return q;
    }
  }
  return p;
}

/**
 * Somewhere 3–15 m from the player where a car fits, facing open ground: the heading with the
 * longest clear run ahead (no building, tree, water or landmark), so W always drives off instead of
 * pushing the nose into a wall. Nearest spot with 20 m clear wins; otherwise the best run found.
 */
function carSpotNear(
  p: Vec2,
  index: BuildingIndex,
  avoid: (q: Vec2) => boolean,
  trees: Vec2[],
): { p: Vec2; heading: number } | undefined {
  const nearTrees = trees.filter((t) => Math.hypot(t[0] - p[0], t[1] - p[1]) < 60);
  const treeHit = (q: Vec2, r: number) => nearTrees.some((t) => Math.hypot(t[0] - q[0], t[1] - q[1]) < r);
  const fits = (q: Vec2, heading: number) =>
    !index.boxBlocked(q, heading, CAR.halfLength, CAR.halfWidth, 0.6) && !avoid(q) && !treeHit(q, CAR.halfLength + 0.6);
  /** Metres of open ground in front of a car at q facing `heading` (up to 24). */
  const run = (q: Vec2, heading: number) => {
    const fx = Math.cos(heading);
    const fz = -Math.sin(heading);
    for (let d = 1; d <= 24; d += 1) {
      const c: Vec2 = [q[0] + fx * (CAR.halfLength + d), q[1] + fz * (CAR.halfLength + d)];
      if (index.boxBlocked(c, heading, 0.6, CAR.halfWidth, 0.4) || avoid(c) || treeHit(c, CAR.halfWidth + 0.5)) return d - 1;
    }
    return 24;
  };
  let best: { p: Vec2; heading: number; run: number } | undefined;
  for (let r = 3.5; r <= 15; r += 1.5) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const q: Vec2 = [p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r];
      for (const heading of [a + Math.PI / 2, a - Math.PI / 2, a, a + Math.PI]) {
        if (!fits(q, heading)) continue;
        const ahead = run(q, heading);
        if (ahead >= 20) return { p: q, heading };
        if (!best || ahead > best.run) best = { p: q, heading, run: ahead };
      }
    }
  }
  return best && { p: best.p, heading: best.heading };
}
