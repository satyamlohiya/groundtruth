import {
  BuildingIndex,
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
import type { VehicleSpawn } from './store';

const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]!;

interface Spot {
  car: Omit<VehicleSpawn, 'id'>;
  /** A clear spot on the kerb side next to the car. */
  kerb: Vec2;
}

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
        return { car: { p, heading, color: pick(CAR_COLORS), model: pick(CAR_MODELS) }, kerb };
      }
    }
  }
  return undefined;
}

/** Where the player starts (next to a car, near the centre) and the other parked cars. */
export function setupWorld(
  world: World,
  landmarks: HideZone[] = [],
): { player: Vec2; facing: number; vehicles: Omit<VehicleSpawn, 'id'>[]; heliPad: Vec2 | null } {
  const side = world.place.drivingSide === 'left' ? -1 : 1;
  const index = new BuildingIndex(world.buildings);
  const edges = mainNetwork(world.graph).filter((e) => e.length > 20);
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
  const beside = carSpotNear(player, index, avoid);
  if (beside) vehicles.push({ ...beside, color: '#c0392b', model: 'sport' });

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
      vehicles.push(spot.car);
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
    (r) => r.drivable && r.points.some((q) => Math.hypot(q[0] - player[0], q[1] - player[1]) < 250),
  );
  const onRoad = (q: Vec2) =>
    roads.some((r) =>
      r.points.some(
        (a, i) => i > 0 && closestOnSegment(q, r.points[i - 1]!, a).d2 < (r.width / 2 + 8) ** 2,
      ),
    );
  // The pad is 16 m across: keep its edge, not just its centre, off the landmark.
  const padClear = landmarks.map((z) => ({ ...z, r: z.r + 12 }));
  const heliPad = heliPadNear(
    player,
    index,
    (q) => avoid(q) || onRoad(q) || inZone(q, padClear),
    vehicles,
  );
  return { player, facing, vehicles, heliPad };
}

/**
 * An open spot 12–150 m from the player for the helicopter: a 16 m clear square (rotor 11 m wide)
 * away from water, roads and parked cars, nearest first.
 */
function heliPadNear(
  p: Vec2,
  index: BuildingIndex,
  blocked: (q: Vec2) => boolean,
  cars: { p: Vec2 }[],
): Vec2 | null {
  for (let r = 12; r <= 150; r += 4) {
    const steps = Math.max(16, Math.round(r / 3));
    for (let k = 0; k < steps; k++) {
      const a = (k / steps) * Math.PI * 2;
      const q: Vec2 = [p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r];
      if (index.boxBlocked(q, 0, 8, 8, 0) || blocked(q)) continue;
      if (cars.some((c) => Math.hypot(c.p[0] - q[0], c.p[1] - q[1]) < 10)) continue;
      return q;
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

/** Somewhere 3–15 m from the player where a car fits, facing any open direction. */
function carSpotNear(
  p: Vec2,
  index: BuildingIndex,
  avoid: (q: Vec2) => boolean,
): { p: Vec2; heading: number } | undefined {
  for (let r = 3.5; r <= 15; r += 1.5) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const q: Vec2 = [p[0] + Math.cos(a) * r, p[1] + Math.sin(a) * r];
      for (const heading of [a + Math.PI / 2, a]) {
        if (!index.boxBlocked(q, heading, CAR.halfLength, CAR.halfWidth, 0.6) && !avoid(q))
          return { p: q, heading };
      }
    }
  }
  return undefined;
}
