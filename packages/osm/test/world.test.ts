import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildWorld, joinRings, nextEdge, nearestEdge, Projection, signedArea, type OverpassResponse } from '../src/index.ts';

const center = { lat: 51.5, lon: -0.12 };
const proj = new Projection(center);
const ll = (x: number, z: number) => proj.toLatLon(x, z);

test('projection round-trips', () => {
  const [x, z] = proj.toLocal(51.501, -0.119);
  const back = proj.toLatLon(x, z);
  assert.ok(Math.abs(back.lat - 51.501) < 1e-9 && Math.abs(back.lon + 0.119) < 1e-9);
  assert.ok(z < 0, 'north is -z');
  assert.ok(x > 0, 'east is +x');
});

test('signedArea is positive for CCW seen from above', () => {
  // east, then north (-z), then west: counter-clockwise on a map.
  assert.ok(signedArea([[0, 0], [10, 0], [10, -10], [0, -10]]) > 0);
});

test('joinRings joins split segments', () => {
  const rings = joinRings([
    [[0, 0], [10, 0]],
    [[10, 10], [10, 0]],
    [[10, 10], [0, 10], [0, 0]],
  ]);
  assert.equal(rings.length, 1);
  assert.equal(rings[0]!.length, 4);
});

const sq = (x: number, z: number, s: number) => [ll(x, z), ll(x + s, z), ll(x + s, z + s), ll(x, z + s), ll(x, z)];

const data: OverpassResponse = {
  elements: [
    { type: 'way', id: 1, nodes: [1, 2, 3, 4, 1], geometry: sq(10, 10, 20), tags: { building: 'apartments', 'building:levels': '5' } },
    { type: 'way', id: 2, nodes: [10, 11, 12], geometry: [ll(-100, 0), ll(0, 0), ll(100, 0)], tags: { highway: 'residential' } },
    { type: 'way', id: 3, nodes: [11, 13], geometry: [ll(0, 0), ll(0, 100)], tags: { highway: 'primary', oneway: 'yes' } },
    { type: 'way', id: 4, nodes: [20, 21, 22, 23, 20], geometry: sq(-80, -80, 40), tags: { leisure: 'park' } },
    { type: 'node', id: 30, lat: ll(5, 5).lat, lon: ll(5, 5).lon, tags: { natural: 'tree' } },
    { type: 'area', id: 3600062149, tags: { admin_level: '2', name: 'United Kingdom', 'ISO3166-1': 'GB' } },
  ],
};

test('buildWorld builds buildings, roads, areas and place', () => {
  const w = buildWorld(data, center, 200);
  assert.equal(w.buildings.length, 1);
  assert.ok(Math.abs(w.buildings[0]!.height - 5 * 3.2 - 0.6) < 1e-6);
  assert.ok(signedArea(w.buildings[0]!.outer) > 0);
  assert.equal(w.roads.length, 2);
  assert.equal(w.areas[0]?.kind, 'park');
  assert.ok(w.trees.length >= 1);
  assert.equal(w.place.drivingSide, 'left');
});

test('graph splits at junctions and respects oneway', () => {
  const w = buildWorld(data, center, 200);
  // residential splits at node 11 into 2 segments x 2 directions, primary oneway = 1 edge.
  assert.equal(w.graph.edges.length, 5);
  const fromJunction = w.graph.nodes.find((n) => n.id === 11)!;
  assert.equal(fromJunction.out.length, 3);
  const hit = nearestEdge(w.graph, [50, 2])!;
  assert.ok(hit.dist < 2.1);
  const next = nextEdge(w.graph, hit.edge, () => 0.5);
  assert.ok(next);
});
