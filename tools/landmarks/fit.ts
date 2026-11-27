/**
 * Deterministic landmark placement: fit a model's base outline onto the real building outline
 * from OpenStreetMap. Pure functions (no I/O) so they can be unit-tested; place.ts does the I/O.
 *
 * Both outlines are reduced to their minimum-area rectangle. The model is turned so its
 * rectangle lines up with the OSM one, scaled so the sides match, and moved so the centres
 * match. A rectangle fits in 4 ways (2 if it is clearly longer than wide); `faces` picks the one
 * where the model's front looks the right way.
 *
 * Plane coordinates are [x, z]: game local metres (x east, z south) or model units (glTF x, z).
 * A turn by yaw θ (three.js rotation about +y) maps a direction at angle φ = atan2(z, x) to φ - θ.
 */

export type P = [number, number];

export interface Rect {
  cx: number;
  cz: number;
  /** Direction of the `w` side, radians in [0, π/2). */
  angle: number;
  /** Length along `angle` / across it. */
  w: number;
  d: number;
}

/** Convex hull (monotone chain), counter-clockwise in [x, z]. */
export function convexHull(points: P[]): P[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: P, a: P, b: P) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: P[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

const HALF_PI = Math.PI / 2;
/** Angles this close to a quarter turn count as one (keeps axis-aligned models at 0, not 89.99°). */
const ANGLE_EPS = 1e-6;

/** Minimum-area bounding rectangle (one of its sides lies on a hull edge). */
export function minAreaRect(points: P[]): Rect {
  const hull = convexHull(points);
  if (hull.length < 3) throw new Error(`outline has only ${hull.length} distinct points`);
  let best: (Rect & { area: number }) | undefined;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const ux = Math.cos(ang);
    const uz = Math.sin(ang);
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (const [x, z] of hull) {
      const u = x * ux + z * uz;
      const v = -x * uz + z * ux;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    // Strictly smaller (with a relative tolerance) so ties keep the first edge: deterministic.
    if (best && area >= best.area * (1 - 1e-9)) continue;
    const cu = (u0 + u1) / 2;
    const cv = (v0 + v1) / 2;
    // Normalise the angle to [0, π/2), swapping the sides for each quarter turn removed.
    let k = Math.floor(ang / HALF_PI);
    let n = ang - k * HALF_PI;
    if (n > HALF_PI - ANGLE_EPS) {
      n -= HALF_PI;
      k += 1;
    }
    const odd = ((k % 2) + 2) % 2 === 1;
    best = {
      cx: cu * ux - cv * uz,
      cz: cu * uz + cv * ux,
      angle: n,
      w: odd ? v1 - v0 : u1 - u0,
      d: odd ? u1 - u0 : v1 - v0,
      area,
    };
  }
  const { area: _, ...rect } = best!;
  return rect;
}

/** Compass bearing in degrees (0 = north, 90 = east) or N/NE/E/SE/S/SW/W/NW. */
export function bearingOf(faces: string | number): number {
  if (typeof faces === 'number') return faces;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const i = dirs.indexOf(faces.toUpperCase());
  if (i < 0) throw new Error(`faces: expected a bearing or one of ${dirs.join('/')}, got "${faces}"`);
  return i * 45;
}

/** Bearing -> direction angle in game [x east, z south]. */
const bearingAngle = (deg: number) => {
  const b = (deg * Math.PI) / 180;
  return Math.atan2(-Math.cos(b), Math.sin(b));
};

const FRONTS = { '+x': 0, '+z': HALF_PI, '-x': Math.PI, '-z': -HALF_PI } as const;
export type Front = keyof typeof FRONTS;

/** Smallest absolute difference between two angles, radians. */
const angDiff = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export interface ModelShape {
  /** Vertices of the model's base (lowest slice), model [x, z]. */
  base: P[];
  /** Full bounding box of the model (what the game's loader measures). */
  min: [number, number, number];
  max: [number, number, number];
}

export interface FitOptions {
  /** Real outline from OSM, game local metres. */
  outline: P[];
  model: ModelShape;
  /** Where the model's front should look (compass). Without it the smallest turn wins. */
  faces?: string | number;
  /** Which side of the model is its front, in model axes. Default '+z' (the preview's south view). */
  front?: Front;
  /** Rectangles closer to square than this ratio may also fit turned by a quarter. */
  squareRatio?: number;
}

export interface Fit {
  /** Anchor (the model's bounding-box centre) in game local metres. */
  x: number;
  z: number;
  /** three.js yaw, radians. The manifest's `rotation` is -yaw in degrees. */
  yaw: number;
  /** Horizontal scale along model x / z. */
  sx: number;
  sz: number;
  model: Rect;
  osm: Rect;
  /** Quarter turns chosen (0..3) and whether the model's base is axis aligned (per-axis scaling). */
  quarter: number;
  axisAligned: boolean;
}

/** Where the game puts a model point: at + R(yaw) · S · (p - bbox centre). Mirrors landmarks.tsx. */
export function placePoint(fit: Pick<Fit, 'x' | 'z' | 'yaw' | 'sx' | 'sz'>, model: ModelShape, p: P): P {
  const mx = (p[0] - (model.min[0] + model.max[0]) / 2) * fit.sx;
  const mz = (p[1] - (model.min[2] + model.max[2]) / 2) * fit.sz;
  const c = Math.cos(fit.yaw);
  const s = Math.sin(fit.yaw);
  return [fit.x + mx * c + mz * s, fit.z - mx * s + mz * c];
}

export function fit(opts: FitOptions): Fit {
  const { outline, model } = opts;
  const om = minAreaRect(model.base);
  const oo = minAreaRect(outline);
  const square = opts.squareRatio ?? 1.1;
  // Long side onto long side unless one of them is about square.
  const longM = om.w / om.d;
  const longO = oo.w / oo.d;
  const clear = Math.max(longM, 1 / longM) > square && Math.max(longO, 1 / longO) > square;
  const quarters = clear ? (longM > 1 === longO > 1 ? [0, 2] : [1, 3]) : [0, 1, 2, 3];
  const front = FRONTS[opts.front ?? '+z'];
  if (front === undefined) throw new Error(`front: expected one of ${Object.keys(FRONTS).join(' ')}`);
  const want = opts.faces === undefined ? undefined : bearingAngle(bearingOf(opts.faces));
  // Per-axis scale only when the model's base is axis aligned: otherwise it would shear.
  const axisAligned = om.angle < (2 * Math.PI) / 180 || om.angle > HALF_PI - (2 * Math.PI) / 180;
  const solve = (quarter: number): Fit => {
    const yaw = wrap(om.angle - oo.angle + quarter * HALF_PI);
    let sx: number;
    let sz: number;
    if (axisAligned) {
      // Model x runs along its rect's `w` side (angle ≈ 0) or `d` side (angle ≈ π/2).
      const mxLen = om.angle < 1 ? om.w : om.d;
      const mzLen = om.angle < 1 ? om.d : om.w;
      const even = quarter % 2 === 0;
      // An even quarter puts the model rect's `w` along the OSM rect's `w`.
      const xOnW = om.angle < 1 ? even : !even;
      sx = (xOnW ? oo.w : oo.d) / mxLen;
      sz = (xOnW ? oo.d : oo.w) / mzLen;
    } else {
      sx = sz = Math.sqrt((oo.w * oo.d) / (om.w * om.d));
    }
    // Move the model's rect centre onto the OSM one.
    const at = placePoint({ x: 0, z: 0, yaw, sx, sz }, model, [om.cx, om.cz]);
    return { x: oo.cx - at[0], z: oo.cz - at[1], yaw, sx, sz, model: om, osm: oo, quarter, axisAligned };
  };
  // Pick the turn: best overlap first (a triangle or an L fits only one way round); among
  // turns that fit about equally well (squares, symmetric shapes), the one where the front
  // looks the way of `faces`, else the smallest turn. Same inputs, same pick.
  const hullM = convexHull(model.base);
  const hullO = convexHull(outline);
  const cell = Math.max(oo.w, oo.d) / 150;
  const scored = quarters.map((q) => {
    const f = solve(q);
    return { f, iou: overlap(hullM.map((p) => placePoint(f, model, p)), hullO, cell) };
  });
  const top = Math.max(...scored.map((s) => s.iou));
  const close = scored.filter((s) => s.iou >= top - 0.01);
  const key = (f: Fit) => (want === undefined ? Math.abs(f.yaw) : angDiff(front - f.yaw, want));
  close.sort((a, b) => key(a.f) - key(b.f) || a.f.quarter - b.f.quarter);
  return close[0].f;
}

/** Area overlap (intersection over union) of two outlines' convex hulls, rasterised. */
export function overlap(a: P[], b: P[], cell = 0.5): number {
  const ha = convexHull(a);
  const hb = convexHull(b);
  const inside = (h: P[], x: number, z: number) => {
    for (let i = 0; i < h.length; i++) {
      const p = h[i];
      const q = h[(i + 1) % h.length];
      if ((q[0] - p[0]) * (z - p[1]) - (q[1] - p[1]) * (x - p[0]) < 0) return false;
    }
    return true;
  };
  const all = [...ha, ...hb];
  const x0 = Math.min(...all.map((p) => p[0]));
  const x1 = Math.max(...all.map((p) => p[0]));
  const z0 = Math.min(...all.map((p) => p[1]));
  const z1 = Math.max(...all.map((p) => p[1]));
  let both = 0;
  let any = 0;
  for (let x = x0 + cell / 2; x < x1; x += cell) {
    for (let z = z0 + cell / 2; z < z1; z += cell) {
      const ia = inside(ha, x, z);
      const ib = inside(hb, x, z);
      if (ia && ib) both++;
      if (ia || ib) any++;
    }
  }
  return any ? both / any : 0;
}

export interface Tilt {
  /** Degrees about x then z (three.js Euler 'XYZ' with y = 0). */
  x: number;
  z: number;
}

/**
 * Turn [x, y, z] positions by a tilt, exactly as three.js does for `rotation.set(x°, 0, z°)`
 * (order XYZ: v' = Rx · Rz · v).
 */
export function applyTilt(pos: Float64Array, t: Tilt): Float64Array {
  const bx = (t.x * Math.PI) / 180;
  const gz = (t.z * Math.PI) / 180;
  const cb = Math.cos(bx);
  const sb = Math.sin(bx);
  const cg = Math.cos(gz);
  const sg = Math.sin(gz);
  const out = new Float64Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    const z = pos[i + 2];
    const x1 = x * cg - y * sg;
    const y1 = x * sg + y * cg;
    out[i] = x1;
    out[i + 1] = y1 * cb - z * sb;
    out[i + 2] = y1 * sb + z * cb;
  }
  return out;
}

/**
 * Tilt that levels a model whose base isn't flat (common in downloaded models): fit a plane
 * through the lowest point near each corner of its base outline. Undefined when already level.
 */
export function levelOf(pos: Float64Array, minDeg = 0.2): Tilt | undefined {
  let y0 = Infinity;
  let y1 = -Infinity;
  let ext = 0;
  for (let i = 0; i < pos.length; i += 3) {
    y0 = Math.min(y0, pos[i + 1]);
    y1 = Math.max(y1, pos[i + 1]);
    ext = Math.max(ext, Math.abs(pos[i]), Math.abs(pos[i + 2]));
  }
  const cut = y0 + 0.15 * (y1 - y0);
  const low: P[] = [];
  for (let i = 0; i < pos.length; i += 3) if (pos[i + 1] <= cut) low.push([pos[i], pos[i + 2]]);
  const hull = convexHull(low);
  if (hull.length < 3) return undefined;
  const r = 0.03 * ext;
  const pts = hull.map(([hx, hz]) => {
    let y = Infinity;
    for (let i = 0; i < pos.length; i += 3)
      if (pos[i + 1] <= cut && Math.abs(pos[i] - hx) < r && Math.abs(pos[i + 2] - hz) < r) y = Math.min(y, pos[i + 1]);
    return [hx, y, hz];
  });
  // Least squares y = a·x + b·z + c (normal equations, Cramer's rule).
  let sxx = 0, sxz = 0, szz = 0, sx = 0, sz = 0, sxy = 0, szy = 0, sy = 0;
  for (const [x, y, z] of pts) {
    sxx += x * x; sxz += x * z; szz += z * z; sx += x; sz += z; sxy += x * y; szy += z * y; sy += y;
  }
  const n = pts.length;
  const det3 = (m: number[]) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const A = [sxx, sxz, sx, sxz, szz, sz, sx, sz, n];
  const D = det3(A);
  if (Math.abs(D) < 1e-9) return undefined;
  const a = det3([sxy, sxz, sx, szy, szz, sz, sy, sz, n]) / D;
  const b = det3([sxx, sxy, sx, sxz, szy, sz, sx, sy, n]) / D;
  // Rz by γ lifts +x by sin γ: γ = -atan(a) cancels the x slope; Rx by β lowers +z by sin β: β = atan(b).
  const t = { x: (Math.atan(b) * 180) / Math.PI, z: (-Math.atan(a) * 180) / Math.PI };
  return Math.hypot(t.x, t.z) < minDeg ? undefined : t;
}

/** Corners of a rectangle grown by `margin` on every side, counter-clockwise. */
export function rectCorners(r: Rect, margin = 0): P[] {
  const ux = Math.cos(r.angle);
  const uz = Math.sin(r.angle);
  const hw = r.w / 2 + margin;
  const hd = r.d / 2 + margin;
  return [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ].map(([u, v]) => [r.cx + u * ux - v * uz, r.cz + u * uz + v * ux] as P);
}
