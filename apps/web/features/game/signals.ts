import { hash01, sampleAt, type GraphEdge, type Vec2, type World } from '@groundtruth/osm';

export type Light = 'green' | 'amber' | 'red';

/** One controlled approach into a junction (an incoming graph edge). */
export interface Approach {
  edgeId: number;
  /** 0 or 1: approaches on the same axis share a phase. */
  group: 0 | 1;
  /** Distance from the junction node back to the stop line, metres. */
  stopBack: number;
  /** Stop line centre (on the road centre line). */
  stop: Vec2;
  /** Travel direction at the stop line (unit). */
  dir: Vec2;
  width: number;
  oneway: boolean;
}

/** A road leaving the junction, as seen from the junction (for crosswalks). */
export interface Arm {
  points: Vec2[];
  width: number;
  length: number;
}

export interface Junction {
  node: number;
  p: Vec2;
  /** Half width of the widest road at the junction. */
  crossHalf: number;
  /** Seconds added to the clock so junctions don't all switch together. */
  offset: number;
  approaches: Approach[];
  arms: Arm[];
}

export interface Signals {
  junctions: Junction[];
  byEdge: Map<number, { junction: Junction; approach: Approach }>;
}

const GREEN = 12;
const AMBER = 3;
const ALL_RED = 1.5;
const HALF = GREEN + AMBER + ALL_RED;
export const CYCLE = HALF * 2;

/** State of a signal group at time `t` (seconds). */
export function lightAt(junction: Junction, group: 0 | 1, t: number): Light {
  const c = (((t + junction.offset) % CYCLE) + CYCLE) % CYCLE;
  const g = group === 0 ? c : (c - HALF + CYCLE) % CYCLE;
  if (g < GREEN) return 'green';
  if (g < GREEN + AMBER) return 'amber';
  return 'red';
}

let active: Signals | null = null;

export function setSignals(s: Signals | null) {
  active = s;
  if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
    (window as unknown as { __signals?: Signals | null }).__signals = s;
  }
}

/** Signal for a graph edge ending at a signalised junction, or undefined. */
export function edgeSignal(edgeId: number, t: number): { light: Light; stopBack: number } | undefined {
  const hit = active?.byEdge.get(edgeId);
  if (!hit) return undefined;
  return { light: lightAt(hit.junction, hit.approach.group, t), stopBack: hit.approach.stopBack };
}

/** Game clock for signals (seconds). */
export const signalClock = () => performance.now() / 1000;

const isMajor = (e: GraphEdge) => e.width >= 7.5 || e.speed >= 11;

/**
 * Signalise junctions where 3+ road arms meet and at least one is a bigger road.
 * Clusters (dual carriageways mapped as two junctions) keep only one set of lights.
 */
export function buildSignals(world: World): Signals {
  const g = world.graph;
  const incoming = new Map<number, GraphEdge[]>();
  for (const e of g.edges) {
    let list = incoming.get(e.to);
    if (!list) incoming.set(e.to, (list = []));
    list.push(e);
  }
  const junctions: Junction[] = [];
  const byEdge = new Map<number, { junction: Junction; approach: Approach }>();
  const x = world.extent;

  g.nodes.forEach((node, ni) => {
    if (node.p[0] < x.minX + 10 || node.p[0] > x.maxX - 10 || node.p[1] < x.minZ + 10 || node.p[1] > x.maxZ - 10) return;
    const outs = node.out.map((i) => g.edges[i]!);
    const ins = incoming.get(ni) ?? [];
    const neighbours = new Set<number>([...outs.map((e) => e.to), ...ins.map((e) => e.from)]);
    neighbours.delete(ni);
    if (neighbours.size < 3) return;
    const all = [...outs, ...ins];
    if (!all.some(isMajor)) return;
    if (junctions.some((j) => Math.hypot(j.p[0] - node.p[0], j.p[1] - node.p[1]) < 22)) return;

    const crossHalf = Math.max(...all.map((e) => e.width / 2));
    const junction: Junction = {
      node: ni,
      p: node.p,
      crossHalf,
      // Keyed by the stable node id so timings survive graph rebuilds while streaming.
      offset: hash01(Math.abs(node.id) % 2147483647, 41) * CYCLE,
      approaches: [],
      arms: [],
    };

    // Arms: one per neighbour, pointing away from the junction.
    const seenArm = new Set<number>();
    for (const e of outs) {
      if (seenArm.has(e.to)) continue;
      seenArm.add(e.to);
      junction.arms.push({ points: e.points, width: e.width, length: e.length });
    }
    for (const e of ins) {
      if (seenArm.has(e.from)) continue;
      seenArm.add(e.from);
      junction.arms.push({ points: e.points.slice().reverse(), width: e.width, length: e.length });
    }

    // Approaches: incoming edges, grouped by axis.
    let axis0: number | undefined;
    const stopBack = crossHalf + 4.2;
    for (const e of ins) {
      if (e.length < stopBack + 6) continue;
      const s = sampleAt(e.points, e.length - stopBack);
      const ang = Math.atan2(s.dir[1], s.dir[0]);
      const ax = ((ang % Math.PI) + Math.PI) % Math.PI;
      axis0 ??= ax;
      let d = Math.abs(ax - axis0);
      d = Math.min(d, Math.PI - d);
      const approach: Approach = {
        edgeId: e.id,
        group: d < Math.PI / 4 ? 0 : 1,
        stopBack,
        stop: s.p,
        dir: s.dir,
        width: e.width,
        oneway: e.reverse === undefined,
      };
      junction.approaches.push(approach);
    }
    if (junction.approaches.length < 2) return;
    junctions.push(junction);
    for (const a of junction.approaches) byEdge.set(a.edgeId, { junction, approach: a });
  });

  return { junctions, byEdge };
}
