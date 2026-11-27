import { area, cleanRing, pointInRing, withOrientation } from './geom.ts';
import type { Vec2 } from './types.ts';

const EPS = 0.05;

function same(a: Vec2, b: Vec2): boolean {
  return Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS;
}

/**
 * Join way segments that share endpoints into closed rings (multipolygon members are often
 * split into several ways). Segments that never close are dropped.
 */
export function joinRings(segments: Vec2[][]): Vec2[][] {
  const pending = segments.filter((s) => s.length >= 2).map((s) => s.slice());
  const rings: Vec2[][] = [];
  while (pending.length > 0) {
    let ring = pending.pop()!;
    let grew = true;
    while (!same(ring[0]!, ring[ring.length - 1]!) && grew) {
      grew = false;
      const end = ring[ring.length - 1]!;
      const start = ring[0]!;
      for (let i = 0; i < pending.length; i++) {
        const s = pending[i]!;
        const s0 = s[0]!;
        const s1 = s[s.length - 1]!;
        if (same(end, s0)) ring = ring.concat(s.slice(1));
        else if (same(end, s1)) ring = ring.concat(s.slice(0, -1).reverse());
        else if (same(start, s1)) ring = s.slice(0, -1).concat(ring);
        else if (same(start, s0)) ring = s.slice(1).reverse().concat(ring);
        else continue;
        pending.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (same(ring[0]!, ring[ring.length - 1]!)) {
      const clean = cleanRing(ring);
      if (clean.length >= 3) rings.push(clean);
    }
  }
  return rings;
}

export interface Polygon {
  outer: Vec2[];
  holes: Vec2[][];
}

/** Build polygons (outer CCW, holes CW) from outer and inner member segments. */
export function assemblePolygons(outerSegs: Vec2[][], innerSegs: Vec2[][]): Polygon[] {
  const outers = joinRings(outerSegs)
    .map((r) => withOrientation(r, true))
    .sort((a, b) => area(a) - area(b));
  const inners = joinRings(innerSegs).map((r) => withOrientation(r, false));
  const polys: Polygon[] = outers.map((outer) => ({ outer, holes: [] }));
  for (const hole of inners) {
    // Smallest outer that contains the hole's first point owns it.
    const owner = polys.find((p) => pointInRing(hole[0]!, p.outer));
    owner?.holes.push(hole);
  }
  return polys;
}
