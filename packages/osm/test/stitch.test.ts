import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGraph, stitchRoads, type Road, type Vec2 } from '../src/index.ts';

let id = -1;
const road = (points: Vec2[], extra: Partial<Road> = {}): Road => ({
  id: 1,
  kind: 'residential',
  points,
  nodes: points.map(() => id--),
  width: 7,
  lanes: 2,
  oneway: false,
  drivable: true,
  sidewalk: true,
  speed: 10,
  bridge: false,
  ...extra,
});

test('crossing roads get a shared junction', () => {
  const a = road([[-50, 0], [50, 0]]);
  const b = road([[0, -50], [0, 50]]);
  stitchRoads([a, b], () => id--);
  assert.equal(a.points.length, 3);
  assert.equal(b.points.length, 3);
  assert.equal(a.nodes[1], b.nodes[1]);
  const g = buildGraph([a, b]);
  const junction = g.nodes.find((n) => n.id === a.nodes[1])!;
  assert.equal(junction.out.length, 4);
});

test('a road ending just short of another snaps onto it (T junction)', () => {
  const a = road([[-50, 0], [50, 0]]);
  const b = road([[10, 40], [10, 1.5]]);
  stitchRoads([a, b], () => id--);
  assert.deepEqual(b.points[1], [10, 0]);
  assert.ok(a.nodes.includes(b.nodes[1]!));
});

test('bridges do not connect to roads underneath', () => {
  const a = road([[-50, 0], [50, 0]]);
  const b = road([[0, -50], [0, 50]], { bridge: true });
  stitchRoads([a, b], () => id--);
  assert.equal(a.points.length, 2);
});
