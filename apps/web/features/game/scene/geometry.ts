import earcut from 'earcut';
import { BufferAttribute, BufferGeometry, Color } from 'three';
import { hash01, offsetPolyline, roadSidewalk, type Area, type Building, type Road, type Vec2 } from '@groundtruth/osm';
import { facadeUniforms } from './facades';

/* ------------------------------------------------------------------ */
/* Buildings                                                           */
/* ------------------------------------------------------------------ */

/** Facade style ids (facade2.x). Roof faces use 10 (pitched tiles) and 11 (flat roof). */
export const FACADE = { blank: 0, punched: 1, curtain: 2, ribbon: 3, industrial: 4, pitchedRoof: 10, flatRoof: 11 } as const;
/** Wall material ids (facade2.z). */
export const WALL = { plaster: 0, brick: 1, concrete: 2, stone: 3, metal: 4 } as const;

type Swatch = [colour: string, material: number];

const BRICK: Swatch[] = [
  ['#8a4a36', WALL.brick], // London red brick
  ['#9b5a43', WALL.brick],
  ['#a88a63', WALL.brick], // London yellow stock
  ['#6e4636', WALL.brick], // brownstone
  ['#7d3f31', WALL.brick],
];
const PLASTER: Swatch[] = [
  ['#e8e2d6', WALL.plaster],
  ['#efe9dd', WALL.plaster],
  ['#ddd2bf', WALL.plaster],
  ['#d9c9ad', WALL.plaster],
  ['#c9c2b6', WALL.plaster],
  ['#e3d5c3', WALL.plaster],
];
const STONE: Swatch[] = [
  ['#cfc5ae', WALL.stone], // limestone / Portland stone
  ['#d8cfbb', WALL.stone],
  ['#bdb29a', WALL.stone],
];
const CONCRETE: Swatch[] = [
  ['#a7a49d', WALL.concrete],
  ['#959390', WALL.concrete],
  ['#b8b4ab', WALL.concrete],
  ['#8a8884', WALL.concrete],
];
const METAL: Swatch[] = [
  ['#8d949a', WALL.metal],
  ['#9da39a', WALL.metal],
  ['#7d8a95', WALL.metal],
  ['#a3a39c', WALL.metal],
];

const PITCHED_ROOF = ['#9c5a3c', '#8a4b33', '#4f565c', '#5c5f63', '#6e4a3a', '#7a7672', '#a0634a'];
const FLAT_ROOF = ['#6d6b67', '#7b7873', '#5d5c5a', '#8a857c', '#74716b', '#6b7d55'];

const pickOf = <T,>(xs: T[], h: number) => xs[Math.min(xs.length - 1, Math.floor(h * xs.length))]!;

interface Look {
  style: number;
  swatch: Swatch;
  /** Window density 0..1. */
  density: number;
  /** Ground floor shopfronts. */
  shop: boolean;
}

/** Deterministic facade look for a building. */
function lookFor(b: Building, footprint: number): Look {
  const h = (salt: number) => hash01(b.id, salt);
  const tall = b.height >= 28;
  const mid = b.height >= 10;
  let style: number = FACADE.punched;
  let pool: Swatch[];
  let density = 1;
  switch (b.kind) {
    case 'house':
      pool = h(20) < 0.55 ? BRICK : PLASTER;
      density = 0.8;
      break;
    case 'small':
      style = FACADE.blank;
      pool = h(20) < 0.5 ? CONCRETE : BRICK;
      break;
    case 'industrial':
      style = FACADE.industrial;
      pool = h(20) < 0.6 ? METAL : CONCRETE;
      break;
    case 'civic':
    case 'religious':
      pool = h(20) < 0.7 ? STONE : BRICK;
      density = 0.85;
      break;
    case 'commercial':
      if (tall) {
        style = h(21) < 0.6 ? FACADE.curtain : h(21) < 0.85 ? FACADE.ribbon : FACADE.punched;
        pool = h(20) < 0.5 ? CONCRETE : STONE;
      } else {
        style = h(21) < 0.3 ? FACADE.ribbon : FACADE.punched;
        pool = h(20) < 0.35 ? STONE : h(20) < 0.7 ? BRICK : h(20) < 0.85 ? PLASTER : CONCRETE;
      }
      break;
    default: {
      if (tall) {
        style = h(21) < 0.45 ? FACADE.curtain : h(21) < 0.7 ? FACADE.ribbon : FACADE.punched;
        pool = h(20) < 0.5 ? CONCRETE : STONE;
      } else {
        const r = h(20);
        pool = r < 0.42 ? BRICK : r < 0.7 ? PLASTER : r < 0.85 ? STONE : CONCRETE;
        if (mid && h(21) < 0.12) style = FACADE.ribbon;
      }
    }
  }
  const swatch: Swatch = b.colour ? [b.colour, WALL.plaster] : pickOf(pool, h(22));
  const shop =
    style !== FACADE.blank &&
    style !== FACADE.industrial &&
    b.minHeight < 1 &&
    b.height >= 8 &&
    footprint > 80 &&
    (b.kind === 'commercial' || b.kind === 'other' || b.kind === 'residential') &&
    h(23) < (b.kind === 'commercial' ? 0.75 : 0.5);
  return { style, swatch, density, shop };
}

/** Oriented bounding rectangle of a ring: centre, unit long axis, half length, half width. */
export function orientedRect(ring: Vec2[]) {
  let best = { area: Infinity, c: [0, 0] as Vec2, ax: [1, 0] as Vec2, L: 0, W: 0 };
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.5) continue;
    const ux = (b[0] - a[0]) / len;
    const uz = (b[1] - a[1]) / len;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of ring) {
      const u = p[0] * ux + p[1] * uz;
      const v = -p[0] * uz + p[1] * ux;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < best.area) {
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      const c: Vec2 = [cu * ux - cv * uz, cu * uz + cv * ux];
      let L = (maxU - minU) / 2;
      let W = (maxV - minV) / 2;
      let ax: Vec2 = [ux, uz];
      if (W > L) {
        [L, W] = [W, L];
        ax = [-uz, ux];
      }
      best = { area, c, ax, L, W };
    }
  }
  return best;
}

function ringArea(ring: Vec2[]) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j]![0] * ring[i]![1] - ring[i]![0] * ring[j]![1];
  return Math.abs(s / 2);
}

export interface RoofShape {
  kind: 'flat' | 'gable' | 'hip';
  /** Height of the parapet above the roof surface (flat roofs). */
  parapet: number;
  /** Ridge height above the eaves (pitched roofs). */
  rise: number;
  rect: ReturnType<typeof orientedRect>;
}

/** Roof decision shared by the mesh builder and the rooftop props. */
export function roofShape(b: Building): RoofShape {
  const footprint = ringArea(b.outer);
  const rect = orientedRect(b.outer);
  const rectangular = rect.area > 0 && footprint / rect.area > 0.82;
  const houseLike =
    b.kind === 'house' ||
    b.kind === 'small' ||
    ((b.kind === 'residential' || b.kind === 'other' || b.kind === 'religious') && b.height <= 13);
  const chance = b.kind === 'house' ? 0.95 : b.kind === 'small' ? 0.55 : b.kind === 'religious' ? 0.8 : 0.5;
  if (
    houseLike &&
    rectangular &&
    b.holes.length === 0 &&
    b.outer.length <= 8 &&
    footprint < 380 &&
    rect.W > 1.5 &&
    b.minHeight < 1 &&
    hash01(b.id, 30) < chance
  ) {
    const rise = Math.min(rect.W * 0.72, 4.8);
    const kind = rect.L - rect.W < 1.5 || hash01(b.id, 31) < 0.35 ? 'hip' : 'gable';
    return { kind, parapet: 0, rise, rect };
  }
  const parapet = b.height >= 6 && footprint > 60 && b.kind !== 'small' ? 0.6 + hash01(b.id, 32) * 0.6 : 0;
  return { kind: 'flat', parapet, rise: 0, rect };
}

export interface BuildingMeshData {
  geometry: BufferGeometry;
  /** Compact walls+roof mesh for the physics collider. */
  colliderVertices: Float32Array;
  colliderIndices: Uint32Array;
}

/** Inset a closed CCW ring towards its interior by `d` metres (mitred, clamped). */
function insetRing(ring: Vec2[], d: number): Vec2[] {
  const n = ring.length;
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const p = ring[(i + n - 1) % n]!;
    const c = ring[i]!;
    const q = ring[(i + 1) % n]!;
    const l1 = Math.hypot(c[0] - p[0], c[1] - p[1]) || 1;
    const l2 = Math.hypot(q[0] - c[0], q[1] - c[1]) || 1;
    // Inward = left of travel = (dz, -dx).
    const n1: Vec2 = [(c[1] - p[1]) / l1, -(c[0] - p[0]) / l1];
    const n2: Vec2 = [(q[1] - c[1]) / l2, -(q[0] - c[0]) / l2];
    let mx = n1[0] + n2[0];
    let mz = n1[1] + n2[1];
    const ml = Math.hypot(mx, mz) || 1;
    mx /= ml;
    mz /= ml;
    const scale = 1 / Math.max(0.4, mx * n2[0] + mz * n2[1]);
    out.push([c[0] + mx * d * scale, c[1] + mz * d * scale]);
  }
  return out;
}

class BuildingMesh {
  /** Ground height under the current building (terrain), added to every vertex. */
  base = 0;
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  fac: number[] = [];
  fac2: number[] = [];

  vertex(x: number, y: number, z: number, n: [number, number, number], c: Color, f: [number, number, number, number], f2: [number, number, number, number]) {
    this.pos.push(x, y + this.base, z);
    this.nrm.push(n[0], n[1], n[2]);
    this.col.push(c.r, c.g, c.b);
    this.fac.push(f[0], f[1], f[2], f[3]);
    this.fac2.push(f2[0], f2[1], f2[2], f2[3]);
  }

  /** Vertical wall a->b; outward normal is right of travel. */
  wall(a: Vec2, b: Vec2, y0: number, y1: number, u: number, c: Color, density: number, seed: number, f2: [number, number, number, number]) {
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 0.01 || y1 - y0 < 0.01) return len;
    const n: [number, number, number] = [-dz / len, 0, dx / len];
    const dens = len < 2.5 ? 0 : density;
    const v = (p: Vec2, y: number, uu: number) => this.vertex(p[0], y, p[1], n, c, [uu, y, dens, seed], f2);
    v(a, y0, u);
    v(b, y0, u + len);
    v(b, y1, u + len);
    v(a, y0, u);
    v(b, y1, u + len);
    v(a, y1, u);
    return len;
  }

  /** Triangle with a flat normal, flipped to face `hint`. `uAxis` gives the pattern's u coordinate. */
  tri(
    p: [number, number, number][],
    hint: [number, number, number],
    c: Color,
    density: number,
    seed: number,
    f2: [number, number, number, number],
    uAxis: Vec2,
  ) {
    const a = p[0]!;
    let b = p[1]!;
    let d = p[2]!;
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let nx = e1[1]! * e2[2]! - e1[2]! * e2[1]!;
    let ny = e1[2]! * e2[0]! - e1[0]! * e2[2]!;
    let nz = e1[0]! * e2[1]! - e1[1]! * e2[0]!;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    if (nx * hint[0] + ny * hint[1] + nz * hint[2] < 0) {
      [b, d] = [d, b];
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    for (const q of [a, b, d]) {
      this.vertex(q[0], q[1], q[2], [nx, ny, nz], c, [q[0] * uAxis[0] + q[2] * uAxis[1], q[1], density, seed], f2);
    }
  }
}

/**
 * A band standing out of the facade all round the building (cornice, string course, plinth):
 * front face from y to y + h, pushed `out` m out, closed top and bottom. Drawn with the plain wall
 * of the building's material (facade style blank), so it reads as stone / render, with real
 * shadows under it.
 */
function band(m: BuildingMesh, ring: Vec2[], y: number, h: number, out: number, c: Color, seed: number, f2: [number, number, number, number]) {
  const o = insetRing(ring, -out);
  let u = 0;
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    u += m.wall(o[i]!, o[j]!, y, y + h, u, c, 0, seed, f2);
    const P = (p: Vec2, yy: number): [number, number, number] => [p[0], yy, p[1]];
    // Underside (looks down: a dark shadow line from below) and top (looks up).
    m.tri([P(ring[i]!, y), P(ring[j]!, y), P(o[j]!, y)], [0, -1, 0], c, 0, seed, f2, [1, 0]);
    m.tri([P(ring[i]!, y), P(o[j]!, y), P(o[i]!, y)], [0, -1, 0], c, 0, seed, f2, [1, 0]);
    m.tri([P(ring[i]!, y + h), P(ring[j]!, y + h), P(o[j]!, y + h)], [0, 1, 0], c, 0, seed, f2, [1, 0]);
    m.tri([P(ring[i]!, y + h), P(o[j]!, y + h), P(o[i]!, y + h)], [0, 1, 0], c, 0, seed, f2, [1, 0]);
  }
}

/**
 * One merged mesh for all buildings. Attributes: position, normal, color,
 * `facade` = (u along the wall in metres, height in metres, window density, seed) and
 * `facade2` = (style, wall top height, wall material, shopfront flag); see createBuildingMaterial.
 */
/**
 * `baseOf` gives each building's ground height (terrain): it sits on the lowest ground under its
 * footprint, so on slopes it cuts into the hill instead of floating.
 */
/** Detail bands only on ordinary buildings (not tiny sheds or skyscrapers). */
const H_OK = (b: Building) => b.height > 3.5 && b.height < 120;

export function buildBuildings(
  buildings: Building[],
  baseOf?: (b: Building) => number,
  /** Real facade colour (from street-level photos), overriding the made-up one. */
  colourOf?: (b: Building) => { colour: string; brick: boolean } | undefined,
): BuildingMeshData {
  const m = new BuildingMesh();
  const cPos: number[] = [];
  const cIdx: number[] = [];
  const c = new Color();
  const roofC = new Color();

  for (const b of buildings) {
    const footprint = ringArea(b.outer);
    const look = lookFor(b, footprint);
    const photo = b.colour ? undefined : colourOf?.(b);
    if (photo) {
      // Keep the facade's texture unless the photo says brick (or it was brick and the photo doesn't).
      const material = photo.brick ? WALL.brick : look.swatch[1] === WALL.brick ? WALL.plaster : look.swatch[1];
      look.swatch = [photo.colour, material];
    }
    const roof = roofShape(b);
    const seed = hash01(b.id, 13);
    m.base = baseOf ? baseOf(b) : 0;
    c.set(look.swatch[0]);
    // Small per-building tone jitter so neighbours in the same swatch differ.
    if (!photo) c.multiplyScalar(0.92 + hash01(b.id, 14) * 0.14);
    const y0 = b.minHeight;
    const y1 = b.height;
    const top = y1 + roof.parapet;
    const f2: [number, number, number, number] = [look.style, top, look.swatch[1], look.shop ? 1 : 0];

    // Walls (outer to parapet top; courtyards to the roof).
    for (const [ri, ring] of [b.outer, ...b.holes].entries()) {
      let u = 0;
      for (let i = 0; i < ring.length; i++) {
        u += m.wall(ring[i]!, ring[(i + 1) % ring.length]!, y0, ri === 0 ? top : y1, u, c, look.density, seed, f2);
      }
    }

    // Facade depth (near cells only: this mesh is built for them): a stepped cornice at the roofline,
    // a plinth at street level, string courses at the floor lines of procedural facades (photo
    // facade kits have their own in the photo), a ledge over shopfronts.
    if (look.style !== FACADE.curtain && y0 < 0.5 && H_OK(b) && b.outer.length <= 40) {
      const plain: [number, number, number, number] = [FACADE.blank, top, look.swatch[1], 0];
      const trim = c.clone().multiplyScalar(1.12);
      const dark = c.clone().multiplyScalar(0.72);
      if (roof.kind === 'flat' && y1 > 6) {
        band(m, b.outer, top - 0.62, 0.26, 0.16, trim, seed, plain);
        band(m, b.outer, top - 0.36, 0.36, 0.36, trim, seed, plain);
      }
      if (look.style !== FACADE.industrial) band(m, b.outer, 0, 0.55, 0.07, dark, seed, plain);
      const kit = facadeUniforms.uFacReady.value > 0.5 && look.style >= FACADE.punched && look.style <= FACADE.ribbon && look.swatch[1] < WALL.metal && y1 > 7.5 && y1 < 45;
      if (look.shop && y1 > 6) band(m, b.outer, 4.15, 0.18, 0.14, trim, seed, plain);
      if (!kit && look.style === FACADE.punched && look.density > 0 && y1 > 7 && y1 < 60) {
        const gf = look.shop ? 4.2 : 0;
        for (let k = 1; gf + k * 3.2 < y1 - 1.3 && k < 16; k++) band(m, b.outer, gf + k * 3.2 - 0.07, 0.12, 0.06, trim, seed, plain);
      }
    }

    const flat: number[] = [];
    const holeIdx: number[] = [];
    for (const p of b.outer) flat.push(p[0], p[1]);
    for (const h of b.holes) {
      holeIdx.push(flat.length / 2);
      for (const p of h) flat.push(p[0], p[1]);
    }
    const tris = earcut(flat, holeIdx);

    if (roof.kind === 'flat') {
      roofC.set(pickOf(FLAT_ROOF, hash01(b.id, 33)));
      const rf2: [number, number, number, number] = [FACADE.flatRoof, top, 0, 0];
      for (let t = 0; t < tris.length; t += 3) {
        const pts = [tris[t]!, tris[t + 1]!, tris[t + 2]!].map((i) => [flat[i * 2]!, y1, flat[i * 2 + 1]!] as [number, number, number]);
        m.tri(pts, [0, 1, 0], roofC, -1, seed, rf2, [1, 0]);
      }
      if (roof.parapet > 0) {
        // Inner face of the parapet + its cap.
        const inner = insetRing(b.outer, 0.3);
        const rev = [...inner].reverse();
        let u = 0;
        for (let i = 0; i < rev.length; i++) {
          u += m.wall(rev[i]!, rev[(i + 1) % rev.length]!, y1, top, u, c, 0, seed, [FACADE.blank, top + 10, look.swatch[1], 0]);
        }
        const capC = c.clone().multiplyScalar(0.9);
        for (let i = 0; i < b.outer.length; i++) {
          const o0 = b.outer[i]!;
          const o1 = b.outer[(i + 1) % b.outer.length]!;
          const i0 = inner[i]!;
          const i1 = inner[(i + 1) % inner.length]!;
          const cf2: [number, number, number, number] = [FACADE.blank, top + 10, WALL.concrete, 0];
          m.tri([[o0[0], top, o0[1]], [o1[0], top, o1[1]], [i1[0], top, i1[1]]], [0, 1, 0], capC, 0, seed, cf2, [1, 0]);
          m.tri([[o0[0], top, o0[1]], [i1[0], top, i1[1]], [i0[0], top, i0[1]]], [0, 1, 0], capC, 0, seed, cf2, [1, 0]);
        }
      }
    } else {
      // Pitched roof over the oriented rectangle, with eaves overhang.
      const { c: rc, ax, L, W } = roof.rect;
      const bx: Vec2 = [-ax[1], ax[0]];
      const rise = roof.rise;
      const k = rise / W;
      const over = 0.35;
      const Lr = L + over;
      const Wr = W + over;
      const ye = y1 - over * k;
      const ridgeY = y1 + rise;
      const P = (la: number, wb: number, y: number): [number, number, number] => [
        rc[0] + ax[0] * la + bx[0] * wb,
        y,
        rc[1] + ax[1] * la + bx[1] * wb,
      ];
      roofC.set(pickOf(PITCHED_ROOF, hash01(b.id, 34)));
      roofC.multiplyScalar(0.9 + hash01(b.id, 35) * 0.15);
      const rf2: [number, number, number, number] = [FACADE.pitchedRoof, top, 0, 0];
      const up = (s: number): [number, number, number] => [bx[0] * s, 1, bx[1] * s];
      if (roof.kind === 'gable') {
        for (const s of [-1, 1]) {
          m.tri([P(-Lr, s * Wr, ye), P(Lr, s * Wr, ye), P(Lr, 0, ridgeY)], up(s), roofC, -1, seed, rf2, ax);
          m.tri([P(-Lr, s * Wr, ye), P(Lr, 0, ridgeY), P(-Lr, 0, ridgeY)], up(s), roofC, -1, seed, rf2, ax);
          // Gable end wall.
          m.tri(
            [P(s * L, -W, y1), P(s * L, W, y1), P(s * L, 0, ridgeY)],
            [ax[0] * s, 0, ax[1] * s],
            c,
            0,
            seed,
            [FACADE.blank, ridgeY + 10, look.swatch[1], 0],
            bx,
          );
        }
      } else {
        const r = Math.max(0, L - W);
        for (const s of [-1, 1]) {
          // Long sides (trapezoids).
          m.tri([P(-Lr, s * Wr, ye), P(Lr, s * Wr, ye), P(r, 0, ridgeY)], up(s), roofC, -1, seed, rf2, ax);
          m.tri([P(-Lr, s * Wr, ye), P(r, 0, ridgeY), P(-r, 0, ridgeY)], up(s), roofC, -1, seed, rf2, ax);
          // Hip ends.
          m.tri(
            [P(s * Lr, -Wr, ye), P(s * Lr, Wr, ye), P(s * r, 0, ridgeY)],
            [ax[0] * s, 1, ax[1] * s],
            roofC,
            -1,
            seed,
            rf2,
            bx,
          );
        }
      }
    }

    // Collider: only for buildings that reach the ground (you can drive under overhangs).
    if (y0 < 2) {
      const base = cPos.length / 3;
      const n = flat.length / 2;
      for (let i = 0; i < n; i++) cPos.push(flat[i * 2]!, m.base, flat[i * 2 + 1]!);
      for (let i = 0; i < n; i++) cPos.push(flat[i * 2]!, y1 + m.base, flat[i * 2 + 1]!);
      const rings = [0, ...holeIdx, n];
      for (let r = 0; r < rings.length - 1; r++) {
        const s = rings[r]!;
        const e = rings[r + 1]!;
        for (let i = s; i < e; i++) {
          const j = i + 1 < e ? i + 1 : s;
          cIdx.push(base + i, base + j, base + n + j, base + i, base + n + j, base + n + i);
        }
      }
      for (const i of tris) cIdx.push(base + n + i);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(m.pos), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(m.nrm), 3));
  geometry.setAttribute('color', new BufferAttribute(new Float32Array(m.col), 3));
  geometry.setAttribute('facade', new BufferAttribute(new Float32Array(m.fac), 4));
  geometry.setAttribute('facade2', new BufferAttribute(new Float32Array(m.fac2), 4));
  geometry.computeBoundingSphere();
  return { geometry, colliderVertices: new Float32Array(cPos), colliderIndices: new Uint32Array(cIdx) };
}

/* ------------------------------------------------------------------ */
/* Roads                                                               */
/* ------------------------------------------------------------------ */

/** Surface codes for the road material. */
export const SURFACE = { asphalt: 0, sidewalk: 1, path: 2, rail: 3, dirt: 4, plain: 5 } as const;


/**
 * Ribbon geometry along polylines. Attribute `lane` = (across in metres from centre,
 * along in metres, half width, code) where code = surface + 10 * lanes + 100 * oneway.
 */
/** "No junction nearby" value of the per-vertex `clear` distance. */
const JUNCTION_CLEAR = 1e4;

export class Ribbons {
  pos: number[] = [];
  lane: number[] = [];
  /** Per vertex: distance (m) along the road to the nearest junction end (large if none). */
  clear: number[] = [];
  private fadeAt: (v: number) => number = () => JUNCTION_CLEAR;

  /**
   * `junctionEnds`: whether the start / end of the polyline is a junction. `elev`: height per point
   * (flyover decks), else 0.
   */
  ribbon(points: Vec2[], halfWidth: number, code: number, endCaps: boolean, junctionEnds: [boolean, boolean] = [false, false], elev?: number[]) {
    const left = offsetPolyline(points, -halfWidth);
    const right = offsetPolyline(points, halfWidth);
    let total = 0;
    for (let i = 0; i < points.length - 1; i++) total += Math.hypot(points[i + 1]![0] - points[i]![0], points[i + 1]![1] - points[i]![1]);
    this.fadeAt = (v) => Math.min(junctionEnds[0] ? v : JUNCTION_CLEAR, junctionEnds[1] ? total - v : JUNCTION_CLEAR);
    let along = 0;
    for (let i = 0; i < points.length - 1; i++) {
      const segLen = Math.hypot(points[i + 1]![0] - points[i]![0], points[i + 1]![1] - points[i]![1]);
      const l0 = left[i]!;
      const r0 = right[i]!;
      const l1 = left[i + 1]!;
      const r1 = right[i + 1]!;
      const v0 = along;
      const v1 = along + segLen;
      const y0 = elev?.[i] ?? 0;
      const y1 = elev?.[i + 1] ?? 0;
      this.tri(l0, r0, r1, [-halfWidth, v0], [halfWidth, v0], [halfWidth, v1], halfWidth, code, y0, y0, y1);
      this.tri(l0, r1, l1, [-halfWidth, v0], [halfWidth, v1], [-halfWidth, v1], halfWidth, code, y0, y1, y1);
      along = v1;
    }
    if (endCaps) {
      // Round ends fill the gaps where pieces meet. Same surface, but never with lane markings.
      const surface = code % 10;
      const cap = surface === SURFACE.asphalt ? code - surface + SURFACE.plain : code;
      this.fadeAt = () => 0;
      this.disc(points[0]!, halfWidth, cap, elev?.[0] ?? 0);
      this.disc(points[points.length - 1]!, halfWidth, cap, elev?.[points.length - 1] ?? 0);
    }
  }

  disc(c: Vec2, r: number, code: number, y = 0) {
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      const p0: Vec2 = [c[0] + Math.cos(a0) * r, c[1] + Math.sin(a0) * r];
      const p1: Vec2 = [c[0] + Math.cos(a1) * r, c[1] + Math.sin(a1) * r];
      this.tri(c, p0, p1, [0, 0], [0, 0], [0, 0], r, code, y, y, y);
    }
  }

  private tri(a: Vec2, b: Vec2, c: Vec2, ua: Vec2, ub: Vec2, uc: Vec2, hw: number, code: number, ya = 0, yb = 0, yc = 0) {
    // Make it face up.
    const cross = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
    const verts: [Vec2, Vec2, number][] = cross >= 0 ? [[a, ua, ya], [b, ub, yb], [c, uc, yc]] : [[a, ua, ya], [c, uc, yc], [b, ub, yb]];
    for (const [p, uv, y] of verts) {
      this.pos.push(p[0], y, p[1]);
      this.lane.push(uv[0], uv[1], hw, code);
      this.clear.push(this.fadeAt(uv[1]));
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    const normals = new Float32Array(this.pos.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    g.setAttribute('normal', new BufferAttribute(normals, 3));
    g.setAttribute('lane', new BufferAttribute(new Float32Array(this.lane), 4));
    g.setAttribute('clear', new BufferAttribute(new Float32Array(this.clear), 1));
    g.computeBoundingSphere();
    return g;
  }
}

export interface RoadMeshes {
  /** Sidewalks, paths, rail, tracks: drawn first. */
  under: BufferGeometry;
  /** Carriageways: drawn on top so junctions stay clean. */
  over: BufferGeometry;
}

/**
 * Which road ends are junctions: points where three or more carriageway pieces meet (an end counts
 * once, a road passing through counts twice). Map pieces aren't always split at junctions, hence both.
 */
export function junctionEnds(roads: Road[]): (r: Road) => [boolean, boolean] {
  const key = (p: Vec2) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
  const degree = new Map<string, number>();
  const add = (p: Vec2, n: number) => degree.set(key(p), (degree.get(key(p)) ?? 0) + n);
  for (const r of roads) {
    if (r.kind === 'path' || r.kind === 'rail' || r.kind === 'track') continue;
    r.points.forEach((p, i) => add(p, i === 0 || i === r.points.length - 1 ? 1 : 2));
  }
  return (r) => [(degree.get(key(r.points[0]!)) ?? 0) >= 3, (degree.get(key(r.points[r.points.length - 1]!)) ?? 0) >= 3];
}

/** Polyline with extra points so no segment is longer than `max` metres. */
function densify(points: Vec2[], max: number): Vec2[] {
  const out: Vec2[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / max);
    for (let k = 1; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    out.push(b);
  }
  return out;
}

/**
 * Road ribbons. With `maxSegment`, long straight pieces get extra points so the ribbon can follow
 * the terrain when draped (much cheaper than splitting the triangles afterwards).
 */
export function buildRoads(roads: Road[], maxSegment?: number, skip?: (r: Road) => boolean): RoadMeshes {
  const under = new Ribbons();
  const over = new Ribbons();
  const ends = junctionEnds(roads);
  for (const road of roads) {
    // Flyovers are drawn by scene/flyovers.tsx (raised decks), but still count for junctions.
    if (skip?.(road)) continue;
    const r = maxSegment ? { ...road, points: densify(road.points, maxSegment) } : road;
    const hw = r.width / 2;
    if (r.kind === 'path') {
      under.ribbon(r.points, hw, SURFACE.path, true);
      continue;
    }
    if (r.kind === 'rail') {
      under.ribbon(r.points, 1.6, SURFACE.rail, false);
      continue;
    }
    if (r.kind === 'track') {
      under.ribbon(r.points, hw, SURFACE.dirt, true);
      continue;
    }
    if (r.sidewalk) under.ribbon(r.points, hw + roadSidewalk(r), SURFACE.sidewalk, true);
    const lanes = Math.min(8, r.lanes);
    const code = SURFACE.asphalt + 10 * lanes + (r.oneway ? 100 : 0);
    over.ribbon(r.points, hw, code, true, ends(road));
  }
  return { under: under.geometry(), over: over.geometry() };
}

/* ------------------------------------------------------------------ */
/* Areas                                                               */
/* ------------------------------------------------------------------ */

export const AREA_COLOURS: Record<Area['kind'], string> = {
  residential: '#a7a89a',
  commercial: '#a9a49f',
  industrial: '#9d9a94',
  cemetery: '#7d9668',
  grass: '#86a660',
  park: '#78a052',
  forest: '#5d8546',
  sand: '#d9c99a',
  pitch: '#6fae5a',
  parking: '#7b7d80',
  plaza: '#c7beb0',
  water: '#4a86b0',
};

/** Flat polygons with vertex colours; water is returned separately (different material). */
export function buildAreas(areas: Area[]): { land: BufferGeometry; water: BufferGeometry } {
  const land: number[] = [];
  const landCol: number[] = [];
  const water: number[] = [];
  const c = new Color();
  for (const a of areas) {
    const flat: number[] = [];
    const holes: number[] = [];
    for (const p of a.outer) flat.push(p[0], p[1]);
    for (const h of a.holes) {
      holes.push(flat.length / 2);
      for (const p of h) flat.push(p[0], p[1]);
    }
    const tris = earcut(flat, holes);
    c.set(AREA_COLOURS[a.kind]);
    const jitter = 0.94 + hash01(a.id, 5) * 0.1;
    const target = a.kind === 'water' ? water : land;
    for (let t = 0; t < tris.length; t += 3) {
      let i0 = tris[t]!;
      let i1 = tris[t + 1]!;
      const i2 = tris[t + 2]!;
      const ax = flat[i1 * 2]! - flat[i0 * 2]!;
      const az = flat[i1 * 2 + 1]! - flat[i0 * 2 + 1]!;
      const bx = flat[i2 * 2]! - flat[i0 * 2]!;
      const bz = flat[i2 * 2 + 1]! - flat[i0 * 2 + 1]!;
      if (az * bx - ax * bz < 0) [i0, i1] = [i1, i0];
      for (const i of [i0, i1, i2]) {
        target.push(flat[i * 2]!, 0, flat[i * 2 + 1]!);
        if (target === land) landCol.push(c.r * jitter, c.g * jitter, c.b * jitter);
      }
    }
  }
  const mk = (p: number[], colours?: number[]) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(p), 3));
    const normals = new Float32Array(p.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    g.setAttribute('normal', new BufferAttribute(normals, 3));
    if (colours) g.setAttribute('color', new BufferAttribute(new Float32Array(colours), 3));
    return g;
  };
  return { land: mk(land, landCol), water: mk(water) };
}

/* ------------------------------------------------------------------ */
/* Far-away buildings (LOD)                                            */
/* ------------------------------------------------------------------ */

/** Drop outline vertices closer than `min` metres to the previous kept one (far away, detail is noise). */
function coarseRing(ring: Vec2[], min: number): Vec2[] {
  const out: Vec2[] = [];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) >= min) out.push(p);
  }
  const first = out[0];
  const last = out[out.length - 1];
  if (out.length > 3 && first && last && Math.hypot(first[0] - last[0], first[1] - last[1]) < min) out.pop();
  return out.length >= 3 ? out : ring;
}

/**
 * Cheap version of the city for distant blocks: each building is its (simplified) outline pushed up
 * to its height with a flat top, in its facade colour. No windows, roofs, parapets or colliders,
 * a fraction of the triangles and a much cheaper shader. Attributes: position, normal, color.
 */
export function buildLodBuildings(
  buildings: Building[],
  baseOf?: (b: Building) => number,
  colourOf?: (b: Building) => { colour: string; brick: boolean } | undefined,
): BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const c = new Color();
  const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number, shade: number) => {
    pos.push(x, y, z);
    nrm.push(nx, ny, nz);
    col.push(c.r * shade, c.g * shade, c.b * shade);
  };
  for (const b of buildings) {
    if (b.minHeight > 2) continue; // overhangs: invisible at this distance
    const footprint = ringArea(b.outer);
    const look = lookFor(b, footprint);
    const photo = b.colour ? undefined : colourOf?.(b);
    c.set(photo?.colour ?? look.swatch[0]);
    if (!photo) c.multiplyScalar(0.92 + hash01(b.id, 14) * 0.14);
    const base = baseOf ? baseOf(b) : 0;
    const top = base + b.height;
    const ring = coarseRing(b.outer, 4);
    // Walls: one quad per edge, facing out (rings are counter-clockwise seen from above).
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const d = ring[(i + 1) % ring.length]!;
      const len = Math.hypot(d[0] - a[0], d[1] - a[1]);
      if (len < 1e-3) continue;
      // Same outward normal and winding as the detailed walls.
      const nx = -(d[1] - a[1]) / len;
      const nz = (d[0] - a[0]) / len;
      // Windows read as a slightly darker facade from afar.
      const shade = 0.82;
      push(a[0], base, a[1], nx, 0, nz, shade);
      push(d[0], base, d[1], nx, 0, nz, shade);
      push(d[0], top, d[1], nx, 0, nz, shade);
      push(a[0], base, a[1], nx, 0, nz, shade);
      push(d[0], top, d[1], nx, 0, nz, shade);
      push(a[0], top, a[1], nx, 0, nz, shade);
    }
    // Flat top (earcut, facing up).
    const flat: number[] = [];
    for (const p of ring) flat.push(p[0], p[1]);
    const tris = earcut(flat);
    for (let t = 0; t < tris.length; t += 3) {
      let i0 = tris[t]!;
      let i1 = tris[t + 1]!;
      const i2 = tris[t + 2]!;
      const ax = flat[i1 * 2]! - flat[i0 * 2]!;
      const az = flat[i1 * 2 + 1]! - flat[i0 * 2 + 1]!;
      const bx = flat[i2 * 2]! - flat[i0 * 2]!;
      const bz = flat[i2 * 2 + 1]! - flat[i0 * 2 + 1]!;
      if (az * bx - ax * bz < 0) [i0, i1] = [i1, i0];
      for (const i of [i0, i1, i2]) push(flat[i * 2]!, top, flat[i * 2 + 1]!, 0, 1, 0, 0.75);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  g.computeBoundingSphere();
  return g;
}
