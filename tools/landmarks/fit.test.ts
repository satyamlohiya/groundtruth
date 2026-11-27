import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyTilt, bearingOf, convexHull, fit, levelOf, minAreaRect, overlap, placePoint, type P } from './fit.ts';

const rect = (cx: number, cz: number, w: number, d: number, deg: number): P[] => {
  const a = (deg * Math.PI) / 180;
  return [
    [-w / 2, -d / 2],
    [w / 2, -d / 2],
    [w / 2, d / 2],
    [-w / 2, d / 2],
  ].map(([u, v]) => [cx + u * Math.cos(a) - v * Math.sin(a), cz + u * Math.sin(a) + v * Math.cos(a)] as P);
};
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('convex hull drops interior points', () => {
  const h = convexHull([[0, 0], [2, 0], [2, 2], [0, 2], [1, 1], [1, 0]]);
  assert.equal(h.length, 4);
});

test('min-area rect finds a rotated rectangle', () => {
  const r = minAreaRect(rect(5, -3, 40, 20, 30));
  near(r.cx, 5);
  near(r.cz, -3);
  near(r.angle, (30 * Math.PI) / 180);
  near(r.w, 40);
  near(r.d, 20);
});

test('min-area rect normalises to [0, 90°) and swaps the sides', () => {
  const r = minAreaRect(rect(0, 0, 40, 20, 120));
  near(r.angle, (30 * Math.PI) / 180);
  near(r.w, 20);
  near(r.d, 40);
});

test('fit puts the model base exactly on the outline, front facing south', () => {
  // Model: 20 × 10 units, base offset from the bbox centre (bbox wider than the base).
  const base = rect(3, 1, 20, 10, 0);
  const model = { base, min: [-15, 0, -8] as [number, number, number], max: [15, 30, 8] as [number, number, number] };
  const outline = rect(100, 50, 80, 40, 25);
  const f = fit({ outline, model, faces: 'S', front: '+z' });
  near(overlap(base.map((p) => placePoint(f, model, p)), outline), 1, 0.02);
  near(f.sx, 4);
  near(f.sz, 4);
  // Model +z must look (roughly, within the rectangle's 180° choice) south: +z in game.
  const c = placePoint(f, model, [3, 1]);
  const tip = placePoint(f, model, [3, 6]);
  assert.ok(tip[1] - c[1] > 0, 'front points south');
});

test('faces picks among the turns; per-axis scale follows the turn', () => {
  const base = rect(0, 0, 10, 10, 0);
  const model = { base, min: [-5, 0, -5] as [number, number, number], max: [5, 10, 5] as [number, number, number] };
  const outline = rect(0, 0, 30, 20, 0);
  for (const [faces, dir] of [['N', [0, -1]], ['E', [1, 0]], ['S', [0, 1]], ['W', [-1, 0]]] as const) {
    const f = fit({ outline, model, faces, front: '+z' });
    const tip = placePoint(f, model, [0, 5]);
    near(Math.sign(Math.round(tip[0])), dir[0]);
    near(Math.sign(Math.round(tip[1])), dir[1]);
    near(overlap(base.map((p) => placePoint(f, model, p)), outline), 1, 0.02);
  }
});

test('levelOf undoes a tilted base', () => {
  // A 100 × 60 slab, 10 thick, then tilted 1.5° / -2°.
  const pts: number[] = [];
  for (const x of [-50, 0, 50]) for (const z of [-30, 0, 30]) for (const y of [0, 10]) pts.push(x, y, z);
  const tilted = applyTilt(Float64Array.from(pts), { x: 1.5, z: -2 });
  assert.equal(levelOf(Float64Array.from(pts)), undefined);
  const t = levelOf(tilted)!;
  const flat = applyTilt(tilted, t);
  const bottoms = [];
  for (let i = 0; i < flat.length; i += 6) bottoms.push(flat[i + 1]);
  assert.ok(Math.max(...bottoms) - Math.min(...bottoms) < 0.05, `still uneven: ${bottoms}`);
});

test('bearings', () => {
  assert.equal(bearingOf('se'), 135);
  assert.equal(bearingOf(200), 200);
  assert.throws(() => bearingOf('up'));
});

test('without faces, a triangle is turned the way it fits, not the smallest turn', () => {
  const tri = (cx: number, cz: number, s: number, deg: number): P[] =>
    [0, 120, 240].map((k) => {
      const a = ((deg + k) * Math.PI) / 180;
      return [cx + s * Math.cos(a), cz + s * Math.sin(a)] as P;
    });
  const base = tri(0, 0, 10, 90); // points +z
  const model = { base, min: [-10, 0, -10] as [number, number, number], max: [10, 50, 10] as [number, number, number] };
  for (const deg of [-90, 0, 37, 150]) {
    const outline = tri(20, -5, 40, deg);
    const f = fit({ outline, model });
    assert.ok(overlap(base.map((p) => placePoint(f, model, p)), outline) > 0.9, `triangle at ${deg}°`);
  }
});
