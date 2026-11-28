'use client';

import { forwardRef, useEffect, useMemo } from 'react';
import {
  MeshBasicMaterial,
  BufferAttribute,
  BoxGeometry,
  BufferGeometry,
  CapsuleGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  Vector2,
  type Group,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { useGame, type CarModel } from '../store';
import { HUMAN_VARIANTS, poseHuman, poseRider, useHumanInstance, useHumans, type HumanRig } from './people';
import { useCarBody, useCarModels } from './car-models';
import { glowMaterial, linearGlow } from '../scene/glow';
import { useFrame } from '@react-three/fiber';
import { sharedUniforms } from '../scene/materials';
import type { AnimInput, HumanAnimator } from './human-anim';

export const CAR_COLORS = [
  '#9b1c1c', '#1f2a3a', '#e9eaec', '#8a8f96', '#2a5d9f', '#1d5e52', '#4b2e6b', '#b35a1f',
  '#121212', '#c9c3b4', '#3e6b35', '#a9adb3', '#2e3b4e', '#f0ede4', '#5a1a24', '#bfc4c9',
];

export const CAR_MODELS: CarModel[] = ['sedan', 'sedan', 'sedan', 'hatch', 'hatch', 'van', 'taxi', 'sport'];

/** Car dimensions (half extents) shared by physics and visuals. Forward = +x. */
export const CAR = {
  halfLength: 2.2,
  halfWidth: 0.92,
  wheelX: 1.38,
  wheelZ: 0.8,
  wheelY: -0.22,
  wheelRadius: 0.36,
  suspensionRest: 0.32,
};

/* ------------------------------------------------------------------ */
/* Car geometry                                                        */
/* ------------------------------------------------------------------ */

type P = [number, number];

/** Side profile of one body style. x = forward, y = up, origin = chassis centre. */
interface Profile {
  /** Sill height (bottom of the body sides). */
  bottom: number;
  archR: number;
  /** Upper outline of the lower body from front (after the front bumper corner) to the rear. */
  top: P[];
  /** Greenhouse (cabin) outline: front-bottom, ..., rear-bottom; drawn narrower than the body. */
  cabin: P[];
  /** Front / rear extents of the body at bumper height. */
  front: number;
  rear: number;
  headY: number;
  tailY: number;
  /** x positions of door seams. */
  doors: number[];
  /** Box behind the cab (delivery vans). */
  cargo?: { x0: number; x1: number; top: number };
}

const PROFILES = {
  sedan: {
    bottom: -0.5,
    archR: 0.47,
    top: [[2.24, -0.02], [1.95, 0.1], [1.0, 0.17], [-1.55, 0.2], [-2.1, 0.17], [-2.2, 0.06]],
    cabin: [[1.05, 0.12], [0.3, 0.66], [-0.75, 0.68], [-1.6, 0.15]],
    front: 2.24,
    rear: -2.2,
    headY: -0.08,
    tailY: 0.0,
    doors: [0.92, -0.2, -1.1],
  },
  suv: {
    bottom: -0.46,
    archR: 0.5,
    top: [[2.25, 0.04], [2.08, 0.25], [1.0, 0.33], [-2.08, 0.34], [-2.2, 0.2]],
    cabin: [[1.05, 0.28], [0.42, 0.84], [-1.92, 0.86], [-2.1, 0.3]],
    front: 2.25,
    rear: -2.2,
    headY: 0.06,
    tailY: 0.12,
    doors: [0.9, -0.3, -1.2],
  },
  hatch: {
    bottom: -0.5,
    archR: 0.47,
    top: [[2.16, -0.02], [1.9, 0.1], [1.1, 0.2], [-1.9, 0.22], [-2.08, 0.1]],
    cabin: [[1.15, 0.15], [0.38, 0.7], [-1.5, 0.72], [-1.98, 0.18]],
    front: 2.16,
    rear: -2.08,
    headY: -0.06,
    tailY: 0.12,
    doors: [0.92, -0.45],
  },
  sport: {
    bottom: -0.54,
    archR: 0.47,
    top: [[2.26, -0.14], [1.95, -0.05], [0.9, 0.06], [-1.7, 0.1], [-2.18, 0.06], [-2.24, -0.12]],
    cabin: [[0.95, 0.04], [0.05, 0.44], [-0.7, 0.45], [-1.95, 0.08]],
    front: 2.27,
    rear: -2.24,
    headY: -0.18,
    tailY: -0.04,
    doors: [0.85, -0.65],
  },
  minivan: {
    bottom: -0.48,
    archR: 0.48,
    top: [[2.25, -0.02], [1.95, 0.1], [1.55, 0.2], [-2.15, 0.22], [-2.22, 0.05]],
    cabin: [[1.6, 0.16], [0.78, 0.94], [-2.0, 0.97], [-2.13, 0.2]],
    front: 2.25,
    rear: -2.22,
    headY: -0.04,
    tailY: 0.3,
    doors: [0.95, -0.15, -1.45],
  },
  boxvan: {
    bottom: -0.48,
    archR: 0.48,
    top: [[2.25, 0.0], [2.02, 0.12], [0.75, 0.15], [-2.22, 0.15]],
    cabin: [[2.0, 0.1], [1.66, 0.86], [0.86, 0.9], [0.8, 0.12]],
    front: 2.25,
    rear: -2.22,
    headY: -0.02,
    tailY: -0.1,
    doors: [0.85],
    cargo: { x0: -2.24, x1: 0.72, top: 1.28 },
  },
} satisfies Record<string, Profile>;

type Style = keyof typeof PROFILES;

const W = CAR.halfWidth * 2; // 1.84
const BEVEL_T = 0.06;
const BEVEL_S = 0.05;
const CABIN_W = W * 0.84;

function nonIndexed(g: BufferGeometry) {
  const out = g.index ? g.toNonIndexed() : g;
  // Merging needs identical attribute sets.
  for (const name of Object.keys(out.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') out.deleteAttribute(name);
  }
  out.clearGroups();
  return out;
}

function merge(parts: BufferGeometry[]): BufferGeometry {
  const g = mergeGeometries(parts.map(nonIndexed), false);
  if (!g) throw new Error('car geometry merge failed');
  g.computeBoundingSphere();
  return g;
}

function box(sx: number, sy: number, sz: number, x: number, y: number, z: number) {
  return new BoxGeometry(sx, sy, sz).translate(x, y, z);
}

/** Extrude a closed outline across the car (centred on z = 0). */
function extrude(shape: Shape, width: number, bevel = true) {
  const depth = width - (bevel ? 2 * BEVEL_T : 0);
  const g = new ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel,
    bevelThickness: BEVEL_T,
    bevelSize: BEVEL_S,
    bevelSegments: 2,
    curveSegments: 10,
  });
  return g.translate(0, 0, -depth / 2);
}

/** A thin panel lying on the slope from a to b (front -> back order), pushed outwards. */
function slopePanel(a: P, b: P, width: number, out: number, inset = 0.06) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const nx = dy / len;
  const ny = -dx / len;
  const g = new BoxGeometry(Math.max(0.05, len - inset * 2), 0.015, width);
  g.rotateZ(Math.atan2(dy, dx));
  g.translate((a[0] + b[0]) / 2 + nx * out, (a[1] + b[1]) / 2 + ny * out, 0);
  return g;
}

/** Shrink a polygon towards its centroid by roughly `d` metres. */
function inset(poly: P[], d: number): P[] {
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
  const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
  return poly.map(([x, y]) => {
    const l = Math.hypot(x - cx, y - cy) || 1;
    return [x - ((x - cx) / l) * d, y - ((y - cy) / l) * d];
  });
}

interface CarKit {
  paint: BufferGeometry;
  glass: BufferGeometry;
  trim: BufferGeometry;
  chrome: BufferGeometry;
  head: BufferGeometry;
  tail: BufferGeometry;
  plate: BufferGeometry;
  cargo?: BufferGeometry;
}

const kits = new Map<Style, CarKit>();

function buildKit(style: Style): CarKit {
  const pr: Profile = PROFILES[style];
  const B = pr.bottom;
  const r = pr.archR;
  const wx = CAR.wheelX;

  // Lower body with wheel arches cut out of the sill line.
  const lower = new Shape();
  lower.moveTo(pr.rear, B + 0.18);
  lower.lineTo(pr.rear + 0.04, B);
  lower.lineTo(-wx - r, B);
  lower.absarc(-wx, B, r, Math.PI, 0, true);
  lower.lineTo(wx - r, B);
  lower.absarc(wx, B, r, Math.PI, 0, true);
  lower.lineTo(pr.front - 0.04, B);
  lower.lineTo(pr.front, B + 0.18);
  for (const [x, y] of pr.top) lower.lineTo(x, y);
  lower.closePath();

  const cabin = new Shape(pr.cabin.map(([x, y]) => new Vector2(x, y)));
  cabin.closePath();

  const paint: BufferGeometry[] = [extrude(lower, W), extrude(cabin, CABIN_W)];
  const glass: BufferGeometry[] = [];
  const trim: BufferGeometry[] = [];
  const chrome: BufferGeometry[] = [];

  // Windscreen, roof glass edges and rear window follow the cabin outline.
  const c = pr.cabin;
  const off = BEVEL_S + 0.012;
  const gw = CABIN_W - 0.08;
  glass.push(slopePanel(c[0]!, c[1]!, gw, off));
  glass.push(slopePanel(c[c.length - 2]!, c[c.length - 1]!, gw, off));

  // Side windows (both sides), with the belt and pillars left in body colour.
  const side = inset(c, 0.08);
  const sideShape = new Shape(side.map(([x, y]) => new Vector2(x, y)));
  const zSide = CABIN_W / 2 + 0.004;
  glass.push(new ShapeGeometry(sideShape).translate(0, 0, zSide));
  glass.push(new ShapeGeometry(sideShape).translate(0, 0, -zSide));
  // Pillars between doors on the glass.
  const roofY = Math.max(...c.map((p) => p[1]));
  const beltY = Math.min(c[0]![1], c[c.length - 1]![1]);
  for (const dx of pr.doors.slice(1)) {
    if (dx < c[c.length - 1]![0] + 0.15 || dx > c[0]![0] - 0.15) continue;
    paint.push(box(0.09, roofY - beltY, CABIN_W + 0.03, dx, (roofY + beltY) / 2, 0));
  }

  // Door seams and handles on the lower body.
  for (const dx of pr.doors) {
    trim.push(box(0.012, Math.max(0.1, beltY - B - 0.12), W + 0.012, dx, (beltY + B) / 2 + 0.02, 0));
  }
  for (const dx of pr.doors.slice(1)) chrome.push(box(0.12, 0.025, W + 0.03, dx + 0.12, beltY - 0.07, 0));
  if (pr.doors.length === 1) chrome.push(box(0.12, 0.025, W + 0.03, pr.doors[0]! - 0.2, beltY - 0.07, 0));

  // Bumpers, grille, sills.
  trim.push(box(0.16, 0.2, W * 0.97, pr.front - 0.02, B + 0.12, 0));
  trim.push(box(0.16, 0.2, W * 0.97, pr.rear + 0.02, B + 0.12, 0));
  trim.push(box(0.04, 0.14, W * 0.42, pr.front + 0.005, pr.headY - 0.02, 0));
  trim.push(box(2 * wx - 2 * r - 0.1, 0.06, W + 0.01, 0, B + 0.03, 0));
  // Wheel-arch liners (dark, so arches don't show sky through the body).
  for (const sx of [-wx, wx]) {
    trim.push(new CylinderGeometry(r - 0.02, r - 0.02, W - 0.12, 14, 1, true, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2).translate(sx, B, 0));
  }

  // Mirrors (body colour on dark stalks).
  for (const sz of [-1, 1]) {
    paint.push(box(0.09, 0.08, 0.1, c[0]![0] - 0.2, c[0]![1] + 0.1, sz * (W / 2 + 0.05)));
    trim.push(box(0.04, 0.03, 0.08, c[0]![0] - 0.18, c[0]![1] + 0.07, sz * (W / 2 - 0.01)));
  }

  // Lights.
  const head: BufferGeometry[] = [];
  const tail: BufferGeometry[] = [];
  for (const sz of [-1, 1]) {
    head.push(box(0.08, 0.1, 0.34, pr.front - 0.015, pr.headY, sz * (W / 2 - 0.3)));
    tail.push(box(0.06, 0.12, 0.38, pr.rear + 0.012, pr.tailY, sz * (W / 2 - 0.27)));
  }
  const plate = merge([
    box(0.015, 0.11, 0.42, pr.front + 0.065, B + 0.14, 0),
    box(0.015, 0.11, 0.42, pr.rear - 0.065, pr.cargo ? B + 0.35 : B + 0.3, 0),
  ]);

  let cargo: BufferGeometry | undefined;
  if (pr.cargo) {
    const cg = pr.cargo;
    const sh = new Shape();
    sh.moveTo(cg.x0, B + 0.12);
    sh.lineTo(cg.x1, B + 0.12);
    sh.lineTo(cg.x1, cg.top);
    sh.lineTo(cg.x0, cg.top);
    sh.closePath();
    cargo = merge([extrude(sh, W + 0.06)]);
    trim.push(box(0.03, cg.top - B - 0.2, 0.03, cg.x0 - 0.01, (cg.top + B) / 2, 0));
  }

  return {
    paint: merge(paint),
    glass: merge(glass),
    trim: merge(trim),
    chrome: merge(chrome.length ? chrome : [box(0.01, 0.01, 0.01, 0, -0.4, 0)]),
    head: merge(head),
    tail: merge(tail),
    plate,
    cargo,
  };
}

function kit(style: Style): CarKit {
  let k = kits.get(style);
  if (!k) kits.set(style, (k = buildKit(style)));
  return k;
}

/* Shared materials ------------------------------------------------- */

const paints = new Map<string, MeshPhysicalMaterial>();
function paintMaterial(color: string) {
  let m = paints.get(color);
  if (!m) {
    const c = new Color(color);
    const hsl = { h: 0, s: 0, l: 0 };
    c.getHSL(hsl);
    m = new MeshPhysicalMaterial({
      color: c,
      metalness: hsl.s < 0.1 && hsl.l > 0.4 && hsl.l < 0.8 ? 0.7 : 0.45,
      roughness: 0.32,
      clearcoat: 1,
      clearcoatRoughness: 0.08,
    });
    paints.set(color, m);
  }
  return m;
}

const MAT = {
  glass: new MeshPhysicalMaterial({
    color: '#1b2631',
    metalness: 0.2,
    roughness: 0.04,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    side: DoubleSide,
  }),
  trim: new MeshStandardMaterial({ color: '#16181b', roughness: 0.75, metalness: 0.1, side: DoubleSide }),
  chrome: new MeshStandardMaterial({ color: '#d6d9dd', roughness: 0.2, metalness: 1 }),
  plate: new MeshStandardMaterial({ color: '#f1f1e8', roughness: 0.6 }),
  headDay: new MeshStandardMaterial({ color: '#f4f6f8', emissive: '#fff4d6', emissiveIntensity: 0.25, roughness: 0.1, metalness: 0.4 }),
  headNight: new MeshStandardMaterial({ color: '#ffffff', emissive: '#fff1c8', emissiveIntensity: 4, roughness: 0.1 }),
  tailDay: new MeshStandardMaterial({ color: '#7a0b0b', emissive: '#ff1a1a', emissiveIntensity: 0.25, roughness: 0.2 }),
  tailNight: new MeshStandardMaterial({ color: '#a01010', emissive: '#ff2020', emissiveIntensity: 2.2, roughness: 0.2 }),
  taxiSign: new MeshStandardMaterial({ color: '#fff6d0', emissive: '#ffcc33', emissiveIntensity: 0.3 }),
  taxiSignNight: new MeshStandardMaterial({ color: '#fff6d0', emissive: '#ffcc33', emissiveIntensity: 2 }),
  checker: new MeshStandardMaterial({ color: '#111111', roughness: 0.6 }),
};

const CARGO_COLORS = ['#f2f2ee', '#f2f2ee', '#e8e3d3', '#d9dde2', '#c8302c', '#2c5aa0', '#f0c419'];

function hashString(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Which body style a (model, colour) pair gets: models keep their gameplay meaning, looks vary. */
function styleFor(model: CarModel, color: string): Style {
  const h = hashString(color);
  switch (model) {
    case 'sedan':
      return h % 3 === 0 ? 'suv' : 'sedan';
    case 'van':
      return h % 2 === 0 ? 'boxvan' : 'minivan';
    case 'hatch':
      return 'hatch';
    case 'sport':
      return 'sport';
    case 'taxi':
      return 'sedan';
  }
}

const taxiSignGeo = new BoxGeometry(0.22, 0.16, 0.62);
const taxiStripeGeo = new BoxGeometry(2.6, 0.06, W + 0.012).translate(0, 0.02, 0);

/** Low-poly car body (no wheels). Origin = chassis centre, forward = +x. */
/** Chassis centre height above the ground (wheels on the road), used to place model bodies. */
const RIDE_HEIGHT = 0.78;

/**
 * Car body. Uses a realistic model (car-models.tsx) once loaded, the procedural body until then.
 * `police` picks the patrol-car models (their own livery).
 */
export function CarBody({ color, model, police = false, file }: { color: string; model: CarModel; police?: boolean; file?: string }) {
  const cars = useCarModels();
  const real = useCarBody(cars, police ? 'police' : model, color, RIDE_HEIGHT, file);
  if (real) {
    return (
      <>
        <group position-y={real.offsetY} scale={real.scale}>
          <primitive object={real.body} />
        </group>
        <HeadlightBeam />
      </>
    );
  }
  return (
    <>
      <ProceduralCarBody color={color} model={model} />
      <HeadlightBeam />
    </>
  );
}

/**
 * Headlights on the road ahead at dusk and night: one shared trapezoid decal (car frame, forward
 * = +x) laid on the ground, additive (see scene/glow.ts). Shared geometry/material for every car.
 */
let beam: { geo: BufferGeometry; mat: MeshBasicMaterial } | null = null;
function beamParts() {
  if (beam) return beam;
  const y = -RIDE_HEIGHT + 0.07;
  const x0 = 2.1;
  const x1 = 17;
  const w0 = 0.85;
  const w1 = 4.6;
  const pos = [x0, y, -w0, x0, y, w0, x1, y, w1, x0, y, -w0, x1, y, w1, x1, y, -w1];
  const uv = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1];
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  geo.computeBoundingSphere();
  const mat = glowMaterial(linearGlow(), '#fff0d2');
  mat.side = DoubleSide;
  beam = { geo, mat };
  return beam;
}

function HeadlightBeam() {
  const time = useGame((st) => st.time);
  const parts = beamParts();
  const strength = time === 'night' ? 0.5 : time === 'dusk' ? 0.2 : 0;
  // A wet road throws the beam back much brighter (shared material: every car sets the same value).
  useFrame(() => void (parts.mat.opacity = strength * (1 + 0.6 * sharedUniforms.uWet.value)));
  if (!strength) return null;
  return <mesh geometry={parts.geo} material={parts.mat} renderOrder={-1} />;
}

/** True once realistic car models are in use (their wheels are part of the model). */
export function useRealCars() {
  return useCarModels() !== null;
}

function ProceduralCarBody({ color, model }: { color: string; model: CarModel }) {
  const style = styleFor(model, color);
  const k = kit(style);
  const night = useGame((st) => st.time !== 'day');
  const paint = paintMaterial(model === 'taxi' ? '#f2c12e' : color);
  const cargoMat = useMemo(
    () => (k.cargo ? paintMaterial(CARGO_COLORS[hashString(color + 'cargo') % CARGO_COLORS.length]!) : null),
    [k.cargo, color],
  );
  const roofY = Math.max(...PROFILES.sedan.cabin.map((p) => p[1]));
  return (
    <group>
      <mesh geometry={k.paint} material={paint} castShadow receiveShadow />
      <mesh geometry={k.glass} material={MAT.glass} />
      <mesh geometry={k.trim} material={MAT.trim} castShadow />
      <mesh geometry={k.chrome} material={MAT.chrome} />
      <mesh geometry={k.plate} material={MAT.plate} />
      <mesh geometry={k.head} material={night ? MAT.headNight : MAT.headDay} />
      <mesh geometry={k.tail} material={night ? MAT.tailNight : MAT.tailDay} />
      {k.cargo && cargoMat && <mesh geometry={k.cargo} material={cargoMat} castShadow receiveShadow />}
      {model === 'taxi' && (
        <>
          <mesh geometry={taxiSignGeo} material={night ? MAT.taxiSignNight : MAT.taxiSign} position={[-0.25, roofY + BEVEL_S + 0.09, 0]} castShadow />
          <mesh geometry={taxiStripeGeo} material={MAT.checker} position={[-0.2, -0.12, 0]} />
        </>
      )}
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* Wheels                                                              */
/* ------------------------------------------------------------------ */

const TYRE_W = 0.24;
const tyreGeo = new CylinderGeometry(CAR.wheelRadius, CAR.wheelRadius, TYRE_W, 20).rotateX(Math.PI / 2);
const sidewallGeo = new CylinderGeometry(CAR.wheelRadius * 0.93, CAR.wheelRadius * 0.93, TYRE_W + 0.012, 20).rotateX(Math.PI / 2);
const tyreMat = new MeshStandardMaterial({ color: '#141414', roughness: 0.95 });
const sidewallMat = new MeshStandardMaterial({ color: '#1e1e1e', roughness: 0.85 });
const rimMat = new MeshStandardMaterial({ color: '#c5c9ce', roughness: 0.25, metalness: 0.95 });

/** Rim with five spokes and a hub, on the outer face of the wheel (side = +1 for +z). */
function rimGeometry(side: 1 | -1) {
  const z = side * (TYRE_W / 2 + 0.008);
  const parts: BufferGeometry[] = [
    new CylinderGeometry(0.235, 0.235, 0.02, 20, 1, true).rotateX(Math.PI / 2).translate(0, 0, z),
    new CylinderGeometry(0.06, 0.07, 0.04, 10).rotateX(Math.PI / 2).translate(0, 0, z),
  ];
  for (let i = 0; i < 5; i++) {
    parts.push(new BoxGeometry(0.2, 0.045, 0.02).translate(0.12, 0, 0).rotateZ((i / 5) * Math.PI * 2).translate(0, 0, z));
  }
  return merge(parts);
}
const rimGeo = { 1: rimGeometry(1), [-1]: rimGeometry(-1) } as Record<1 | -1, BufferGeometry>;

/** A wheel whose group rotates about z (axle) for rolling and y for steering. */
export const Wheel = forwardRef<Group, { side: 1 | -1; visible?: boolean }>(function Wheel({ side, visible = true }, ref) {
  return (
    <group ref={ref} visible={visible}>
      <mesh geometry={tyreGeo} material={tyreMat} castShadow />
      <mesh geometry={sidewallGeo} material={sidewallMat} />
      <mesh geometry={rimGeo[side]} material={rimMat} />
    </group>
  );
});

/** Static wheels for cars that aren't physically simulated (NPC traffic). */
export function StaticWheels() {
  const real = useRealCars();
  const y = CAR.wheelY - CAR.suspensionRest * 0.6;
  if (real) return null;
  return (
    <>
      {(
        [
          [CAR.wheelX, CAR.wheelZ, 1],
          [CAR.wheelX, -CAR.wheelZ, -1],
          [-CAR.wheelX, CAR.wheelZ, 1],
          [-CAR.wheelX, -CAR.wheelZ, -1],
        ] as const
      ).map(([x, z, side]) => (
        <group key={`${x},${z}`} position={[x, y, z]}>
          <Wheel side={side} />
        </group>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* People                                                              */
/* ------------------------------------------------------------------ */

/** Low-poly person. `legs`/`arms` refs let the owner animate walking. Facing +x. */
export interface PersonParts {
  root: Group | null;
  legL: Group | null;
  legR: Group | null;
  armL: Group | null;
  armR: Group | null;
  /** Skeleton of the realistic (Mixamo) body when it's in use. */
  rig?: HumanRig | null;
  /** Motion-capture animator of that body (null for models without clips / the simple body). */
  anim?: HumanAnimator | null;
}

const HAIR = ['#1b1410', '#2d1d12', '#4a3020', '#6b4a2b', '#a87b4f', '#d6b37a', '#8c8c8c', '#2a2a2a'];
const SHOES = ['#1a1a1a', '#3b2a1e', '#e8e8e8', '#5a4636', '#22252b'];
const BAGS = ['#3a2a1e', '#1c1c1c', '#7a4a2a', '#2f3e57', '#8a2e2e'];

const G = {
  torso: new CapsuleGeometry(0.17, 0.3, 4, 10).scale(0.72, 1, 1.15),
  hips: new BoxGeometry(0.22, 0.16, 0.34),
  neck: new CylinderGeometry(0.05, 0.055, 0.1, 8),
  head: new SphereGeometry(0.11, 14, 12).scale(1.02, 1.15, 0.95),
  hairShort: new SphereGeometry(0.118, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(1.05, 1.15, 1.0),
  hairLong: new CapsuleGeometry(0.12, 0.16, 4, 10).scale(1.0, 1.0, 1.02),
  cap: new SphereGeometry(0.122, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.45),
  brim: new BoxGeometry(0.12, 0.015, 0.16),
  upperArm: new CapsuleGeometry(0.052, 0.26, 3, 8),
  foreArm: new CapsuleGeometry(0.045, 0.22, 3, 8),
  hand: new SphereGeometry(0.048, 8, 6),
  thigh: new CapsuleGeometry(0.075, 0.34, 3, 8),
  shin: new CapsuleGeometry(0.06, 0.34, 3, 8),
  shoe: new BoxGeometry(0.25, 0.08, 0.11),
  skirt: new CylinderGeometry(0.17, 0.26, 0.42, 12),
  coat: new CylinderGeometry(0.2, 0.24, 0.5, 10).scale(0.75, 1, 1.05),
  bag: new BoxGeometry(0.26, 0.24, 0.08),
  strap: new BoxGeometry(0.03, 0.5, 0.02),
};

const personMats = new Map<string, MeshStandardMaterial>();
function cloth(color: string, roughness = 0.9) {
  const key = `${color}:${roughness}`;
  let m = personMats.get(key);
  if (!m) personMats.set(key, (m = new MeshStandardMaterial({ color, roughness })));
  return m;
}

interface Look {
  hair: string;
  hairStyle: 'short' | 'long' | 'bald' | 'cap';
  skirt: boolean;
  coat: boolean;
  bag: boolean;
  shoes: string;
  bagColor: string;
  scale: number;
}

function lookFor(seed: string): Look {
  const h = hashString(seed);
  const pick = <T,>(xs: T[], salt: number) => xs[Math.floor(((h >>> salt) % 997) / 997 * xs.length)]!;
  const styles: Look['hairStyle'][] = ['short', 'short', 'long', 'long', 'bald', 'cap'];
  const hairStyle = pick(styles, 3);
  return {
    hair: pick(HAIR, 5),
    hairStyle,
    skirt: hairStyle === 'long' && (h >>> 9) % 3 === 0,
    coat: (h >>> 11) % 4 === 0,
    bag: (h >>> 13) % 3 === 0,
    shoes: pick(SHOES, 7),
    bagColor: pick(BAGS, 15),
    scale: 0.92 + ((h >>> 17) % 100) / 100 * 0.14,
  };
}

/**
 * A person, ~1.75 m, feet at y = 0, facing +x. Uses a realistic rigged character (Mixamo, see
 * people.tsx) once those models have loaded; the simple procedural body until then (or if missing).
 * `variant` picks the character; otherwise it's chosen from the colours (stable per person).
 */
export function Person({
  parts,
  shirt,
  pants,
  skin,
  variant,
}: {
  parts: PersonParts;
  shirt: string;
  pants: string;
  skin: string;
  variant?: string;
}) {
  const models = useHumans();
  const pick = variant ?? HUMAN_VARIANTS[hashString(shirt + pants + skin) % HUMAN_VARIANTS.length]!;
  const human = useHumanInstance(models, pick);
  useEffect(() => {
    parts.rig = human?.rig ?? null;
    parts.anim = human?.anim ?? null;
  }, [human, parts]);
  if (human) {
    return (
      <group ref={(g) => void (parts.root = g)}>
        {/* Mixamo characters face +z: turn them to face the game's +x. */}
        <group rotation-y={Math.PI / 2} scale={human.scale} position-y={human.footY}>
          <primitive object={human.body} />
        </group>
      </group>
    );
  }
  return <SimplePerson parts={parts} shirt={shirt} pants={pants} skin={skin} />;
}

/** Simple procedural person (fallback). Legs pivot at the hip, arms at the shoulder. */
function SimplePerson({ parts, shirt, pants, skin }: { parts: PersonParts; shirt: string; pants: string; skin: string }) {
  const look = useMemo(() => lookFor(shirt + pants + skin), [shirt, pants, skin]);
  const mShirt = cloth(shirt);
  const mPants = cloth(pants);
  const mSkin = cloth(skin, 0.7);
  const mHair = cloth(look.hair, 0.8);
  const mShoe = cloth(look.shoes, 0.6);
  const mCoat = cloth(new Color(pants).lerp(new Color('#3a3a3a'), 0.4).getStyle(), 0.85);
  const legMat = look.skirt ? mSkin : mPants;
  return (
    <group ref={(g) => void (parts.root = g)}>
      <group scale={look.scale}>
        {/* Torso, hips, neck, head */}
        <mesh geometry={G.torso} material={mShirt} position={[0, 1.22, 0]} castShadow />
        <mesh geometry={G.hips} material={look.skirt ? mShirt : mPants} position={[0, 0.94, 0]} castShadow />
        {look.coat && <mesh geometry={G.coat} material={mCoat} position={[0, 1.08, 0]} castShadow />}
        {look.skirt && <mesh geometry={G.skirt} material={mPants} position={[0, 0.78, 0]} castShadow />}
        <mesh geometry={G.neck} material={mSkin} position={[0, 1.52, 0]} />
        <mesh geometry={G.head} material={mSkin} position={[0.005, 1.64, 0]} castShadow />
        {look.hairStyle === 'short' && <mesh geometry={G.hairShort} material={mHair} position={[-0.01, 1.655, 0]} />}
        {look.hairStyle === 'long' && <mesh geometry={G.hairLong} material={mHair} position={[-0.03, 1.6, 0]} />}
        {look.hairStyle === 'cap' && (
          <>
            <mesh geometry={G.cap} material={mShirt} position={[-0.005, 1.67, 0]} />
            <mesh geometry={G.brim} material={mShirt} position={[0.1, 1.69, 0]} />
          </>
        )}
        {look.bag && (
          <>
            <mesh geometry={G.bag} material={cloth(look.bagColor, 0.6)} position={[-0.02, 0.98, 0.25]} castShadow />
            <mesh geometry={G.strap} material={cloth(look.bagColor, 0.6)} position={[0, 1.25, 0.15]} rotation={[0.5, 0, 0]} />
          </>
        )}
        {/* Legs: pivot at the hip */}
        {([-1, 1] as const).map((s) => (
          <group key={`leg${s}`} position={[0, 0.92, s * 0.1]} ref={(g) => void (s < 0 ? (parts.legL = g) : (parts.legR = g))}>
            <mesh geometry={G.thigh} material={mPants} position={[0, -0.21, 0]} castShadow />
            <mesh geometry={G.shin} material={legMat} position={[0, -0.6, 0]} castShadow />
            <mesh geometry={G.shoe} material={mShoe} position={[0.05, -0.88, 0]} castShadow />
          </group>
        ))}
        {/* Arms: pivot at the shoulder */}
        {([-1, 1] as const).map((s) => (
          <group key={`arm${s}`} position={[0, 1.43, s * 0.23]} ref={(g) => void (s < 0 ? (parts.armL = g) : (parts.armR = g))}>
            <mesh geometry={G.upperArm} material={look.coat ? mCoat : mShirt} position={[0, -0.16, 0]} castShadow />
            <mesh geometry={G.foreArm} material={look.coat ? mCoat : mSkin} position={[0.02, -0.44, 0]} castShadow />
            <mesh geometry={G.hand} material={mSkin} position={[0.025, -0.62, 0]} />
          </group>
        ))}
      </group>
    </group>
  );
}

/**
 * Animate a person for this frame: the motion-capture animator when the body has one, otherwise
 * the procedural walk (`phase` advanced by the caller, `walkSpeed` = speed of a full walk).
 */
export function animatePerson(parts: PersonParts, dt: number, input: AnimInput, phase: number, walkSpeed = 1.5) {
  if (parts.anim) {
    parts.anim.update(dt, input);
    return;
  }
  animateWalk(parts, phase, Math.min(1, input.speed / walkSpeed), Math.max(0, Math.min(1, (input.speed - walkSpeed) / (walkSpeed * 2))));
}

/** Swing legs/arms for a walk cycle. `phase` in radians, `amount` 0..1, `run` 0..1. */
/** Seated on a motorbike (see poseRider); the simple procedural body just bends its legs. */
export function animateRide(parts: PersonParts) {
  if (parts.rig) {
    poseRider(parts.rig);
    return;
  }
  if (parts.legL) parts.legL.rotation.z = 1.3;
  if (parts.legR) parts.legR.rotation.z = 1.3;
  if (parts.armL) parts.armL.rotation.z = 1.1;
  if (parts.armR) parts.armR.rotation.z = 1.1;
}

export function animateWalk(parts: PersonParts, phase: number, amount: number, run = 0) {
  if (parts.rig) {
    poseHuman(parts.rig, phase, amount, run);
    return;
  }
  const a = Math.sin(phase) * 0.6 * amount;
  if (parts.legL) parts.legL.rotation.z = a;
  if (parts.legR) parts.legR.rotation.z = -a;
  if (parts.armL) parts.armL.rotation.z = -a * 0.8;
  if (parts.armR) parts.armR.rotation.z = a * 0.8;
}
