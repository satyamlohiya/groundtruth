/**
 * Many small static obstacles (tree trunks, lamp posts, hydrants, shelters) as ONE trimesh.
 * One <CylinderCollider> per obstacle costs a scene-graph object each (thousands of them made
 * every frame slow); a single merged collider per group costs one.
 */
export interface PostShape {
  x: number;
  z: number;
  /** Radius and height of an upright cylinder (approximated by a hexagonal prism). */
  r: number;
  h: number;
}

export interface BoxShape {
  x: number;
  z: number;
  /** Half extents and yaw (radians). Sits on the ground. */
  hx: number;
  hy: number;
  hz: number;
  yaw: number;
  /** Ground height under it (default 0). */
  y?: number;
}

export function mergedColliders(posts: PostShape[], boxes: BoxShape[] = []): { vertices: Float32Array; indices: Uint32Array } | null {
  if (posts.length === 0 && boxes.length === 0) return null;
  const SIDES = 6;
  const v = new Float32Array(posts.length * SIDES * 2 * 3 + boxes.length * 8 * 3);
  const idx = new Uint32Array(posts.length * (SIDES * 2 + (SIDES - 2) * 2) * 3 + boxes.length * 12 * 3);
  let vi = 0;
  let ii = 0;
  for (const p of posts) {
    const base = vi / 3;
    for (let k = 0; k < SIDES; k++) {
      const a = (k / SIDES) * Math.PI * 2;
      const x = p.x + Math.cos(a) * p.r;
      const z = p.z + Math.sin(a) * p.r;
      v[vi++] = x;
      v[vi++] = 0;
      v[vi++] = z;
      v[vi++] = x;
      v[vi++] = p.h;
      v[vi++] = z;
    }
    for (let k = 0; k < SIDES; k++) {
      const a0 = base + k * 2;
      const a1 = base + ((k + 1) % SIDES) * 2;
      idx.set([a0, a1, a1 + 1, a0, a1 + 1, a0 + 1], ii);
      ii += 6;
    }
    // Caps (fans).
    for (let k = 1; k < SIDES - 1; k++) {
      idx.set([base, base + (k + 1) * 2, base + k * 2], ii);
      ii += 3;
      idx.set([base + 1, base + k * 2 + 1, base + (k + 1) * 2 + 1], ii);
      ii += 3;
    }
  }
  const faces = [
    [0, 1, 2, 0, 2, 3],
    [4, 6, 5, 4, 7, 6],
    [0, 4, 5, 0, 5, 1],
    [1, 5, 6, 1, 6, 2],
    [2, 6, 7, 2, 7, 3],
    [3, 7, 4, 3, 4, 0],
  ];
  for (const b of boxes) {
    const base = vi / 3;
    const c = Math.cos(b.yaw);
    const s = Math.sin(b.yaw);
    const y0 = b.y ?? 0;
    for (const y of [y0, y0 + b.hy * 2]) {
      for (const [lx, lz] of [
        [-b.hx, -b.hz],
        [b.hx, -b.hz],
        [b.hx, b.hz],
        [-b.hx, b.hz],
      ] as const) {
        // Same yaw convention as three.js rotation.y.
        v[vi++] = b.x + lx * c + lz * s;
        v[vi++] = y;
        v[vi++] = b.z - lx * s + lz * c;
      }
    }
    for (const f of faces) {
      idx.set(f.map((n) => base + n), ii);
      ii += 6;
    }
  }
  return { vertices: v, indices: idx };
}
