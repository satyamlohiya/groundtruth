'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { BufferAttribute, BufferGeometry, CanvasTexture, DoubleSide, MeshStandardMaterial, NearestFilter, RepeatWrapping, SRGBColorSpace } from 'three';
import { BuildingIndex, hash01, type Building, type Chunk, type Poi, type Vec2 } from '@groundtruth/osm';
import { runtime } from '../runtime';
import { sharedUniforms } from './materials';
import { glowMaterial, linearGlow } from './glow';
import { groundY } from '../terrain';
import { brandOf as currentBrandOf, loadLogo, luminance, type Brand, type Logo } from '../brands';

/**
 * Shop / café / restaurant name signs on building fronts, from the map's named places.
 * Per chunk: all texts drawn into one canvas atlas, all boards merged into one mesh (one draw call).
 * Chain stores (matched by name in `brands.ts`) get their real logo and colours on the board, the
 * awning and a projecting blade sign; the logos stream in after the generic signs are up.
 */

const BOARD_H = 0.72;
const SIGN_Y = 3.62;
const CELL_W = 384;
const CELL_H = 48;
const COLS = 4;
/** Signs are drawn for the 250 m cells around the player only (each cell: one small atlas + mesh). */
export const SIGN_CELL = 250;
const MAX_PER_CELL = 160;

interface Look {
  bg: string;
  fg: string;
  font: string;
}

const SERIF = 'Georgia, "Times New Roman", serif';
const SANS = '"Helvetica Neue", Arial, sans-serif';

function lookFor(p: Poi): Look {
  const c = p.cls;
  const pick = <T,>(xs: T[]) => xs[Math.floor(hash01(Math.round(p.p[0] * 13 + p.p[1] * 7), 17) * xs.length)]!;
  if (c === 'restaurant') return { bg: pick(['#7a1c1c', '#2b2b2b', '#5a3b1e', '#1f3d2b']), fg: '#f3e6c8', font: SERIF };
  if (c === 'cafe' || c === 'bakery' || c === 'ice_cream') return { bg: pick(['#4a2f20', '#2f4a3a', '#efe6d4']), fg: '#fdf6e8', font: SERIF };
  if (c === 'bar' || c === 'beer' || c === 'pub' || c === 'nightclub') return { bg: pick(['#1d3b2a', '#3b1d1d', '#1b2a44']), fg: '#e8c76a', font: SERIF };
  if (c === 'fast_food') return { bg: pick(['#c0392b', '#e67e22', '#f1c40f']), fg: '#ffffff', font: SANS };
  if (c === 'bank') return { bg: '#1f3a6b', fg: '#ffffff', font: SANS };
  if (c === 'pharmacy' || c === 'chemist') return { bg: '#1f7a3f', fg: '#ffffff', font: SANS };
  if (c === 'clothing_store' || c === 'shoes' || c === 'jewelry' || c === 'cosmetics') return { bg: pick(['#111111', '#f4f1ea', '#2a2a2a']), fg: pick(['#d9b45a', '#ffffff', '#111111']), font: pick([SERIF, SANS]) };
  if (c === 'lodging') return { bg: '#2c2c54', fg: '#f0e2b6', font: SERIF };
  if (c === 'grocery' || c === 'supermarket' || c === 'convenience' || c === 'deli' || c === 'butcher') return { bg: pick(['#1e6b3a', '#c0392b', '#0f4c81']), fg: '#ffffff', font: SANS };
  if (c === 'hairdresser') return { bg: pick(['#5b2a5e', '#111111', '#f2d7e0']), fg: '#ffffff', font: SERIF };
  return { bg: pick(['#2d3436', '#0f4c81', '#6d214f', '#1b4d3e', '#7f5539', '#ece6da', '#b33939']), fg: '#ffffff', font: SANS };
}

/** Readable text colour on light boards. */
const textOn = (l: Look) => (['#efe6d4', '#f4f1ea', '#ece6da', '#f2d7e0'].includes(l.bg) && l.fg === '#ffffff' ? '#1b1b1b' : l.fg);

interface Wall {
  a: Vec2;
  b: Vec2;
  /** Outward unit normal. */
  n: Vec2;
  len: number;
}

interface Sign {
  poi: Poi;
  c: Vec2;
  /** Along-wall unit direction (left -> right as seen from the street). */
  t: Vec2;
  n: Vec2;
  w: number;
  look: Look;
  /** Width of the text in the atlas cell, px. */
  px: number;
  brand?: Brand;
}

/** Room for the logo plate on the left of a branded board, atlas px. */
const SLOT = 52;

function wallsOf(buildings: Building[]): { grid: Map<string, Wall[]>; cell: number } {
  const cell = 25;
  const grid = new Map<string, Wall[]>();
  for (const b of buildings) {
    if (b.minHeight > 1 || b.height < 4.2) continue;
    const r = b.outer;
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!;
      const c = r[(i + 1) % r.length]!;
      const dx = c[0] - a[0];
      const dz = c[1] - a[1];
      const len = Math.hypot(dx, dz);
      if (len < 2.6) continue;
      const w: Wall = { a, b: c, n: [-dz / len, dx / len], len };
      const mx = (a[0] + c[0]) / 2;
      const mz = (a[1] + c[1]) / 2;
      const k = `${Math.floor(mx / cell)},${Math.floor(mz / cell)}`;
      let list = grid.get(k);
      if (!list) grid.set(k, (list = []));
      list.push(w);
    }
  }
  return { grid, cell };
}

type BrandOf = (poi: Poi) => Brand | undefined;

function placeSigns(chunk: Chunk, measure: (text: string, font: string) => number, brandOf: BrandOf): Sign[] {
  const pois = [...(chunk.pois ?? [])].sort((a, b) => a.rank - b.rank);
  if (pois.length === 0) return [];
  const { grid, cell } = wallsOf(chunk.buildings);
  const index = new BuildingIndex(chunk.buildings);
  const placed: Sign[] = [];
  for (const poi of pois) {
    const gx = Math.floor(poi.p[0] / cell);
    const gz = Math.floor(poi.p[1] / cell);
    let best: { w: Wall; q: Vec2; d: number } | undefined;
    for (let x = gx - 1; x <= gx + 1; x++) {
      for (let z = gz - 1; z <= gz + 1; z++) {
        for (const w of grid.get(`${x},${z}`) ?? []) {
          const dx = w.b[0] - w.a[0];
          const dz = w.b[1] - w.a[1];
          const t = Math.max(0.15, Math.min(0.85, ((poi.p[0] - w.a[0]) * dx + (poi.p[1] - w.a[1]) * dz) / (w.len * w.len)));
          const q: Vec2 = [w.a[0] + dx * t, w.a[1] + dz * t];
          const d = Math.hypot(q[0] - poi.p[0], q[1] - poi.p[1]);
          if (d > 18 || (best && d >= best.d)) continue;
          // Must face open space (a street), not a back wall against the next building.
          if (index.contains([q[0] + w.n[0] * 3.5, q[1] + w.n[1] * 3.5])) continue;
          best = { w, q, d };
        }
      }
    }
    if (!best) continue;
    const look = lookFor(poi);
    const brand = brandOf(poi);
    const px = Math.min(CELL_W - 24, measure(poi.name, look.font) + 28 + (brand ? SLOT : 0));
    const w = Math.min(best.w.len - 0.5, (px / CELL_H) * BOARD_H);
    if (w < 1.2) continue;
    if (placed.some((s) => Math.hypot(s.c[0] - best!.q[0], s.c[1] - best!.q[1]) < (s.w + w) / 2 + 0.6)) continue;
    // Tangent so the text reads left-to-right from the street: right of the outward normal.
    const n = best.w.n;
    const t: Vec2 = [n[1], -n[0]];
    placed.push({ poi, c: [best.q[0] + n[0] * 0.14, best.q[1] + n[1] * 0.14], t, n, w, look, px, brand });
  }
  return placed;
}

const FONT_PX = 27;
let measureCtx: CanvasRenderingContext2D | null = null;
function measure(text: string, font: string) {
  measureCtx ??= document.createElement('canvas').getContext('2d')!;
  measureCtx.font = `600 ${FONT_PX}px ${font}`;
  return measureCtx.measureText(text).width;
}

/** Where every sign in a chunk goes, grouped by 250 m cell (cheap: no textures yet). */
export function signsByCell(chunk: Chunk, brandOf: BrandOf = currentBrandOf): Map<string, Sign[]> {
  const out = new Map<string, Sign[]>();
  for (const sgn of placeSigns(chunk, measure, brandOf)) {
    const k = `${Math.floor(sgn.c[0] / SIGN_CELL)},${Math.floor(sgn.c[1] / SIGN_CELL)}`;
    let list = out.get(k);
    if (!list) out.set(k, (list = []));
    if (list.length < MAX_PER_CELL) list.push(sgn);
  }
  return out;
}

const roundRect = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
};

/** Draw an image to fit (contain) a box. */
function drawFit(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * s;
  const dh = img.naturalHeight * s;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

/** Backing for a logo: white, or for light logos the brand colour when it's dark enough, else near-black. */
const plateOf = (l: Logo) => (!l.light ? '#fbfaf7' : l.colour && luminance(l.colour) < 0.25 ? l.colour : '#151515');
/** Wide wordmarks fill the whole board instead of sitting on a plate beside the name. */
const isWordmark = (l: Logo) => l.aspect > 2.2;

/** A chain store's fascia: brand colour + logo plate + name, or the wordmark across the board. */
function drawBranded(ctx: CanvasRenderingContext2D, s: Sign, logo: Logo, x0: number, y0: number) {
  ctx.save();
  if (isWordmark(logo)) {
    ctx.fillStyle = logo.colour && !logo.light ? logo.colour : '#151515';
    ctx.fillRect(x0, y0, s.px, CELL_H);
    ctx.fillStyle = plateOf(logo);
    ctx.fillRect(x0 + 4, y0 + 4, s.px - 8, CELL_H - 8);
    drawFit(ctx, logo.img, x0 + 12, y0 + 7, s.px - 24, CELL_H - 14);
    ctx.restore();
    return;
  }
  const bg = logo.colour ?? (logo.light ? '#1d1d1d' : '#f3f1ec');
  ctx.fillStyle = bg;
  ctx.fillRect(x0, y0, s.px, CELL_H);
  const p = CELL_H - 8;
  ctx.fillStyle = plateOf(logo);
  roundRect(ctx, x0 + 5, y0 + 4, p, p, 6);
  drawFit(ctx, logo.img, x0 + 8, y0 + 7, p - 6, p - 6);
  ctx.fillStyle = luminance(bg) > 0.45 ? '#161616' : '#ffffff';
  ctx.font = `700 ${FONT_PX}px ${SANS}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const tx = x0 + SLOT;
  ctx.fillText(s.poi.name, tx + (s.px - SLOT) / 2, y0 + CELL_H / 2 + 2, s.px - SLOT - 12);
  ctx.restore();
}

function buildSigns(signs: Sign[], logos: Map<string, Logo>) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const fontPx = FONT_PX;
  if (signs.length === 0) return null;
  const rows = Math.ceil(signs.length / COLS);
  canvas.width = CELL_W * COLS;
  canvas.height = rows * CELL_H;
  signs.forEach((s, i) => {
    const x0 = (i % COLS) * CELL_W;
    const y0 = Math.floor(i / COLS) * CELL_H;
    const logo = s.brand && logos.get(s.brand.logo);
    if (logo) return drawBranded(ctx, s, logo, x0, y0);
    ctx.fillStyle = s.look.bg;
    ctx.fillRect(x0, y0, s.px, CELL_H);
    // Thin inner border, like a painted fascia.
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x0 + 4, y0 + 4, s.px - 8, CELL_H - 8);
    ctx.fillStyle = textOn(s.look);
    ctx.font = `600 ${fontPx}px ${s.look.font}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(s.poi.name, x0 + s.px / 2, y0 + CELL_H / 2 + 2, s.px - 20);
  });
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;

  const pos = new Float32Array(signs.length * 4 * 3);
  const nrm = new Float32Array(signs.length * 4 * 3);
  const uv = new Float32Array(signs.length * 4 * 2);
  const idx = new Uint32Array(signs.length * 6);
  signs.forEach((s, i) => {
    const hw = s.w / 2;
    const corners: [number, number, number, number][] = [
      [-hw, SIGN_Y - BOARD_H / 2, 0, 0],
      [hw, SIGN_Y - BOARD_H / 2, 1, 0],
      [hw, SIGN_Y + BOARD_H / 2, 1, 1],
      [-hw, SIGN_Y + BOARD_H / 2, 0, 1],
    ];
    const u0 = ((i % COLS) * CELL_W) / canvas.width;
    const u1 = ((i % COLS) * CELL_W + s.px) / canvas.width;
    const v1 = 1 - (Math.floor(i / COLS) * CELL_H) / canvas.height;
    const v0 = 1 - ((Math.floor(i / COLS) + 1) * CELL_H) / canvas.height;
    // The building stands on its lowest ground point; a sign on its front is close enough to this.
    const gy = groundY(s.c[0], s.c[1]);
    corners.forEach(([along, y, cu, cv], k) => {
      const o = (i * 4 + k) * 3;
      pos[o] = s.c[0] + s.t[0] * along;
      pos[o + 1] = y + gy;
      pos[o + 2] = s.c[1] + s.t[1] * along;
      nrm[o] = s.n[0];
      nrm[o + 1] = 0;
      nrm[o + 2] = s.n[1];
      uv[(i * 4 + k) * 2] = cu ? u1 : u0;
      uv[(i * 4 + k) * 2 + 1] = cv ? v1 : v0;
    });
    const b = i * 4;
    idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6);
  });
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('normal', new BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new BufferAttribute(uv, 2));
  geo.setIndex(new BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  const mat = new MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: '#ffffff', emissiveIntensity: 0.12, roughness: 0.6 });
  return { geo, mat, tex, count: signs.length };
}

/**
 * Shopfronts under the name signs: an awning (striped or plain, colours by kind of shop) sloping out
 * over the pavement, and a glass shop window that reflects by day and glows warm at night. All
 * awnings of a cell share one geometry; their stripes come from a tiny atlas (one row per awning).
 */
const AWNING_COLOURS: Record<string, [string, string][]> = {
  food: [['#b3261e', '#f4efe4'], ['#1f5c3a', '#f4efe4'], ['#7a1c1c', '#7a1c1c'], ['#22313f', '#22313f'], ['#c46a1b', '#f6e9cf']],
  shop: [['#1d3557', '#1d3557'], ['#2b2b2b', '#2b2b2b'], ['#6d214f', '#6d214f'], ['#0f4c81', '#e9eef2'], ['#3c6e47', '#3c6e47']],
};
const FOODISH = /restaurant|cafe|bakery|ice_cream|bar|pub|beer|fast_food|deli|butcher|grocery|convenience/;

function buildShopfronts(signs: Sign[], logos: Map<string, Logo>) {
  const list = signs.filter((sg) => !/bank|pharmacy|chemist|lodging/.test(sg.poi.cls) && (sg.brand || hash01(Math.round(sg.c[0] * 7 + sg.c[1] * 3), 23) < 0.85));
  if (!list.length) return null;
  const rows = list.length;
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = rows;
  const ctx = canvas.getContext('2d')!;
  const aPos: number[] = [];
  const aUv: number[] = [];
  const gPos: number[] = [];
  const gNrm: number[] = [];
  const sPos: number[] = [];
  const sUv: number[] = [];
  list.forEach((sg, i) => {
    const h = hash01(Math.round(sg.c[0] * 11 + sg.c[1] * 5), 29);
    const set = AWNING_COLOURS[FOODISH.test(sg.poi.cls) ? 'food' : 'shop']!;
    const brandColour = sg.brand && logos.get(sg.brand.logo)?.colour;
    // Chain stores: a plain awning in the brand colour.
    const [c1, c2] = brandColour ? [brandColour, brandColour] : set[Math.floor(h * set.length)]!;
    ctx.fillStyle = c1;
    ctx.fillRect(0, i, 1, 1);
    ctx.fillStyle = c2;
    ctx.fillRect(1, i, 1, 1);
    const v = (rows - i - 0.5) / rows;
    const gy = groundY(sg.c[0], sg.c[1]);
    const hw = sg.w / 2 + 0.35;
    const P = (along: number, out: number, y: number) => [sg.c[0] + sg.t[0] * along + sg.n[0] * out, y + gy, sg.c[1] + sg.t[1] * along + sg.n[1] * out];
    const top = SIGN_Y - BOARD_H / 2 - 0.08;
    const out = 1.25;
    const low = top - 0.55;
    const U = (along: number) => (along + hw) / 0.42; // stripes ~0.42 m wide
    const quad = (a: number[], b: number[], c: number[], d: number[], ua: number, ub: number) => {
      aPos.push(...a, ...b, ...c, ...a, ...c, ...d);
      aUv.push(ua, v, ub, v, ub, v, ua, v, ub, v, ua, v);
    };
    // Sloping canopy, then the front valance hanging from its edge, then the two side cheeks.
    quad(P(-hw, 0.02, top), P(hw, 0.02, top), P(hw, out, low), P(-hw, out, low), U(-hw), U(hw));
    quad(P(-hw, out, low), P(hw, out, low), P(hw, out, low - 0.24), P(-hw, out, low - 0.24), U(-hw), U(hw));
    for (const sd of [-1, 1]) {
      const x = sd * hw;
      aPos.push(...P(x, 0.02, top), ...P(x, out, low), ...P(x, out, low - 0.24));
      aUv.push(0.25, v, 0.25, v, 0.25, v);
    }
    // Shop window under it: glass from just above the pavement to under the awning.
    const gw = sg.w / 2;
    const g0 = 0.45;
    const g1 = low - 0.15;
    const G = (along: number, y: number) => [sg.c[0] + sg.t[0] * along + sg.n[0] * 0.05, y + gy, sg.c[1] + sg.t[1] * along + sg.n[1] * 0.05];
    gPos.push(...G(-gw, g0), ...G(gw, g0), ...G(gw, g1), ...G(-gw, g0), ...G(gw, g1), ...G(-gw, g1));
    for (let k = 0; k < 6; k++) gNrm.push(sg.n[0], 0, sg.n[1]);
    // Light spilling out of the window onto the pavement (night).
    const sw = gw + 0.6;
    const S = (along: number, o: number) => [sg.c[0] + sg.t[0] * along + sg.n[0] * o, gy + 0.06, sg.c[1] + sg.t[1] * along + sg.n[1] * o];
    sPos.push(...S(-sw, 0.12), ...S(sw, 0.12), ...S(sw, 4.6), ...S(-sw, 0.12), ...S(sw, 4.6), ...S(-sw, 4.6));
    sUv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
  });
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.magFilter = NearestFilter;
  tex.generateMipmaps = false;
  tex.minFilter = NearestFilter;
  const awning = new BufferGeometry();
  awning.setAttribute('position', new BufferAttribute(new Float32Array(aPos), 3));
  awning.setAttribute('uv', new BufferAttribute(new Float32Array(aUv), 2));
  awning.computeVertexNormals();
  awning.computeBoundingSphere();
  const glass = new BufferGeometry();
  glass.setAttribute('position', new BufferAttribute(new Float32Array(gPos), 3));
  glass.setAttribute('normal', new BufferAttribute(new Float32Array(gNrm), 3));
  glass.computeBoundingSphere();
  const spill = new BufferGeometry();
  spill.setAttribute('position', new BufferAttribute(new Float32Array(sPos), 3));
  spill.setAttribute('uv', new BufferAttribute(new Float32Array(sUv), 2));
  spill.computeBoundingSphere();
  const spillMat = glowMaterial(linearGlow(), '#ffcf8f');
  spillMat.side = DoubleSide;
  const awningMat = new MeshStandardMaterial({ map: tex, roughness: 0.85, side: DoubleSide });
  const glassMat = new MeshStandardMaterial({ color: '#1a2024', roughness: 0.06, metalness: 0.7, emissive: '#ffcf8a', emissiveIntensity: 0 });
  return { awning, glass, spill, awningMat, glassMat, spillMat, tex };
}

/**
 * Projecting blade signs for chain stores: a square double-sided panel with the logo, sticking out
 * from the wall above the board so it reads from along the street. One atlas + mesh per cell.
 */
const BLADE_PX = 128;
const BLADE_COLS = 8;
const BLADE = 0.86;

function buildBlades(signs: Sign[], logos: Map<string, Logo>) {
  const list = signs.filter((s) => {
    const l = s.brand && logos.get(s.brand.logo);
    return l && l.aspect < 3.2;
  });
  if (!list.length) return null;
  const rows = Math.ceil(list.length / BLADE_COLS);
  const canvas = document.createElement('canvas');
  canvas.width = BLADE_PX * BLADE_COLS;
  canvas.height = BLADE_PX * rows;
  const ctx = canvas.getContext('2d')!;
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  list.forEach((s, i) => {
    const logo = logos.get(s.brand!.logo)!;
    const x0 = (i % BLADE_COLS) * BLADE_PX;
    const y0 = Math.floor(i / BLADE_COLS) * BLADE_PX;
    ctx.fillStyle = logo.colour ?? '#2a2a2a';
    roundRect(ctx, x0 + 2, y0 + 2, BLADE_PX - 4, BLADE_PX - 4, 16);
    ctx.fillStyle = plateOf(logo);
    roundRect(ctx, x0 + 9, y0 + 9, BLADE_PX - 18, BLADE_PX - 18, 11);
    drawFit(ctx, logo.img, x0 + 16, y0 + 16, BLADE_PX - 32, BLADE_PX - 32);
    const u0 = x0 / canvas.width;
    const u1 = (x0 + BLADE_PX) / canvas.width;
    const v1 = 1 - y0 / canvas.height;
    const v0 = 1 - (y0 + BLADE_PX) / canvas.height;
    const gy = groundY(s.c[0], s.c[1]);
    const along = s.w / 2 + 0.3;
    const y = SIGN_Y + BOARD_H / 2 + 0.2;
    const o0 = 0.22;
    const o1 = o0 + BLADE;
    // Each face reads left-to-right for someone looking at it: on the +t face u runs toward the wall.
    for (const side of [1, -1]) {
      const P = (out: number, h: number) => [s.c[0] + s.t[0] * (along + side * 0.025) + s.n[0] * out, gy + h, s.c[1] + s.t[1] * (along + side * 0.025) + s.n[1] * out];
      const [ua, ub] = side === 1 ? [u1, u0] : [u0, u1]; // u at o0, o1
      const a = P(o0, y);
      const b = P(o1, y);
      const c = P(o1, y + BLADE);
      const d = P(o0, y + BLADE);
      if (side === 1) pos.push(...a, ...c, ...b, ...a, ...d, ...c);
      else pos.push(...a, ...b, ...c, ...a, ...c, ...d);
      const uvA = [ua, v0];
      const uvB = [ub, v0];
      const uvC = [ub, v1];
      const uvD = [ua, v1];
      if (side === 1) uv.push(...uvA, ...uvC, ...uvB, ...uvA, ...uvD, ...uvC);
      else uv.push(...uvA, ...uvB, ...uvC, ...uvA, ...uvC, ...uvD);
      for (let k = 0; k < 6; k++) nrm.push(s.t[0] * side, 0, s.t[1] * side);
    }
    // Bracket: a thin dark bar from the wall along the top of the panel.
    const B = (out: number, h: number, sd: number) => [s.c[0] + s.t[0] * (along + sd * 0.03) + s.n[0] * out, gy + h, s.c[1] + s.t[1] * (along + sd * 0.03) + s.n[1] * out];
    const top = y + BLADE + 0.04;
    for (const side of [1, -1]) {
      const a = B(0, top, side);
      const b = B(o1 + 0.05, top, side);
      const c = B(o1 + 0.05, top + 0.05, side);
      const d = B(0, top + 0.05, side);
      pos.push(...a, ...b, ...c, ...a, ...c, ...d);
      for (let k = 0; k < 6; k++) uv.push(0, 0);
      for (let k = 0; k < 6; k++) nrm.push(s.t[0] * side, 0, s.t[1] * side);
    }
  });
  // Top-left texel is the first blade's border: make the bracket a dark pixel instead.
  ctx.fillStyle = '#222222';
  ctx.fillRect(0, canvas.height - 1, 1, 1);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 8;
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  geo.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  geo.computeBoundingSphere();
  const mat = new MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: '#ffffff', emissiveIntensity: 0.12, roughness: 0.5, side: DoubleSide });
  return { geo, mat, tex };
}

/** Logos of the chain stores among these signs, as they arrive (empty map until then). */
function useLogos(signs: Sign[]) {
  const [logos, setLogos] = useState<Map<string, Logo>>(() => new Map());
  useEffect(() => {
    const paths = [...new Set(signs.flatMap((s) => (s.brand ? [s.brand.logo] : [])))];
    if (!paths.length) return;
    let live = true;
    // One redraw when they're all in (each redraw rebuilds the cell's atlases).
    void Promise.all(paths.map((p) => loadLogo(p).then((l) => [p, l] as const))).then((got) => {
      if (!live) return;
      const m = new Map<string, Logo>();
      for (const [p, l] of got) if (l) m.set(p, l);
      if (m.size) setLogos(m);
    });
    return () => {
      live = false;
    };
  }, [signs]);
  return logos;
}

/** Name signs for one 250 m cell (atlas + merged boards). */
export const CellSigns = memo(function CellSigns({ signs }: { signs: Sign[] }) {
  const logos = useLogos(signs);
  const built = useMemo(() => buildSigns(signs, logos), [signs, logos]);
  const fronts = useMemo(() => buildShopfronts(signs, logos), [signs, logos]);
  const blades = useMemo(() => buildBlades(signs, logos), [signs, logos]);
  useEffect(
    () => () => {
      built?.geo.dispose();
      built?.mat.dispose();
      built?.tex.dispose();
      blades?.geo.dispose();
      blades?.mat.dispose();
      blades?.tex.dispose();
      if (fronts) {
        fronts.awning.dispose();
        fronts.glass.dispose();
        fronts.awningMat.dispose();
        fronts.glassMat.dispose();
        fronts.spill.dispose();
        fronts.spillMat.dispose();
        fronts.tex.dispose();
      }
    },
    [built, fronts, blades],
  );
  // Lit at night (signs glow, shop windows light up), a touch of self-light by day so signs stay readable in shade.
  useFrame(() => {
    if (built) built.mat.emissiveIntensity = 0.12 + sharedUniforms.uNight.value * 0.9;
    if (blades) blades.mat.emissiveIntensity = 0.12 + sharedUniforms.uNight.value * 0.9;
    if (fronts) {
      fronts.glassMat.emissiveIntensity = sharedUniforms.uNight.value * 0.75;
      fronts.spillMat.opacity = sharedUniforms.uNight.value * (0.5 + 0.35 * sharedUniforms.uWet.value);
    }
  });
  if (!built) return null;
  return (
    <>
      <mesh geometry={built.geo} material={built.mat} receiveShadow />
      {blades && <mesh name="shop-blades" geometry={blades.geo} material={blades.mat} castShadow receiveShadow />}
      {fronts && (
        <>
          <mesh geometry={fronts.awning} material={fronts.awningMat} castShadow receiveShadow />
          <mesh geometry={fronts.glass} material={fronts.glassMat} />
          <mesh geometry={fronts.spill} material={fronts.spillMat} renderOrder={-1} />
        </>
      )}
    </>
  );
});

/** Signs for the cells around the player only, swapped as you move (keeps texture memory small). */
export function NearbySigns({ chunks }: { chunks: Chunk[] }) {
  const placed = useMemo(() => {
    const all = new Map<string, Sign[]>();
    for (const c of chunks) {
      let cache = placementCache.get(c);
      if (!cache) placementCache.set(c, (cache = signsByCell(c)));
      for (const [k, list] of cache) all.set(k, [...(all.get(k) ?? []), ...list]);
    }
    return all;
  }, [chunks]);
  const [around, setAround] = useState<string[]>([]);
  const last = useRef('');
  useFrame(() => {
    const cx = Math.floor(runtime.focus.x / SIGN_CELL);
    const cz = Math.floor(runtime.focus.z / SIGN_CELL);
    const key = `${cx},${cz}`;
    if (key === last.current) return;
    last.current = key;
    const keys: string[] = [];
    for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) keys.push(`${x},${z}`);
    setAround(keys);
  });
  return (
    <>
      {around.map((k) => {
        const list = placed.get(k);
        return list ? <CellSigns key={k} signs={list} /> : null;
      })}
    </>
  );
}

const placementCache = new WeakMap<Chunk, Map<string, Sign[]>>();
