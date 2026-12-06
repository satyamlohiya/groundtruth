'use client';

import { prof } from '../prof';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { RigidBody, TrimeshCollider } from '@react-three/rapier';
import { mergedColliders } from './colliders';
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  Euler,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
  type Material,
  type PointLight,
} from 'three';
import { hash01, type Vec2, type World } from '@groundtruth/osm';
import { buildSignals, lightAt, setSignals, signalClock, type Signals } from '../signals';
import { runtime } from '../runtime';
import { sharedUniforms } from './materials';
import { glowMaterial, radialGlow } from './glow';
import { LampReflections } from './wet';
import { layoutInput, type Placement, type PropLayout, type SignPlacement } from './props/layout';
import { layoutPropsOffThread } from '../tile-worker-client';
import { drawSignFace, faceSize, silhouette } from './props/sign-faces';
import { groundY } from '../terrain';
import { BIKE_VARIANTS, BIN_KINDS, bikeVariant, usePropModels, type PropKind, type PropModel } from './prop-models';
import { applyKnock, falling, isKnocked, isTaken, knock, knockState, KNOCK, parked, type KnockKind } from './props/knock';
import { PROP_GROUPS } from '../groups';
import { CAR } from '../entities/models';
import { damageCar } from '../wanted';
import { gameAudio } from '../audio';
import { useGame } from '../store';

/* ------------------------------------------------------------------ */
/* Shared geometries / materials                                       */
/* ------------------------------------------------------------------ */

const metal = new MeshStandardMaterial({ color: '#3b3f44', roughness: 0.45, metalness: 0.7 });
const darkMetal = new MeshStandardMaterial({ color: '#1e2124', roughness: 0.5, metalness: 0.6 });
const lampHead = new MeshStandardMaterial({ color: '#d9d4c7', roughness: 0.4, emissive: new Color('#ffd7a0'), emissiveIntensity: 0 });
const wood = new MeshStandardMaterial({ color: '#8b5e3c', roughness: 0.85 });
const binGreen = new MeshStandardMaterial({ color: '#2e4636', roughness: 0.6, metalness: 0.3 });
const hydrantRed = new MeshStandardMaterial({ color: '#b3261e', roughness: 0.45, metalness: 0.3 });
const bollardMat = new MeshStandardMaterial({ color: '#2b2d30', roughness: 0.5, metalness: 0.5 });
const bandMat = new MeshStandardMaterial({ color: '#e8e2c8', roughness: 0.4, emissive: new Color('#fff2c0'), emissiveIntensity: 0 });
const glass = new MeshPhysicalMaterial({ color: '#cfe3ea', roughness: 0.05, metalness: 0, transmission: 0, transparent: true, opacity: 0.28, depthWrite: false });
const adPanel = new MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.3, emissive: new Color('#fff6e0'), emissiveIntensity: 0.15 });
const stopSign = new MeshStandardMaterial({ color: '#c8102e', roughness: 0.4 });
const signalLamp = new MeshBasicMaterial({ toneMapped: false });

const cyl = (rt: number, rb: number, h: number, seg = 8) => new CylinderGeometry(rt, rb, h, seg);
const box = (x: number, y: number, z: number) => new BoxGeometry(x, y, z);

interface Part {
  geometry: BufferGeometry;
  material: Material;
  /** Local offset (x faces the prop's yaw). */
  at: [number, number, number];
  /** Optional local rotation (radians, XYZ). */
  rot?: [number, number, number];
  shadow?: boolean;
}

const LAMP: Part[] = [
  { geometry: cyl(0.17, 0.21, 0.5), material: darkMetal, at: [0, 0.25, 0] },
  { geometry: cyl(0.065, 0.1, 7), material: metal, at: [0, 3.5, 0], shadow: true },
  { geometry: box(1.9, 0.07, 0.07), material: metal, at: [0.95, 6.97, 0] },
  { geometry: box(0.75, 0.13, 0.32), material: lampHead, at: [1.8, 6.9, 0], shadow: true },
];

const SIGNAL: Part[] = [
  { geometry: cyl(0.07, 0.09, 4.2), material: darkMetal, at: [0, 2.1, 0], shadow: true },
  { geometry: box(0.32, 1.05, 0.38), material: darkMetal, at: [0.12, 3.62, 0], shadow: true },
  { geometry: box(0.03, 1.25, 0.58), material: darkMetal, at: [-0.06, 3.62, 0] },
  // Small push-button box for pedestrians.
  { geometry: box(0.14, 0.22, 0.12), material: binGreen, at: [0.1, 1.15, 0] },
];

const BENCH: Part[] = [
  { geometry: box(0.46, 0.06, 1.7), material: wood, at: [0, 0.46, 0], shadow: true },
  { geometry: box(0.06, 0.42, 1.7), material: wood, at: [-0.23, 0.76, 0], rot: [0, 0, -0.12] },
  { geometry: box(0.42, 0.46, 0.06), material: darkMetal, at: [0, 0.23, 0.72] },
  { geometry: box(0.42, 0.46, 0.06), material: darkMetal, at: [0, 0.23, -0.72] },
];

const BIN: Part[] = [
  { geometry: cyl(0.25, 0.22, 0.9, 12), material: binGreen, at: [0, 0.45, 0], shadow: true },
  { geometry: cyl(0.28, 0.28, 0.06, 12), material: darkMetal, at: [0, 0.93, 0] },
];

const HYDRANT: Part[] = [
  { geometry: cyl(0.2, 0.22, 0.08, 10), material: hydrantRed, at: [0, 0.04, 0] },
  { geometry: cyl(0.14, 0.16, 0.6, 10), material: hydrantRed, at: [0, 0.34, 0], shadow: true },
  { geometry: new SphereGeometry(0.15, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), material: hydrantRed, at: [0, 0.64, 0] },
  { geometry: cyl(0.06, 0.06, 0.48, 8), material: darkMetal, at: [0, 0.44, 0], rot: [Math.PI / 2, 0, 0] },
  { geometry: cyl(0.07, 0.07, 0.18, 8), material: darkMetal, at: [0.14, 0.44, 0], rot: [0, 0, Math.PI / 2] },
];

const BOLLARD: Part[] = [
  { geometry: cyl(0.08, 0.1, 0.95, 10), material: bollardMat, at: [0, 0.475, 0], shadow: true },
  { geometry: cyl(0.085, 0.085, 0.07, 10), material: bandMat, at: [0, 0.82, 0] },
];

const SHELTER: Part[] = [
  { geometry: box(1.7, 0.08, 3.6), material: metal, at: [0, 2.55, 0], shadow: true },
  { geometry: box(0.03, 2.1, 3.3), material: glass, at: [-0.72, 1.3, 0] },
  { geometry: box(1.35, 2.1, 0.03), material: glass, at: [-0.05, 1.3, -1.68] },
  { geometry: box(1.35, 1.9, 0.08), material: adPanel, at: [-0.05, 1.25, 1.68] },
  { geometry: cyl(0.04, 0.04, 2.5), material: metal, at: [0.75, 1.25, 1.72] },
  { geometry: cyl(0.04, 0.04, 2.5), material: metal, at: [0.75, 1.25, -1.72] },
  { geometry: cyl(0.04, 0.04, 2.5), material: metal, at: [-0.75, 1.25, 1.72] },
  { geometry: cyl(0.04, 0.04, 2.5), material: metal, at: [-0.75, 1.25, -1.72] },
  { geometry: box(0.38, 0.05, 2.2), material: wood, at: [-0.48, 0.48, 0] },
  // Stop sign pole beside the shelter.
  { geometry: cyl(0.04, 0.04, 2.9), material: metal, at: [0.85, 1.45, 2.4] },
  { geometry: cyl(0.25, 0.25, 0.04, 16), material: stopSign, at: [0.85, 2.75, 2.4], rot: [0, 0, Math.PI / 2] },
];

/* ---- Squares and parks (simple stand-ins while the models load or if they're missing) ---- */

const stone = new MeshStandardMaterial({ color: '#a9a49a', roughness: 0.85 });
const bronze = new MeshStandardMaterial({ color: '#4d5f55', roughness: 0.45, metalness: 0.6 });
const water = new MeshStandardMaterial({ color: '#4f7c8a', roughness: 0.05, metalness: 0.2 });
const flowers = new MeshStandardMaterial({ color: '#6b4a8c', roughness: 0.9 });

const STATUE: Part[] = [
  { geometry: box(1, 1.1, 1), material: stone, at: [0, 0.55, 0], shadow: true },
  { geometry: box(0.8, 0.9, 0.5), material: bronze, at: [0, 1.55, 0], shadow: true },
  { geometry: new SphereGeometry(0.3, 12, 8), material: bronze, at: [0, 2.3, 0], shadow: true },
];

const FOUNTAIN: Part[] = [
  { geometry: cyl(2.8, 2.8, 0.6, 16), material: stone, at: [0, 0.3, 0], shadow: true },
  { geometry: cyl(2.55, 2.55, 0.05, 16), material: water, at: [0, 0.55, 0] },
  { geometry: cyl(0.25, 0.35, 2.2, 10), material: stone, at: [0, 1.4, 0], shadow: true },
  { geometry: cyl(0.9, 0.5, 0.25, 12), material: stone, at: [0, 1.5, 0], shadow: true },
];

const PLANTER: Part[] = [
  { geometry: box(0.6, 0.8, 0.6), material: stone, at: [0, 0.4, 0], shadow: true },
  { geometry: cyl(0.4, 0.25, 0.45, 12), material: stone, at: [0, 1.02, 0], shadow: true },
  { geometry: new SphereGeometry(0.36, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), material: flowers, at: [0, 1.2, 0] },
];

/** Parked two-wheelers are small: drawn only this close, and not at all without their models. */
const BIKE_DRAW_DISTANCE = 80;

/* ---- Real traffic signs (Mapillary): a pole plus a drawn plate per sign type ---- */

const SIGN_POLE: Part[] = [{ geometry: cyl(0.035, 0.035, 2.7), material: metal, at: [0, 1.35, 0], shadow: true }];
const SIGN_Y = 2.3;
const signBack = new MeshStandardMaterial({ color: '#8d9196', roughness: 0.5, metalness: 0.6, alphaTest: 0.5 });
const faceParts = new Map<string, Part[]>();

/** Front (faces +x) and metal back of a sign plate, drawn once per face type and shared. */
function signParts(face: string): Part[] {
  let parts = faceParts.get(face);
  if (parts) return parts;
  const [w, h] = faceSize(face);
  const canvas = drawSignFace(face);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = 4;
  const back = signBack.clone();
  back.alphaMap = new CanvasTexture(silhouette(canvas));
  const plane = new PlaneGeometry(w, h);
  const y = SIGN_Y + (h > 0.5 ? 0.1 : 0);
  parts = [
    { geometry: plane, material: new MeshStandardMaterial({ map, roughness: 0.35, alphaTest: 0.5 }), at: [0.045, y, 0], rot: [0, Math.PI / 2, 0], shadow: true },
    { geometry: plane, material: back, at: [0.04, y, 0], rot: [0, -Math.PI / 2, 0] },
  ];
  faceParts.set(face, parts);
  return parts;
}

function RealSigns({ signs }: { signs: SignPlacement[] }) {
  const byFace = useMemo(() => {
    const m = new Map<string, SignPlacement[]>();
    for (const s of signs) {
      let list = m.get(s.face);
      if (!list) m.set(s.face, (list = []));
      list.push(s);
    }
    return [...m];
  }, [signs]);
  return (
    <>
      <PropSet parts={SIGN_POLE} items={signs} />
      {byFace.map(([face, items]) => (
        <PropSet key={face} parts={signParts(face)} items={items} />
      ))}
    </>
  );
}

/** Model parts for a prop kind (all cast shadows), or the procedural parts while loading / if missing. */
function modelParts(model: PropModel | undefined, fallback: Part[]): Part[] {
  if (!model) return fallback;
  return model.parts.map(({ geometry, material }) => ({ geometry, material, at: [0, 0, 0], shadow: true }));
}

const lensGeo = box(0.55, 0.03, 0.26);

/** Default lamp head (procedural lamp): 1.8 m out along the arm, 6.75 m up. */
const PROC_HEAD = new Vector3(1.8, 6.75, 0);

/* ------------------------------------------------------------------ */
/* Instancing                                                          */
/* ------------------------------------------------------------------ */

const m4 = new Matrix4();
const local = new Matrix4();
const q = new Quaternion();
const e = new Euler();
const one = new Vector3(1, 1, 1);
const v = new Vector3();

function propMatrix(pl: Placement, part: Part, out: Matrix4) {
  out.compose(v.set(pl.p[0], groundY(pl.p[0], pl.p[1]), pl.p[1]), q.setFromEuler(e.set(0, pl.yaw, 0)), one);
  local.compose(v.set(...part.at), q.setFromEuler(e.set(...(part.rot ?? [0, 0, 0]))), one);
  out.multiply(local);
  applyKnock(pl, groundY(pl.p[0], pl.p[1]), out);
  return out;
}

/** One InstancedMesh per part of a prop kind. */
function PropSet({ parts, items, from = 0, to = PROP_DRAW_DISTANCE }: { parts: Part[]; items: Placement[]; from?: number; to?: number }) {
  if (items.length === 0) return null;
  return (
    <>
      {parts.map((part, i) => (
        <PartInstances key={i} part={part} items={items} from={from} to={to} />
      ))}
    </>
  );
}

/**
 * Detailed model up close, the simple procedural version further out (a lamp model is ~2500
 * triangles, the procedural one ~100). Without a model (still loading / missing) only the simple one.
 */
function LodPropSet({ model, simple, items }: { model: Part[]; simple: Part[]; items: Placement[] }) {
  if (model === simple) return <PropSet parts={simple} items={items} />;
  return (
    <>
      <PropSet parts={model} items={items} to={PROP_DETAIL_DISTANCE} />
      <PropSet parts={simple} items={items} from={PROP_DETAIL_DISTANCE} />
    </>
  );
}

/** Street furniture is only drawn this close to the player (it's lost in the fog further out anyway). */
const PROP_DRAW_DISTANCE = 160;
/** Detailed prop models within this distance, simple shapes beyond. */
const PROP_DETAIL_DISTANCE = 45;
/** Re-pick the drawn instances after moving this far. */
const PROP_REFRESH_MOVE = 12;

/**
 * One part of a prop kind, instanced. Detailed models × thousands of placements across the loaded
 * map would be tens of millions of triangles (drawn again for shadows and AO), so only the
 * instances near the player are kept in the buffer.
 */
function PartInstances({ part, items, from, to }: { part: Part; items: Placement[]; from: number; to: number }) {
  const ref = useRef<InstancedMesh>(null);
  const matrices = useMemo(() => items.map((pl) => propMatrix(pl, part, new Matrix4())), [items, part]);
  const last = useRef({ x: Infinity, z: Infinity, knocks: knockState.version });
  const refresh = (force: boolean) => {
    const mesh = ref.current;
    if (!mesh) return;
    const f = runtime.focus;
    const knocked = knockState.version !== last.current.knocks || falling();
    if (!force && !knocked && Math.hypot(f.x - last.current.x, f.z - last.current.z) < PROP_REFRESH_MOVE) return;
    last.current = { x: f.x, z: f.z, knocks: knockState.version };
    const lo2 = from * from;
    const hi2 = to * to;
    let k = 0;
    for (let i = 0; i < items.length; i++) {
      const p = items[i]!.p;
      const d2 = (p[0] - f.x) ** 2 + (p[1] - f.z) ** 2;
      if (d2 >= lo2 && d2 < hi2 && !isTaken(items[i]!)) mesh.setMatrixAt(k++, isKnocked(items[i]!) ? propMatrix(items[i]!, part, m4) : matrices[i]!);
    }
    mesh.count = k;
    // An empty instanced mesh still costs a draw call (and a shadow one): hide it.
    mesh.visible = k > 0;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  };
  useLayoutEffect(() => refresh(true), [matrices, from, to]); // eslint-disable-line react-hooks/exhaustive-deps
  useFrame(() => refresh(false));
  return <instancedMesh ref={ref} args={[part.geometry, part.material, items.length]} castShadow={!!part.shadow} receiveShadow frustumCulled />;
}

/* ------------------------------------------------------------------ */
/* Street props                                                        */
/* ------------------------------------------------------------------ */

const ON = { red: new Color('#ff2a14').multiplyScalar(2.2), amber: new Color('#ffad00').multiplyScalar(2.2), green: new Color('#1dff6a').multiplyScalar(2) };
const inv = new Quaternion();
const rel = new Vector3();
const OFF = { red: new Color('#2a0b08'), amber: new Color('#2a1d05'), green: new Color('#062a12') };
const LAMP_LIGHTS = 6;
const EMPTY_LAYOUT: PropLayout = {
  lamps: [],
  signals: [],
  benches: [],
  bins: [],
  hydrants: [],
  bollards: [],
  shelters: [],
  signs: [],
  bicycles: [],
  scooters: [],
  motorbikes: [],
  planters: [],
  statues: [],
  fountains: [],
  markings: [],
};

export function StreetProps({ world }: { world: World }) {
  // Laid out in the worker (100-500 ms for a city, redone as tiles arrive); the previous layout stays
  // up meanwhile. Signals and layout are kept as a pair (signal heads index the junctions).
  const [{ layout, signals }, setLaid] = useState<{ layout: PropLayout; signals: Signals | null }>({ layout: EMPTY_LAYOUT, signals: null });
  useEffect(() => {
    let live = true;
    const sig = prof('buildSignals', () => buildSignals(world));
    void layoutPropsOffThread(layoutInput(world), sig.junctions).then((l) => {
      if (live) setLaid({ layout: l, signals: sig });
    });
    return () => {
      live = false;
    };
  }, [world]);
  const models = usePropModels();
  const sets = useMemo(() => {
    const get = (k: PropKind) => models?.[k];
    const lampModel = get('lamp');
    const head = lampModel?.head ?? PROC_HEAD;
    return {
      head,
      // Model lamps get a glowing lens under the head (the lampHead material lights up at night).
      lamp: lampModel ? [...modelParts(lampModel, LAMP), { geometry: lensGeo, material: lampHead, at: [head.x, head.y - 0.02, 0] as [number, number, number] }] : LAMP,
      bench: modelParts(get('bench'), BENCH),
      bin: modelParts(get('bin'), BIN),
      // Every bin design that loaded (the procedural one if none did).
      bins: BIN_KINDS.filter((k) => get(k)).map((k) => modelParts(get(k), BIN)),
      hydrant: modelParts(get('hydrant'), HYDRANT),
      shelter: modelParts(get('shelter'), SHELTER),
      bicycle: modelParts(get('bicycle'), []),
      // Every bike model that loaded, per kind.
      scooters: BIKE_VARIANTS.scooter.filter((k) => get(k)).map((k) => ({ kind: k, parts: modelParts(get(k), []) })),
      motorbikes: BIKE_VARIANTS.motorbike.filter((k) => get(k)).map((k) => ({ kind: k, parts: modelParts(get(k), []) })),
      planter: modelParts(get('planter'), PLANTER),
      statue: modelParts(get('statue'), STATUE),
      fountain: modelParts(get('fountain'), FOUNTAIN),
      shelterHalf: get('shelter') ? { x: get('shelter')!.size.x * 0.45, y: get('shelter')!.size.y / 2, z: get('shelter')!.size.z * 0.48 } : { x: 0.75, y: 1.3, z: 1.75 },
    };
  }, [models]);
  // One bin design per ~150 m neighbourhood: a street keeps one style, the city has several.
  const binsByDesign = useMemo(() => {
    const n = Math.max(1, sets.bins.length);
    const out: Placement[][] = Array.from({ length: n }, () => []);
    for (const b of layout.bins) out[Math.floor(hash01(Math.floor(b.p[0] / 150) * 7919 + Math.floor(b.p[1] / 150), 41) * n) % n]!.push(b);
    return out;
  }, [layout, sets]);
  // Parked bikes grouped by model (the same choice as when you get on one).
  const bikesByModel = useMemo(() => {
    const group = (kind: keyof typeof BIKE_VARIANTS, list: Placement[]) => {
      const out = new Map<string, Placement[]>();
      for (const pl of list) {
        const v = bikeVariant(kind, pl.p, models);
        let l = out.get(v);
        if (!l) out.set(v, (l = []));
        l.push(pl);
      }
      return out;
    };
    return { scooter: group('scooter', layout.scooters), motorbike: group('motorbike', layout.motorbikes) };
  }, [layout, models]);
  // Bumped when something is knocked over, so its collider goes too.
  const [knockVersion, setKnockVersion] = useState(0);
  const propColliders = useMemo(() => {
    const up = (list: Placement[]) => list.filter((l) => !isKnocked(l));
    void knockVersion;
    return mergedColliders(
      [
        ...up(layout.lamps).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.13, h: 7 })),
        ...up(layout.signals).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.12, h: 4.2 })),
        ...up(layout.hydrants).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.2, h: 0.8 })),
        ...up(layout.bollards).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.1, h: 0.96 })),
        ...up(layout.bins).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.25, h: 0.9 })),
        ...up(layout.signs).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.05, h: 2.7 })),
        ...up(layout.bicycles).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.3, h: 1 })),
        ...up(layout.scooters).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.4, h: 1.1 })),
        ...up(layout.motorbikes).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.45, h: 1.1 })),
        ...up(layout.planters).map((l) => ({ x: l.p[0], z: l.p[1], r: 0.4, h: 1.4 })),
      ],
      layout.shelters.map((l) => ({ x: l.p[0], z: l.p[1], hx: sets.shelterHalf.x, hy: sets.shelterHalf.y, hz: sets.shelterHalf.z, yaw: l.yaw })),
    );
  }, [layout, sets, knockVersion]);
  // Breakable props in an 8 m grid, for the car hit test.
  const breakables = useMemo(() => {
    const grid = new Map<string, { pl: Placement; kind: KnockKind }[]>();
    const add = (kind: KnockKind, list: Placement[]) => {
      for (const pl of list) {
        const key = `${Math.floor(pl.p[0] / 8)},${Math.floor(pl.p[1] / 8)}`;
        let cell = grid.get(key);
        if (!cell) grid.set(key, (cell = []));
        cell.push({ pl, kind });
      }
    };
    add('lamp', layout.lamps);
    add('signal', layout.signals);
    add('sign', layout.signs);
    add('bollard', layout.bollards);
    add('hydrant', layout.hydrants);
    add('bin', layout.bins);
    add('bench', layout.benches);
    add('bicycle', layout.bicycles);
    add('scooter', layout.scooters);
    add('motorbike', layout.motorbikes);
    add('planter', layout.planters);
    return grid;
  }, [layout]);
  // Statues and fountains are solid for cars too (not breakable).
  const monumentColliders = useMemo(
    () =>
      mergedColliders([
        ...layout.statues.map((l) => ({ x: l.p[0], z: l.p[1], r: 0.7, h: 4.2 })),
        ...layout.fountains.map((l) => ({ x: l.p[0], z: l.p[1], r: 2.4, h: 1.0 })),
      ]),
    [layout],
  );
  const markings = useMemo(() => markingGeometry(layout.markings), [layout]);
  const lampRef = useRef<InstancedMesh>(null);
  const lights = useRef<(PointLight | null)[]>([]);
  const lightUsed = useRef<boolean[]>([]);
  const fxLight = useRef<PointLight>(null);
  const lastPick = useRef(0);
  const lampHeads = useMemo(
    () =>
      layout.lamps.map((l) => {
        const c = Math.cos(l.yaw);
        const s = -Math.sin(l.yaw);
        const h = sets.head;
        return new Vector3(l.p[0] + c * h.x, groundY(l.p[0], l.p[1]) + h.y - 0.15, l.p[1] + s * h.x);
      }),
    [layout, sets],
  );
  const lampGeo = useMemo(() => new SphereGeometry(0.1, 8, 6), []);
  // Pools of warm light on the ground under every lamp at night (decals, see glow.ts).
  const poolRef = useRef<InstancedMesh>(null);
  const pool = useMemo(() => ({ geo: new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat: glowMaterial(radialGlow(), '#ffc489') }), []);
  useEffect(() => {
    const m = poolRef.current;
    if (!m) return;
    const mx = new Matrix4();
    lampHeads.forEach((h, i) => {
      const gy = groundY(h.x, h.z);
      mx.makeScale(11.5, 1, 11.5).setPosition(h.x, gy + 0.08, h.z);
      m.setMatrixAt(i, mx);
    });
    m.count = lampHeads.length;
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [lampHeads]);

  useEffect(() => {
    parked.motorbikes = layout.motorbikes;
    parked.scooters = layout.scooters;
    parked.bicycles = layout.bicycles;
  }, [layout]);
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') Object.assign((window as unknown as { __game: object }).__game, { props: layout, knocks: knockState });
  }, [layout]);
  useEffect(() => {
    setSignals(signals);
    return () => setSignals(null);
  }, [signals]);
  useEffect(() => () => markings.dispose(), [markings]);

  // Signal lamps: 3 per head (red, amber, green from the top), positions fixed, colours live.
  const placeSignalLamps = (initial: boolean) => {
    const mesh = lampRef.current;
    if (!mesh) return;
    const part: Part = { geometry: lampGeo, material: signalLamp, at: [0, 0, 0] };
    layout.signals.forEach((h, i) => {
      if (!initial && !isKnocked(h)) return;
      [0.33, 0, -0.33].forEach((dy, k) => {
        part.at = [0.29, 3.62 + dy, 0];
        mesh.setMatrixAt(i * 3 + k, propMatrix(h, part, m4));
        if (initial) mesh.setColorAt(i * 3 + k, OFF.red);
      });
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (initial && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
  };
  useLayoutEffect(() => placeSignalLamps(true), [layout, lampGeo]); // eslint-disable-line react-hooks/exhaustive-deps
  const lampKnocks = useRef(knockState.version);

  useFrame((_, dt) => {
    // Night: lamp heads and bollard bands glow; a few real lights follow the player.
    const night = sharedUniforms.uNight.value;
    lampHead.emissiveIntensity = night * 3.2;
    bandMat.emissiveIntensity = night * 0.8;
    adPanel.emissiveIntensity = 0.15 + night * 1.4;

    const mesh = lampRef.current;
    if (mesh && layout.signals.length) {
      const t = signalClock();
      if (lampKnocks.current !== knockState.version || falling()) {
        lampKnocks.current = knockState.version;
        placeSignalLamps(false);
      }
      layout.signals.forEach((h, i) => {
        const j = signals!.junctions[h.junction]!;
        // A knocked-over signal is dead.
        const state = isKnocked(h) ? 'off' : lightAt(j, h.group, t);
        mesh.setColorAt(i * 3, state === 'red' ? ON.red : OFF.red);
        mesh.setColorAt(i * 3 + 1, state === 'amber' ? ON.amber : OFF.amber);
        mesh.setColorAt(i * 3 + 2, state === 'green' ? ON.green : OFF.green);
      });
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    // Cars knock street furniture over.
    const before = knockState.version;
    for (const [id, veh] of runtime.vehicles) {
      const lv = veh.body.linvel();
      const sp = Math.hypot(lv.x, lv.z);
      if (sp < 1.2) continue;
      const t = veh.body.translation();
      const r = veh.body.rotation();
      inv.set(r.x, r.y, r.z, r.w).invert();
      const cx = Math.floor(t.x / 8);
      const cz = Math.floor(t.z / 8);
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gz = cz - 1; gz <= cz + 1; gz++) {
          const cell = breakables.get(`${gx},${gz}`);
          if (!cell) continue;
          for (const { pl, kind } of cell) {
            const k = KNOCK[kind];
            rel.set(pl.p[0] - t.x, groundY(pl.p[0], pl.p[1]) + 0.5 - t.y, pl.p[1] - t.z).applyQuaternion(inv);
            if (Math.abs(rel.x) > CAR.halfLength + k.r || Math.abs(rel.z) > CAR.halfWidth + k.r || Math.abs(rel.y) > 2) continue;
            if (isKnocked(pl)) continue;
            knock(pl, k.tall, lv.x, lv.z);
            const keep = 1 - k.slow * Math.min(1, 14 / Math.max(sp, 1));
            veh.body.setLinvel({ x: lv.x * keep, y: lv.y, z: lv.z * keep }, true);
            const s = useGame.getState();
            const mine = s.mode === 'car' && s.vehicleId === id;
            if (k.damage && sp > 6) damageCar(id, k.damage);
            if (mine) gameAudio.thump(k.thump);
          }
        }
      }
    }
    // Bikes knock them over too (smaller footprint; the bike loses a little speed via the crash check).
    for (const bike of runtime.bikes.values()) {
      const sp = Math.abs(bike.speed);
      if (sp < 1.2) continue;
      const t = bike.body.translation();
      const vx = Math.cos(bike.yaw) * bike.speed;
      const vz = -Math.sin(bike.yaw) * bike.speed;
      const cx = Math.floor(t.x / 8);
      const cz = Math.floor(t.z / 8);
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gz = cz - 1; gz <= cz + 1; gz++) {
          for (const { pl, kind } of breakables.get(`${gx},${gz}`) ?? []) {
            const k = KNOCK[kind];
            const dx = pl.p[0] - t.x;
            const dz = pl.p[1] - t.z;
            // Bike-local: along = forward, across = sideways.
            const along = dx * Math.cos(bike.yaw) - dz * Math.sin(bike.yaw);
            const across = dx * Math.sin(bike.yaw) + dz * Math.cos(bike.yaw);
            if (Math.abs(along) > 1 + k.r || Math.abs(across) > 0.35 + k.r || isKnocked(pl)) continue;
            knock(pl, k.tall, vx, vz);
            const s = useGame.getState();
            if (s.mode === 'bike' && s.bikeId === bike.id) gameAudio.thump(k.thump);
          }
        }
      }
    }
    // (Also catches a parked bike ridden away, which bumps the version outside this loop.)
    if (knockState.version !== before || knockState.version !== knockVersion) setKnockVersion(knockState.version);

    lastPick.current += dt;
    if (lastPick.current > 0.3) {
      lastPick.current = 0;
      const f = runtime.focus;
      const nearest = lampHeads
        .map((p, i) => ({ i, d: (p.x - f.x) ** 2 + (p.z - f.z) ** 2 }))
        .sort((a, b) => a.d - b.d)
        .slice(0, LAMP_LIGHTS);
      lights.current.forEach((l, k) => {
        if (!l) return;
        const n = nearest[k];
        lightUsed.current[k] = !!n;
        if (n) l.position.copy(lampHeads[n.i]!);
      });
    }
    // The lights stay in the scene (visible) day and night, just dark by day: toggling them would
    // change the light count, and every shader in the city would have to be rebuilt (a long freeze).
    lights.current.forEach((l, k) => {
      if (l) l.intensity = night > 0.3 && lightUsed.current[k] ? night * 140 : 0;
    });
    // Burning cars borrow one shared fire light (see runtime.fx).
    if (fxLight.current) {
      fxLight.current.position.set(runtime.fx.x, runtime.fx.y, runtime.fx.z);
      fxLight.current.intensity = runtime.fx.intensity;
      runtime.fx.intensity = 0;
    }
    // Wet ground reflects more of the light back up.
    pool.mat.opacity = night * (0.36 + 0.2 * sharedUniforms.uWet.value);
  });

  return (
    <group>
      <mesh geometry={markings} renderOrder={-15} receiveShadow>
        <meshStandardMaterial color="#ecebe4" roughness={0.75} depthWrite={false} />
      </mesh>
      <LodPropSet key={`lamp-${sets.lamp.length}`} model={sets.lamp} simple={LAMP} items={layout.lamps} />
      <PropSet parts={SIGNAL} items={layout.signals} />
      <LodPropSet key={`bench-${sets.bench.length}`} model={sets.bench} simple={BENCH} items={layout.benches} />
      {sets.bins.length === 0 ? (
        <LodPropSet model={BIN} simple={BIN} items={layout.bins} />
      ) : (
        sets.bins.map((model, i) => <LodPropSet key={`bin-${i}-${sets.bins.length}`} model={model} simple={BIN} items={binsByDesign[i] ?? []} />)
      )}
      <LodPropSet key={`hydrant-${sets.hydrant.length}`} model={sets.hydrant} simple={HYDRANT} items={layout.hydrants} />
      <PropSet parts={BOLLARD} items={layout.bollards} />
      <LodPropSet key={`shelter-${sets.shelter.length}`} model={sets.shelter} simple={SHELTER} items={layout.shelters} />
      <RealSigns signs={layout.signs} />
      <PropSet key={`bicycle-${sets.bicycle.length}`} parts={sets.bicycle} items={layout.bicycles} to={BIKE_DRAW_DISTANCE} />
      {sets.scooters.map(({ kind, parts }) => (
        <PropSet key={`${kind}-${parts.length}`} parts={parts} items={bikesByModel.scooter.get(kind) ?? []} to={BIKE_DRAW_DISTANCE} />
      ))}
      {sets.motorbikes.map(({ kind, parts }) => (
        <PropSet key={`${kind}-${parts.length}`} parts={parts} items={bikesByModel.motorbike.get(kind) ?? []} to={BIKE_DRAW_DISTANCE} />
      ))}
      <LodPropSet key={`planter-${sets.planter.length}`} model={sets.planter} simple={PLANTER} items={layout.planters} />
      <PropSet key={`statue-${sets.statue.length}`} parts={sets.statue} items={layout.statues} />
      <PropSet key={`fountain-${sets.fountain.length}`} parts={sets.fountain} items={layout.fountains} />
      {layout.signals.length > 0 && <instancedMesh ref={lampRef} args={[lampGeo, signalLamp, layout.signals.length * 3]} />}
      {lampHeads.length > 0 && <LampReflections heads={lampHeads} />}
      {lampHeads.length > 0 && <instancedMesh key={`pool-${lampHeads.length}`} ref={poolRef} args={[pool.geo, pool.mat, lampHeads.length]} renderOrder={-1} frustumCulled={false} />}
      {Array.from({ length: LAMP_LIGHTS }, (_, i) => (
        <pointLight key={i} ref={(l) => void (lights.current[i] = l)} color="#ffd29a" distance={30} decay={2} intensity={0} />
      ))}
      <pointLight ref={fxLight} color="#ff8a33" distance={14} decay={2} intensity={0} />

      {/* Posts, hydrants, bins, shelters are solid: one merged collider (not one object each). */}
      {propColliders && (
        <RigidBody type="fixed" colliders={false}>
          {/* People bump into them; cars don't (they knock them over, see knock.ts). */}
          <TrimeshCollider key={knockVersion} args={[propColliders.vertices, propColliders.indices]} collisionGroups={PROP_GROUPS} />
        </RigidBody>
      )}
      {monumentColliders && (
        <RigidBody type="fixed" colliders={false}>
          <TrimeshCollider key={`${layout.statues.length}-${layout.fountains.length}`} args={[monumentColliders.vertices, monumentColliders.indices]} />
        </RigidBody>
      )}
    </group>
  );
}

/** Flat white road markings (crosswalk bars, stop lines), facing up, on y = 0. */
function markingGeometry(quads: [Vec2, Vec2, Vec2, Vec2][]) {
  const pos: number[] = [];
  const tri = (a: Vec2, b: Vec2, c: Vec2) => {
    // Face up (+y): same winding test as the road ribbons.
    const cross = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
    const [p, q2, r] = cross >= 0 ? [a, b, c] : [a, c, b];
    pos.push(p[0], groundY(p[0], p[1]) + 0.07, p[1], q2[0], groundY(q2[0], q2[1]) + 0.07, q2[1], r[0], groundY(r[0], r[1]) + 0.07, r[1]);
  };
  for (const [a, b, c, d] of quads) {
    tri(a, b, c);
    tri(a, c, d);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  g.setAttribute('normal', new BufferAttribute(normals, 3));
  g.computeBoundingSphere();
  return g;
}
