import { BufferAttribute, BufferGeometry } from 'three';
import { pointInRing, type Area, type Building, type Chunk } from '@groundtruth/osm';
import { groundY, heightGridFor, type HeightGrid } from '../terrain';

/** Height range of a grid (m): below ~2 m a chunk is treated as flat (no subdivision needed). */
export function relief(g: HeightGrid | undefined): number {
  if (!g) return 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (const h of g.heights) {
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  return hi - lo;
}

/**
 * Split triangles (non-indexed geometry) until no edge is longer than `maxEdge`, interpolating every
 * attribute linearly, so a flat layer can follow the terrain without cutting into slopes.
 */
export function subdivide(geo: BufferGeometry, maxEdge: number): BufferGeometry {
  const pos = geo.getAttribute('position');
  if (!pos || geo.index) return geo;
  const names = Object.keys(geo.attributes);
  const attrs = names.map((n) => geo.getAttribute(n) as BufferAttribute);
  const out: number[][] = names.map(() => []);
  const max2 = maxEdge * maxEdge;
  type V = number[][]; // per attribute values of one vertex
  const vert = (i: number): V => attrs.map((a) => Array.from({ length: a.itemSize }, (_, k) => a.array[i * a.itemSize + k]!));
  const mid = (a: V, b: V): V => a.map((arr, ai) => arr.map((v, k) => (v + b[ai]![k]!) / 2));
  const d2 = (a: V, b: V) => {
    const p = a[0]!;
    const q = b[0]!;
    return (p[0]! - q[0]!) ** 2 + (p[2]! - q[2]!) ** 2;
  };
  const emit = (v: V) => v.forEach((arr, ai) => out[ai]!.push(...arr));
  const split = (a: V, b: V, c: V, depth: number) => {
    const ab = d2(a, b);
    const bc = d2(b, c);
    const ca = d2(c, a);
    const m = Math.max(ab, bc, ca);
    if (m <= max2 || depth > 12) {
      emit(a);
      emit(b);
      emit(c);
      return;
    }
    // Split the longest edge (keeps winding).
    if (m === ab) {
      const p = mid(a, b);
      split(a, p, c, depth + 1);
      split(p, b, c, depth + 1);
    } else if (m === bc) {
      const p = mid(b, c);
      split(a, b, p, depth + 1);
      split(a, p, c, depth + 1);
    } else {
      const p = mid(c, a);
      split(a, b, p, depth + 1);
      split(p, b, c, depth + 1);
    }
  };
  for (let i = 0; i < pos.count; i += 3) split(vert(i), vert(i + 1), vert(i + 2), 0);
  const g = new BufferGeometry();
  names.forEach((n, ai) => g.setAttribute(n, new BufferAttribute(new Float32Array(out[ai]!), attrs[ai]!.itemSize)));
  return g;
}

/**
 * Put a flat layer (y = 0) onto the terrain: y = ground + lift. Subdivides first on hilly chunks.
 * Disposes the input if it had to be replaced.
 */
export function drape(geo: BufferGeometry, hilly: boolean, lift: number): BufferGeometry {
  const g = hilly ? subdivide(geo, 9) : geo;
  if (g !== geo) geo.dispose();
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) pos.setY(i, pos.getY(i) + groundY(pos.getX(i), pos.getZ(i)) + lift);
  pos.needsUpdate = true;
  g.computeBoundingSphere();
  return g;
}

/** A building's ground: the lowest terrain point under its footprint (it cuts into slopes). */
export function buildingBase(b: Building): number {
  let lo = Infinity;
  for (const p of b.outer) lo = Math.min(lo, groundY(p[0], p[1]));
  return Number.isFinite(lo) ? lo : 0;
}

/** Terrain mesh for a chunk's grid (shares the ground material). */
export function terrainGeometry(g: HeightGrid): BufferGeometry {
  const n = g.size;
  const pos = new Float32Array(n * n * 3);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const i = (r * n + c) * 3;
      pos[i] = g.minX + ((g.maxX - g.minX) * c) / (n - 1);
      pos[i + 1] = g.heights[r * n + c]!;
      pos[i + 2] = g.minZ + ((g.maxZ - g.minZ) * r) / (n - 1);
    }
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = r * n + c;
      const b = a + 1;
      const d = a + n;
      const e = d + 1;
      // Up-facing (counter-clockwise seen from +y with z pointing south).
      idx.set([a, d, b, b, d, e], k);
      k += 6;
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setIndex(new BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/** Depth water is carved to in the physics ground, so cars sink instead of driving on rivers. */
export const WATER_DEPTH = 2.6;

/**
 * Physics height-field for a chunk (Rapier layout: rows along z, columns along x, column-major,
 * centred). Water areas are carved down so vehicles drop in.
 */
export function heightfieldFor(chunk: Chunk, g: HeightGrid) {
  const n = g.size;
  const water = chunk.areas.filter((a: Area) => a.kind === 'water');
  const hf = new Float32Array(n * n);
  for (let r = 0; r < n; r++) {
    const z = g.minZ + ((g.maxZ - g.minZ) * r) / (n - 1);
    for (let c = 0; c < n; c++) {
      const x = g.minX + ((g.maxX - g.minX) * c) / (n - 1);
      let h = g.heights[r * n + c]!;
      if (water.length && water.some((w) => pointInRing([x, z], w.outer) && !w.holes.some((ho) => pointInRing([x, z], ho)))) h -= WATER_DEPTH;
      hf[r + c * n] = h;
    }
  }
  return {
    rows: n - 1,
    cols: n - 1,
    heights: hf,
    scale: { x: g.maxX - g.minX, y: 1, z: g.maxZ - g.minZ },
    centre: [(g.minX + g.maxX) / 2, (g.minZ + g.maxZ) / 2] as const,
  };
}

export { heightGridFor };
