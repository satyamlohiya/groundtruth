'use client';

import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { closestOnSegment, findRoute, type Vec2, type World } from '@groundtruth/osm';
import { runtime } from './runtime';
import { useGame } from './store';

const RECOMPUTE_MS = 1500;
const OFF_ROUTE = 30;
const ARRIVED = 15;

/** Distance from a point to a polyline. */
export function distanceToRoute(p: Vec2, route: Vec2[]): number {
  let best = Infinity;
  for (let i = 1; i < route.length; i++) best = Math.min(best, closestOnSegment(p, route[i - 1]!, route[i]!).d2);
  return Math.sqrt(best);
}

/**
 * Keeps `route` pointing at the waypoint (or, without one, the delivery target): recomputed every
 * 1.5 s, at once when you stray off it or the map streams in, and cleared on arrival.
 */
export function RouteSync({ world }: { world: World }) {
  const last = useRef(0);
  const lastGraph = useRef(world.graph);
  const lastGoal = useRef<Vec2 | null>(null);

  useFrame(() => {
    const s = useGame.getState();
    if (s.status !== 'ready') return;
    const goal = s.waypoint ?? s.mission?.target ?? null;
    const p: Vec2 = [runtime.focus.x, runtime.focus.z];
    if (!goal) {
      if (s.route) s.set({ route: null });
      lastGoal.current = null;
      return;
    }
    if (s.waypoint && Math.hypot(goal[0] - p[0], goal[1] - p[1]) < ARRIVED) {
      s.set({ waypoint: null, route: null });
      return;
    }
    const now = performance.now();
    const changed = goal !== lastGoal.current || world.graph !== lastGraph.current;
    const strayed = !!s.route && distanceToRoute(p, s.route) > OFF_ROUTE;
    if (!changed && !strayed && now - last.current < RECOMPUTE_MS) return;
    last.current = now;
    lastGoal.current = goal;
    lastGraph.current = world.graph;
    s.set({ route: findRoute(world.graph, p, goal) });
  });
  return null;
}
