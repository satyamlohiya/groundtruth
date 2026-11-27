import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuildingIndex, fitRoadsToBuildings, type Building, type Road } from '../src/index.ts';

const block = (id: number, x0: number, z0: number, x1: number, z1: number): Building => ({
  id,
  kind: 'other',
  outer: [
    [x0, z0],
    [x1, z0],
    [x1, z1],
    [x0, z1],
  ],
  holes: [],
  height: 12,
  minHeight: 0,
  levels: 4,
});

const road = (width: number): Road =>
  ({
    id: 1,
    kind: 'residential',
    points: [
      [0, 0],
      [60, 0],
    ],
    nodes: [1, 2],
    width,
    lanes: 2,
    oneway: false,
    sidewalk: true,
    speed: 8,
    bridge: false,
  }) as Road;

test('a road wider than the gap between buildings is narrowed and loses its sidewalk', () => {
  // Buildings 3 m either side of the centre line: a 6 m gap.
  const idx = new BuildingIndex([block(1, -10, -20, 70, -3), block(2, -10, 3, 70, 20)]);
  const r = road(9);
  fitRoadsToBuildings([r], idx);
  assert.ok(r.width <= 5.6 && r.width >= 3, `width ${r.width}`);
  assert.equal(r.sidewalk, false);
});

test('a road with room to spare is left alone', () => {
  const idx = new BuildingIndex([block(1, -10, -30, 70, -12), block(2, -10, 12, 70, 30)]);
  const r = road(7);
  fitRoadsToBuildings([r], idx);
  assert.equal(r.width, 7);
  assert.equal(r.sidewalk, true);
});
