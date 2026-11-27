import earcut from 'earcut';
import { BufferAttribute, BufferGeometry, Color, MeshStandardMaterial, Vector3 } from 'three';
import type { DetailedBuilding, Vec2 } from '@groundtruth/osm';
import { orientedRect } from './geometry';
import { attachTextures, TEX, TEX_BUMP_GLSL, TEX_GLSL } from './textures';
import { groundY } from '../terrain';

/** Roughness / metalness per OSM material: marble is polished, gold is metal, copper has patina. */
const SURFACE: Record<string, [rough: number, metal: number]> = {
  marble: [0.3, 0],
  glass: [0.08, 0.5],
  metal: [0.35, 0.85],
  steel: [0.35, 0.85],
  zinc: [0.45, 0.7],
  lead: [0.5, 0.6],
  copper: [0.55, 0.35],
  gold: [0.22, 1],
  tile: [0.75, 0],
  tiles: [0.75, 0],
  roof_tiles: [0.75, 0],
  slate: [0.6, 0],
};
const surfaceOf = (m: string): [number, number] => SURFACE[m] ?? [0.85, 0];

/** Which photo texture a wall/roof uses (-1 = none: glass, gold, copper keep their flat shiny look). */
function layerFor(material: string, colour: string, roof: boolean): number {
  const m = material.toLowerCase();
  if (['glass', 'gold', 'copper', 'metal', 'steel', 'zinc', 'lead'].includes(m)) return m === 'metal' || m === 'steel' ? (roof ? -1 : TEX.metal_cladding) : -1;
  if (m === 'marble') return TEX.marble;
  if (['stone', 'sandstone', 'limestone', 'granite'].includes(m)) return TEX.stone_blocks;
  if (m === 'brick') return reddish(colour) ? TEX.brick_red : TEX.brick_yellow;
  if (m === 'concrete') return TEX.concrete;
  if (m === 'wood' || m === 'timber_framing') return TEX.wood;
  if (roof) {
    if (m === 'slate') return TEX.roof_slate;
    if (m.includes('tile')) return TEX.roof_terracotta;
    return reddish(colour) ? TEX.roof_terracotta : warmth(colour) < 0.9 ? TEX.roof_slate : TEX.roof_flat;
  }
  return reddish(colour) ? TEX.brick_red : TEX.plaster_white;
}
const rgb = (hex: string) => new Color(hex);
const reddish = (hex: string) => {
  const c = rgb(hex);
  return c.r > c.g * 1.22 && c.r > c.b * 1.35;
};
const warmth = (hex: string) => {
  const c = rgb(hex);
  return c.r / Math.max(0.01, c.b);
};

class Builder {
  pos: number[] = [];
  col: number[] = [];
  surf: number[] = [];
  private c = new Color();

  /** Texture layer for the triangles being added (-1 = untextured). */
  layer = -1;
  /** Ground height (terrain) under the building being added. */
  base = 0;

  tri(a: Vector3, b: Vector3, d: Vector3, colour: string, s: [number, number], outward?: Vector3) {
    // Face away from `outward`'s origin (the building's axis) so lighting and culling are right.
    if (outward) {
      const n = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(d, a));
      const mid = new Vector3().add(a).add(b).add(d).divideScalar(3).sub(outward);
      if (n.dot(mid) < 0) [b, d] = [d, b];
    }
    this.c.set(colour);
    for (const v of [a, b, d]) {
      this.pos.push(v.x, v.y + this.base, v.z);
      this.col.push(this.c.r, this.c.g, this.c.b);
      this.surf.push(s[0], s[1], this.layer);
    }
  }

  geometry(): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('surface', new BufferAttribute(new Float32Array(this.surf), 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

const v3 = (p: Vec2, y: number) => new Vector3(p[0], y, p[1]);

function centroid(ring: Vec2[]): Vec2 {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return [x / ring.length, z / ring.length];
}

/** Ring scaled towards its centroid. */
const scaled = (ring: Vec2[], c: Vec2, s: number): Vec2[] => ring.map((p) => [c[0] + (p[0] - c[0]) * s, c[1] + (p[1] - c[1]) * s]);

/** Profile roofs (dome, onion, cone, pyramid): rings shrinking towards the centroid as they rise. */
function profileRoof(B: Builder, b: DetailedBuilding, profile: (t: number) => number, steps: number) {
  const c = centroid(b.outer);
  const s = surfaceOf(b.roofMaterial);
  const axis = new Vector3(c[0], b.height, c[1]);
  let prev = b.outer;
  let prevY = b.height;
  for (let k = 1; k <= steps; k++) {
    const t = k / steps;
    const y = b.height + b.roofHeight * t;
    const r = profile(t);
    const ring = scaled(b.outer, c, r);
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      const a0 = v3(prev[i]!, prevY);
      const a1 = v3(prev[j]!, prevY);
      const b0 = v3(ring[i]!, y);
      const b1 = v3(ring[j]!, y);
      B.tri(a0, a1, b1, b.roofColour, s, axis);
      if (r > 0.001) B.tri(a0, b1, b0, b.roofColour, s, axis);
    }
    prev = ring;
    prevY = y;
  }
  // Onion domes and spires end in a thin finial.
  if (b.roof === 'onion' || b.roof === 'dome') {
    const tip = v3(c, b.height + b.roofHeight);
    const fin = Math.max(0.6, b.roofHeight * 0.12);
    const w = 0.12;
    const top = v3(c, b.height + b.roofHeight + fin);
    for (const [dx, dz] of [[w, 0], [0, w], [-w, 0], [0, -w]] as const) {
      const p = new Vector3(tip.x + dx, tip.y, tip.z + dz);
      const q = new Vector3(tip.x - dz, tip.y, tip.z + dx);
      B.tri(p, q, top, '#c9a94a', [0.25, 1], new Vector3(tip.x, tip.y, tip.z));
    }
  }
}

/** Gabled / hipped / skillion / barrel roofs on the oriented bounding rectangle. */
function rectRoof(B: Builder, b: DetailedBuilding) {
  const r = orientedRect(b.outer);
  let ax = r.ax;
  let L = r.L;
  let W = r.W;
  if (b.roofOrientation === 'across') {
    ax = [-ax[1], ax[0]];
    [L, W] = [W, L];
  }
  const side: Vec2 = [-ax[1], ax[0]];
  const at = (u: number, v: number, y: number) =>
    new Vector3(r.c[0] + ax[0] * u + side[0] * v, y, r.c[1] + ax[1] * u + side[1] * v);
  const y0 = b.height;
  const y1 = b.height + b.roofHeight;
  const s = surfaceOf(b.roofMaterial);
  const wallS = surfaceOf(b.wallMaterial);
  const axis = new Vector3(r.c[0], y0, r.c[1]);
  const c1 = at(-L, -W, y0);
  const c2 = at(L, -W, y0);
  const c3 = at(L, W, y0);
  const c4 = at(-L, W, y0);
  if (b.roof === 'skillion') {
    const h2 = at(L, W, y1);
    const h1 = at(-L, W, y1);
    B.tri(c1, c2, h2, b.roofColour, s, axis);
    B.tri(c1, h2, h1, b.roofColour, s, axis);
    B.tri(c2, c3, h2, b.wallColour, wallS, axis);
    B.tri(c4, c1, h1, b.wallColour, wallS, axis);
    B.tri(c3, h2, h1, b.wallColour, wallS, axis);
    B.tri(c3, h1, c4, b.wallColour, wallS, axis);
    return;
  }
  if (b.roof === 'round') {
    // Barrel vault along the long axis.
    const n = 10;
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI;
      const a1 = ((k + 1) / n) * Math.PI;
      const p = (a: number, u: number) => at(u, -Math.cos(a) * W, y0 + Math.sin(a) * b.roofHeight);
      B.tri(p(a0, -L), p(a0, L), p(a1, L), b.roofColour, s, axis);
      B.tri(p(a0, -L), p(a1, L), p(a1, -L), b.roofColour, s, axis);
      B.tri(at(-L, 0, y0), p(a0, -L), p(a1, -L), b.wallColour, wallS, axis);
      B.tri(at(L, 0, y0), p(a1, L), p(a0, L), b.wallColour, wallS, axis);
    }
    return;
  }
  const inset = b.roof === 'hipped' ? Math.min(W, L * 0.9) : 0;
  const r1 = at(-L + inset, 0, y1);
  const r2 = at(L - inset, 0, y1);
  // Two long slopes.
  B.tri(c1, c2, r2, b.roofColour, s, axis);
  B.tri(c1, r2, r1, b.roofColour, s, axis);
  B.tri(c3, c4, r1, b.roofColour, s, axis);
  B.tri(c3, r1, r2, b.roofColour, s, axis);
  // Ends: hips (roof) or gables (wall).
  const endColour = b.roof === 'hipped' ? b.roofColour : b.wallColour;
  const endS = b.roof === 'hipped' ? s : wallS;
  B.tri(c2, c3, r2, endColour, endS, axis);
  B.tri(c4, c1, r1, endColour, endS, axis);
}

const ONION = (t: number) => (t < 0.32 ? 1 + 0.32 * Math.sin((t / 0.32) * (Math.PI / 2)) : 1.32 * Math.pow(Math.cos(((t - 0.32) / 0.68) * (Math.PI / 2)), 1.25));
const DOME = (t: number) => Math.cos(t * (Math.PI / 2));
const LINEAR = (t: number) => 1 - t;

export interface LandmarkMesh {
  geometry: BufferGeometry;
  colliderVertices: Float32Array;
  colliderIndices: Uint32Array;
}

/** One merged mesh for a set of detailed buildings (walls + shaped roofs), with a collider. */
export function buildLandmarks(list: DetailedBuilding[]): LandmarkMesh {
  const B = new Builder();
  for (const b of list) {
    const ws = surfaceOf(b.wallMaterial);
    let lo = Infinity;
    for (const p of b.outer) lo = Math.min(lo, groundY(p[0], p[1]));
    B.base = Number.isFinite(lo) ? lo : 0;
    const wallLayer = layerFor(b.wallMaterial, b.wallColour, false);
    const roofLayer = layerFor(b.roofMaterial || (b.roof === 'dome' || b.roof === 'onion' ? b.wallMaterial : ''), b.roofColour, true);
    B.layer = wallLayer;
    // Walls
    if (b.height > b.minHeight + 0.05) {
      for (const ring of [b.outer, ...b.holes]) {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i]!;
          const d = ring[(i + 1) % ring.length]!;
          const p0 = v3(a, b.minHeight);
          const p1 = v3(d, b.minHeight);
          const p2 = v3(d, b.height);
          const p3 = v3(a, b.height);
          B.tri(p0, p1, p2, b.wallColour, ws);
          B.tri(p0, p2, p3, b.wallColour, ws);
        }
      }
    }
    // Roof
    const flatCap = (y: number, colour: string, s: [number, number], up = true) => {
      const flat: number[] = [];
      const holes: number[] = [];
      for (const p of b.outer) flat.push(p[0], p[1]);
      for (const h of b.holes) {
        holes.push(flat.length / 2);
        for (const p of h) flat.push(p[0], p[1]);
      }
      const tris = earcut(flat, holes);
      for (let t = 0; t < tris.length; t += 3) {
        const pts = [tris[t]!, tris[t + 1]!, tris[t + 2]!].map((i) => new Vector3(flat[i * 2]!, y, flat[i * 2 + 1]!));
        // Up-facing for roofs, down-facing for the underside of raised parts.
        B.tri(pts[0]!, pts[1]!, pts[2]!, colour, s, new Vector3(pts[0]!.x, y + (up ? -1 : 1), pts[0]!.z));
      }
    };
    B.layer = roofLayer;
    switch (b.roof) {
      case 'dome':
        profileRoof(B, b, DOME, 8);
        break;
      case 'onion':
        profileRoof(B, b, ONION, 12);
        break;
      case 'cone':
      case 'pyramidal':
        profileRoof(B, b, LINEAR, 1);
        break;
      case 'gabled':
      case 'hipped':
      case 'skillion':
      case 'round':
        rectRoof(B, b);
        break;
      default:
        flatCap(b.height, b.roofColour, surfaceOf(b.roofMaterial));
    }
    B.layer = wallLayer;
    // Floating parts (domes on drums, upper storeys) need a bottom face.
    if (b.minHeight > 0.5) flatCap(b.minHeight, b.wallColour, ws, false);
  }
  const geometry = B.geometry();
  const n = B.pos.length / 3;
  const idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  return { geometry, colliderVertices: new Float32Array(B.pos), colliderIndices: idx };
}

/** Vertex colours + per-vertex roughness/metalness, with a little stone grain. */
export function createLandmarkMaterial() {
  const m = new MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 1 });
  m.onBeforeCompile = (shader) => {
    attachTextures(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 surface;\nvarying vec3 vSurface;\nvarying vec3 vLmPos;\nvarying vec3 vLmN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurface = surface;\nvLmPos = position;\nvLmN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vSurface;
varying vec3 vLmPos;
varying vec3 vLmN;
${TEX_GLSL}
float lmHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
if (uTexReady > 0.5 && vSurface.z > -0.5) {
  // World-space projection: roofs/flat tops from above, walls along whichever axis they face.
  vec3 n = normalize(vLmN);
  vec2 uv = abs(n.y) > 0.6 ? vLmPos.xz : (abs(n.x) > abs(n.z) ? vec2(vLmPos.z, vLmPos.y) : vec2(vLmPos.x, vLmPos.y));
  gTexLayer = vSurface.z;
  gTexUV = uv;
  gTexBump = 0.8;
  diffuseColor.rgb = texTint(gTexLayer, uv, diffuseColor.rgb);
} else {
  diffuseColor.rgb *= 0.95 + 0.06 * lmHash(floor(vLmPos * 2.0));
}
diffuseColor.rgb *= mix(0.82, 1.0, smoothstep(0.0, 3.0, vLmPos.y));`,
      )
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${TEX_BUMP_GLSL}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vSurface.x;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vSurface.y;');
  };
  m.customProgramCacheKey = () => 'landmark-tex-v2';
  return m;
}
