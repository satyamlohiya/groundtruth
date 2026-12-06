import assert from 'node:assert/strict';
import { test } from 'node:test';
import { area, regularizeBuildings, withOrientation, type Building, type Vec2 } from '../src/index.ts';

const building = (outer: Vec2[], id = 1): Building => ({
  id,
  kind: 'house',
  outer: withOrientation(outer, true),
  holes: [],
  height: 10,
  minHeight: 0,
  levels: 3,
});

/** Corner angles in degrees (0 = straight on, 90 = square). */
function corners(r: Vec2[]): number[] {
  return r.map((a, i) => {
    const p = r[(i + r.length - 1) % r.length]!;
    const c = r[(i + 1) % r.length]!;
    const cross = (a[0] - p[0]) * (c[1] - a[1]) - (a[1] - p[1]) * (c[0] - a[0]);
    const dot = (a[0] - p[0]) * (c[0] - a[0]) + (a[1] - p[1]) * (c[1] - a[1]);
    return (Math.abs(Math.atan2(cross, dot)) * 180) / Math.PI;
  });
}

test('squares up a slightly wobbly box', () => {
  const b = building([
    [0, 0],
    [20, 0.6],
    [20.4, 12],
    [-0.3, 11.7],
  ]);
  const a0 = area(b.outer);
  regularizeBuildings([b]);
  assert.equal(b.outer.length, 4);
  for (const c of corners(b.outer)) assert.ok(Math.abs(c - 90) < 0.5, `corner ${c}`);
  assert.ok(Math.abs(area(b.outer) - a0) / a0 < 0.05);
});

test('leaves a genuinely skewed wall alone', () => {
  // A wedge: one wall at ~30 degrees is a real street angle, not noise.
  const b = building([
    [0, 0],
    [20, 0],
    [20, 10],
    [5, 10],
  ]);
  const before = b.outer.map((p) => [...p]);
  regularizeBuildings([b]);
  assert.equal(b.outer.length, before.length);
  b.outer.forEach((p, i) => assert.ok(Math.hypot(p[0] - before[i]![0]!, p[1] - before[i]![1]!) < 1e-6));
});

test('neighbours sharing a wall stay closed', () => {
  // Terraced pair; the party wall from (10, 0.2) to (10.4, 9.8) is a few degrees off.
  const left = building(
    [
      [0, 0],
      [10, 0.2],
      [10.4, 9.8],
      [0.2, 10],
    ],
    1,
  );
  const right = building(
    [
      [10, 0.2],
      [20, 0.1],
      [20.3, 9.9],
      [10.4, 9.8],
    ],
    2,
  );
  regularizeBuildings([left, right]);
  // Every corner of one that was on the party wall is a corner of the other too.
  const shared = left.outer.filter((p) => right.outer.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9));
  assert.equal(shared.length, 2);
  for (const c of [...corners(left.outer), ...corners(right.outer)]) assert.ok(Math.abs(c - 90) < 1, `corner ${c}`);
});

test('corners on the tile edge stay put', () => {
  // Cut by a tile edge at x = 10: the cut wall and its corners must not move.
  const b = building([
    [0, 0.5],
    [10, 0],
    [10, 10],
    [0.4, 10.3],
  ]);
  regularizeBuildings([b], { pin: { minX: -100, maxX: 10, minZ: -100, maxZ: 100 } });
  const onEdge = b.outer.filter((p) => p[0] === 10);
  assert.equal(onEdge.length, 2);
  assert.ok(onEdge.some((p) => p[1] === 0) && onEdge.some((p) => p[1] === 10));
});
