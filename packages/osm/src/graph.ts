import { closestOnSegment } from './geom.ts';
import type { GraphEdge, RoadGraph, Vec2 } from './types.ts';

export interface EdgeHit {
  edge: GraphEdge;
  /** Distance along the edge to the closest point. */
  along: number;
  p: Vec2;
  dist: number;
}

/** Closest edge to a point (linear scan; graphs here are a few thousand edges). */
export function nearestEdge(graph: RoadGraph, p: Vec2, filter?: (e: GraphEdge) => boolean): EdgeHit | undefined {
  let best: EdgeHit | undefined;
  for (const edge of graph.edges) {
    if (filter && !filter(edge)) continue;
    let along = 0;
    for (let i = 1; i < edge.points.length; i++) {
      const a = edge.points[i - 1]!;
      const b = edge.points[i]!;
      const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const hit = closestOnSegment(p, a, b);
      const dist = Math.sqrt(hit.d2);
      if (!best || dist < best.dist) best = { edge, along: along + hit.t * seg, p: hit.p, dist };
      along += seg;
    }
  }
  return best;
}

/**
 * Choose the edge to take after `edge`: anything leaving its end node except a U-turn,
 * preferring straighter continuations. Falls back to the U-turn at dead ends.
 */
export function nextEdge(graph: RoadGraph, edge: GraphEdge, rand: () => number = Math.random): GraphEdge | undefined {
  const node = graph.nodes[edge.to];
  if (!node) return undefined;
  const options = node.out.map((i) => graph.edges[i]!).filter((e) => e.id !== edge.reverse);
  if (options.length === 0) return edge.reverse !== undefined ? graph.edges[edge.reverse] : undefined;
  const inDir = endDir(edge);
  const weights = options.map((e) => {
    const out = startDir(e);
    const dot = inDir[0] * out[0] + inDir[1] * out[1];
    return 0.4 + Math.max(0, dot) * 1.6 + e.lanes * 0.3;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rand() * total;
  for (const [i, w] of weights.entries()) {
    r -= w;
    if (r <= 0) return options[i];
  }
  return options[options.length - 1];
}

function endDir(e: GraphEdge): Vec2 {
  const a = e.points[e.points.length - 2]!;
  const b = e.points[e.points.length - 1]!;
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
}

function startDir(e: GraphEdge): Vec2 {
  const a = e.points[0]!;
  const b = e.points[1]!;
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
}

/** Edges of the largest connected part of the network (ignores isolated car parks and alleys). */
export function mainNetwork(graph: RoadGraph): GraphEdge[] {
  const parent = graph.nodes.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  for (const e of graph.edges) parent[find(e.from)] = find(e.to);
  const size = new Map<number, number>();
  for (let i = 0; i < graph.nodes.length; i++) size.set(find(i), (size.get(find(i)) ?? 0) + 1);
  let best = -1;
  let bestSize = 0;
  for (const [root, n] of size) if (n > bestSize) [best, bestSize] = [root, n];
  return graph.edges.filter((e) => find(e.from) === best);
}
