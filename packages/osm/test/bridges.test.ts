import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BRIDGE_LEVEL, buildGraph, elevateBridges, stitchRoads, type Road, type Vec2 } from '../src/index.ts';

let id = -1;
const road = (points: Vec2[], extra: Partial<Road> = {}): Road => ({
  id: 1,
  kind: 'primary',
  points,
  nodes: points.map(() => id--),
  width: 10,
  lanes: 2,
  oneway: false,
  drivable: true,
  sidewalk: false,
  speed: 14,
  bridge: false,
  ...extra,
});

/** Approach road -> flyover -> approach road, over a cross street. */
function flyover(len: number, extra: Partial<Road> = {}) {
  const west = road([[-len / 2 - 100, 0], [-len / 2, 0]]);
  const deck = road([[-len / 2, 0], [len / 2, 0]], { bridge: true, layer: 1, ...extra });
  const east = road([[len / 2, 0], [len / 2 + 100, 0]]);
  deck.nodes[0] = west.nodes[1]!;
  deck.nodes[1] = east.nodes[0]!;
  const street = road([[0, -100], [0, 100]], { kind: 'residential' });
  return { west, deck, east, street, roads: [west, deck, east, street] };
}

test('a flyover over a street rises to deck height and ramps down at its ends', () => {
  const { deck, street, roads } = flyover(400);
  stitchRoads(roads, () => id--);
  // Not joined to the street it passes over.
  assert.equal(street.points.length, 2);
  elevateBridges(roads, () => id--);
  assert.ok(deck.elev);
  assert.equal(deck.elev.length, deck.points.length);
  assert.equal(deck.elev[0], 0);
  assert.equal(deck.elev.at(-1), 0);
  const mid = deck.elev[Math.floor(deck.elev.length / 2)]!;
  assert.ok(Math.abs(mid - BRIDGE_LEVEL) < 0.01, `mid ${mid}`);
  // Never steeper than ~8 %.
  for (let i = 1; i < deck.points.length; i++) {
    const d = Math.hypot(deck.points[i]![0] - deck.points[i - 1]![0], deck.points[i]![1] - deck.points[i - 1]![1]);
    assert.ok(Math.abs(deck.elev[i]! - deck.elev[i - 1]!) / d < 0.09);
  }
  const g = buildGraph(roads);
  assert.ok(g.edges.some((e) => e.elev && Math.max(...e.elev) > 6));
});

test('layer 2 flies higher', () => {
  const { deck, roads } = flyover(600, { layer: 2 });
  elevateBridges(roads, () => id--);
  assert.ok(Math.max(...deck.elev!) > BRIDGE_LEVEL * 2 - 0.1);
});

test('a bridge over nothing (water) stays on the ground', () => {
  const a = road([[-100, 0], [0, 0]]);
  const b = road([[0, 0], [60, 0]], { bridge: true });
  b.nodes[0] = a.nodes[1]!;
  elevateBridges([a, b], () => id--);
  assert.equal(b.elev, undefined);
});

test('pieces cut at a tile seam form one deck without a dip', () => {
  const { roads, deck } = flyover(400);
  // Split the deck in two at x = 50 with different node ids at the seam.
  const right = road([[50, 0], [200, 0]], { bridge: true, layer: 1 });
  right.nodes[1] = deck.nodes[1]!;
  deck.points[1] = [50, 0];
  deck.nodes[1] = id--;
  roads.push(right);
  elevateBridges(roads, () => id--);
  assert.ok(Math.abs(deck.elev!.at(-1)! - right.elev![0]!) < 1e-6);
  assert.ok(deck.elev!.at(-1)! > BRIDGE_LEVEL - 0.01);
});
