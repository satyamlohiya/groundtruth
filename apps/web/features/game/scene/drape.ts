import { BufferAttribute, BufferGeometry } from 'three';
import { pointInRing, type Area, type Building, type Chunk } from '@groundtruth/osm';
import { groundY, heightGridFor, type HeightGrid } from '../terrain';
import { RoadMask } from '../water';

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
 *
 * Hot path while the map streams in (every road / area of every tile): vertices are packed into
 * flat number arrays and only the split triangles allocate anything.
 */
export function subdivide(geo: BufferGeometry, maxEdge: number): BufferGeometry {
  const pos = geo.getAttribute('position');
  if (!pos || geo.index) return geo;
  const names = Object.keys(geo.attributes);
  const attrs = names.map((n) => geo.getAttribute(n) as BufferAttribute);
  const sizes = attrs.map((a) => a.itemSize);
  const stride = sizes.reduce((a, b) => a + b, 0);
  const posOffset = sizes.slice(0, names.indexOf('position')).reduce((a, b) => a + b, 0);
  const max2 = maxEdge * maxEdge;
  const out: number[] = [];

  // Packed copy of one source vertex.
  const vertex = (i: number) => {
    const v = new Float64Array(stride);
    let o = 0;
    for (let a = 0; a < attrs.length; a++) {
      const arr = attrs[a]!.array;
      const n = sizes[a]!;
      for (let k = 0; k < n; k++) v[o++] = arr[i * n + k]!;
    }
    return v;
  };
  const d2 = (p: Float64Array, q: Float64Array) => (p[posOffset]! - q[posOffset]!) ** 2 + (p[posOffset + 2]! - q[posOffset + 2]!) ** 2;
  const mid = (p: Float64Array, q: Float64Array) => {
    const m = new Float64Array(stride);
    for (let k = 0; k < stride; k++) m[k] = (p[k]! + q[k]!) / 2;
    return m;
  };
  const emit = (v: Float64Array) => {
    for (let k = 0; k < stride; k++) out.push(v[k]!);
  };
  const split = (a: Float64Array, b: Float64Array, c: Float64Array, depth: number) => {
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

  const P = pos.array;
  for (let i = 0; i < pos.count; i += 3) {
    // Fast path: most triangles (narrow ribbons, small polygons) need no split at all.
    const e = (u: number, w: number) => (P[u * 3]! - P[w * 3]!) ** 2 + (P[u * 3 + 2]! - P[w * 3 + 2]!) ** 2;
    if (e(i, i + 1) <= max2 && e(i + 1, i + 2) <= max2 && e(i + 2, i) <= max2) {
      for (let t = 0; t < 3; t++) {
        for (let a = 0; a < attrs.length; a++) {
          const arr = attrs[a]!.array;
          const n = sizes[a]!;
          for (let k = 0; k < n; k++) out.push(arr[(i + t) * n + k]!);
        }
      }
      continue;
    }
    split(vertex(i), vertex(i + 1), vertex(i + 2), 0);
  }

  // Unpack into one typed array per attribute.
  const count = out.length / stride;
  const g = new BufferGeometry();
  let o = 0;
  names.forEach((name, a) => {
    const n = sizes[a]!;
    const arr = new Float32Array(count * n);
    for (let v = 0; v < count; v++) for (let k = 0; k < n; k++) arr[v * n + k] = out[v * stride + o + k]!;
    g.setAttribute(name, new BufferAttribute(arr, n));
    o += n;
  });
  return g;
}

/**
 * Put a flat layer (y = 0) onto the terrain: y = ground + lift. Subdivides first on hilly chunks.
 * Disposes the input if it had to be replaced.
 */
export function drape(geo: BufferGeometry, hilly: boolean, lift: number): BufferGeometry {
  // The terrain is smoothed over ~20 m, so 16 m triangles stay within a few cm of it.
  const g = hilly ? subdivide(geo, 16) : geo;
  if (g !== geo) geo.dispose();
  const pos = g.getAttribute('position');
  const p = pos.array;
  for (let i = 0; i < pos.count; i++) p[i * 3 + 1] = p[i * 3 + 1]! + groundY(p[i * 3]!, p[i * 3 + 2]!) + lift;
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
  const xAt = (c: number) => g.minX + ((g.maxX - g.minX) * c) / (n - 1);
  const zAt = (r: number) => g.minZ + ((g.maxZ - g.minZ) * r) / (n - 1);
  // Which samples are water (and not under a road: those stay solid ground).
  const wet = new Uint8Array(n * n);
  if (water.length) {
    // One grid cell of margin: the carved dip slopes across a whole cell, so keep it off the road.
    const roads = new RoadMask(chunk.roads, (g.maxX - g.minX) / (n - 1));
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const x = xAt(c);
        const z = zAt(r);
        if (roads.covers(x, z)) continue;
        if (water.some((w) => pointInRing([x, z], w.outer) && !w.holes.some((ho) => pointInRing([x, z], ho)))) wet[r * n + c] = 1;
      }
    }
  }
  const isWet = (r: number, c: number) => r < 0 || c < 0 || r >= n || c >= n || wet[r * n + c] === 1;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let h = g.heights[r * n + c]!;
      // Carve only samples whose neighbours are water too, so banks next to the water stay level.
      if (wet[r * n + c] && isWet(r - 1, c) && isWet(r + 1, c) && isWet(r, c - 1) && isWet(r, c + 1)) h -= WATER_DEPTH;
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
