import { nearestEdge } from './graph.ts';
import type { GraphEdge, RoadGraph, Vec2 } from './types.ts';

/** Slice of a polyline between distances `from` and `to` along it. */
function slice(points: Vec2[], from: number, to: number): Vec2[] {
  const out: Vec2[] = [];
  let d = 0;
  const at = (a: Vec2, b: Vec2, t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const d0 = d;
    const d1 = d + len;
    d = d1;
    if (d1 < from || d0 > to || len === 0) continue;
    if (out.length === 0) out.push(at(a, b, Math.max(0, (from - d0) / len)));
    out.push(at(a, b, Math.min(1, (to - d0) / len)));
  }
  return out;
}

/** Binary min-heap keyed by number. */
class Heap {
  private items: [number, number][] = [];
  get size() {
    return this.items.length;
  }
  push(key: number, value: number) {
    const a = this.items;
    a.push([key, value]);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]![0] <= a[i]![0]) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }
  pop(): number {
    const a = this.items;
    const top = a[0]![1];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]![0] < a[m]![0]) m = l;
        if (r < a.length && a[r]![0] < a[m]![0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Shortest drive from `from` to `to` (A* on the directed road graph, so one-way streets are
 * respected). Both ends snap to the nearest road. Returns the polyline, or null if unreachable.
 */
export function findRoute(graph: RoadGraph, from: Vec2, to: Vec2): Vec2[] | null {
  const a = nearestEdge(graph, from);
  const b = nearestEdge(graph, to);
  if (!a || !b) return null;
  // Same edge, target ahead: just drive along it.
  if (a.edge.id === b.edge.id && b.along >= a.along) {
    return [from, ...slice(a.edge.points, a.along, b.along), to];
  }
  // Also accept starting on the reverse of a two-way edge (whichever way you're facing).
  const starts: { edge: GraphEdge; along: number }[] = [{ edge: a.edge, along: a.along }];
  if (a.edge.reverse !== undefined) {
    const r = graph.edges[a.edge.reverse]!;
    starts.push({ edge: r, along: r.length - a.along });
  }
  const targetNode = graph.nodes[b.edge.from]!;
  const h = (n: number) => {
    const p = graph.nodes[n]!.p;
    return Math.hypot(p[0] - targetNode.p[0], p[1] - targetNode.p[1]);
  };
  const dist = new Map<number, number>();
  const via = new Map<number, number>(); // node -> edge id used to reach it
  const startEdgeOf = new Map<number, { edge: GraphEdge; along: number }>();
  const heap = new Heap();
  for (const s of starts) {
    const n = s.edge.to;
    const d = s.edge.length - s.along;
    if (d < (dist.get(n) ?? Infinity)) {
      dist.set(n, d);
      startEdgeOf.set(n, s);
      via.delete(n);
      heap.push(d + h(n), n);
    }
  }
  let found = false;
  while (heap.size > 0) {
    const n = heap.pop();
    if (n === b.edge.from) {
      found = true;
      break;
    }
    const dn = dist.get(n)!;
    for (const ei of graph.nodes[n]!.out) {
      const e = graph.edges[ei]!;
      const nd = dn + e.length;
      if (nd < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nd);
        via.set(e.to, ei);
        startEdgeOf.delete(e.to);
        heap.push(nd + h(e.to), e.to);
      }
    }
  }
  if (!found) return null;
  // Walk back from the target edge's start node.
  const edges: GraphEdge[] = [];
  let n = b.edge.from;
  let start: { edge: GraphEdge; along: number } | undefined;
  for (let guard = 0; guard < 100000; guard++) {
    const ei = via.get(n);
    if (ei === undefined) {
      start = startEdgeOf.get(n);
      break;
    }
    const e = graph.edges[ei]!;
    edges.push(e);
    n = e.from;
  }
  if (!start) return null;
  edges.reverse();
  const out: Vec2[] = [from, ...slice(start.edge.points, start.along, start.edge.length)];
  for (const e of edges) out.push(...e.points.slice(1));
  out.push(...slice(b.edge.points, 0, b.along).slice(1), to);
  return out;
}

/** Total length of a polyline. */
export function routeLength(points: Vec2[]): number {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  return d;
}
