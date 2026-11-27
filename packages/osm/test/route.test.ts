import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGraph, findRoute, routeLength, type Road, type Vec2 } from '../src/index.ts';

let nid = 1;
const road = (points: Vec2[], nodes: number[], oneway = false): Road => ({
  id: nid++,
  kind: 'residential',
  points,
  nodes,
  width: 7,
  lanes: 2,
  oneway,
  drivable: true,
  sidewalk: true,
  speed: 10,
  bridge: false,
});

// A square block: A(0,0) B(100,0) C(100,100) D(0,100). A->B one-way east, the rest two-way.
const roads = [
  road([[0, 0], [100, 0]], [1, 2], true),
  road([[100, 0], [100, 100]], [2, 3]),
  road([[100, 100], [0, 100]], [3, 4]),
  road([[0, 100], [0, 0]], [4, 1]),
];
const graph = buildGraph(roads);

test('routes along the one-way street when allowed', () => {
  const r = findRoute(graph, [10, 0], [100, 50])!;
  assert.ok(r);
  assert.ok(Math.abs(routeLength(r) - 140) < 1, `length ${routeLength(r)}`);
});

test('goes around the block instead of driving against a one-way', () => {
  // From near B to near A: can't go west on A->B, so via C and D.
  const r = findRoute(graph, [90, 0], [10, 0])!;
  assert.ok(r);
  assert.ok(routeLength(r) > 290, `length ${routeLength(r)}`);
  assert.deepEqual(r[r.length - 1], [10, 0]);
});
