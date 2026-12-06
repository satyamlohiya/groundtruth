'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  BoxGeometry,
  ExtrudeGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  Euler,
  ShaderMaterial,
  Shape,
  UniformsLib,
  UniformsUtils,
  Vector3,
  type BufferGeometry,
  type Material,
  type Mesh,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { hash01, type World } from '@groundtruth/osm';
import { BASE } from '@/lib/site';
import { useGame } from '../store';
import { groundY } from '../terrain';
import { sharedUniforms } from '../scene/materials';
import { findLanes, laneAt, type Lane, type LaneClass } from './boat-lanes';

/**
 * Boats on rivers, lakes and the sea. Lanes follow the water (boat-lanes.ts); each lane gets boats
 * that suit its water and fit its width: barges, tour ferries and motorboats on rivers, sailing
 * boats and yachts on lakes, cargo ships and cruise liners out at sea. Real models
 * (public/models/boats, Sketchfab CC BY), one instanced draw per model part, with a foam wake.
 * They sail to the end of their lane, turn round slowly, and come back on the other side.
 */

type BoatKind = 'speedboat' | 'motoryacht' | 'sailboat' | 'yacht' | 'ferry' | 'barge' | 'cargo' | 'cruise';

interface KindSpec {
  /** Model length / beam (m), matches tools/models/convert.py BOATS. */
  len: number;
  beam: number;
  speed: number;
  waters: LaneClass[];
  weight: number;
  /** Hidden beyond this distance (small boats aren't worth drawing far away). */
  view: number;
}

const KINDS: Record<BoatKind, KindSpec> = {
  speedboat: { len: 8.2, beam: 2.5, speed: 10, waters: ['river', 'lake', 'sea'], weight: 3, view: 600 },
  motoryacht: { len: 13, beam: 3.9, speed: 6.5, waters: ['river', 'lake', 'sea'], weight: 2, view: 700 },
  sailboat: { len: 11, beam: 3.3, speed: 3.2, waters: ['lake', 'sea'], weight: 3, view: 800 },
  yacht: { len: 42, beam: 8.5, speed: 5, waters: ['lake', 'sea'], weight: 1, view: 1400 },
  ferry: { len: 34, beam: 11.9, speed: 4.5, waters: ['river', 'lake', 'sea'], weight: 2, view: 1400 },
  barge: { len: 75, beam: 12.5, speed: 3, waters: ['river'], weight: 2, view: 1400 },
  cargo: { len: 135, beam: 22, speed: 5.5, waters: ['sea'], weight: 1.2, view: 3000 },
  cruise: { len: 230, beam: 36, speed: 5, waters: ['sea'], weight: 1, view: 3000 },
};
const KIND_LIST = Object.keys(KINDS) as BoatKind[];
/** Big ships: at most one of each per lane, and only a few in the whole map. */
const BIG: BoatKind[] = ['cargo', 'cruise'];
const MAX_OF: Partial<Record<BoatKind, number>> = { cruise: 2, cargo: 3, yacht: 6, barge: 6 };
/** Boats in the whole map (lanes are filled widest first). */
const MAX_BOATS = 40;

interface Boat {
  kind: BoatKind;
  lane: Lane;
  d: number;
  dir: 1 | -1;
  speed: number;
  /** Distance from the lane's middle line to the right of travel. */
  side: number;
  seed: number;
  /** Turning round at a lane end: progress 0..1 (or -1 when sailing). */
  turn: number;
  turnTime: number;
  // Current pose (also used by the wake).
  x: number;
  y: number;
  z: number;
  yaw: number;
  moving: number;
}

/** Which boats go on which lane: by water type, lane width and length. */
function populate(lanes: Lane[]): Boat[] {
  const out: Boat[] = [];
  const count = new Map<BoatKind, number>();
  lanes.forEach((lane, li) => {
    const fits = KIND_LIST.filter((k) => {
      const s = KINDS[k];
      return s.waters.includes(lane.cls) && s.beam / 2 + 4 < lane.minClear && s.len * 2.5 < lane.len;
    });
    if (!fits.length) return;
    const n = Math.max(1, Math.min(lane.cls === 'river' ? 6 : 8, Math.round(lane.len / 230)));
    const used = new Set<BoatKind>();
    for (let i = 0; i < n && out.length < MAX_BOATS; i++) {
      const seed = hash01(li * 97 + i, 11);
      const pool = fits.filter((k) => !(BIG.includes(k) && used.has(k)) && (count.get(k) ?? 0) < (MAX_OF[k] ?? Infinity));
      if (!pool.length) break;
      const total = pool.reduce((t, k) => t + KINDS[k].weight, 0);
      let r = seed * total;
      const kind = pool.find((k) => (r -= KINDS[k].weight) < 0) ?? pool[0]!;
      used.add(kind);
      count.set(kind, (count.get(kind) ?? 0) + 1);
      const spec = KINDS[kind];
      // Keep right of the middle, more so on wide water; small boats wander a bit.
      const room = Math.max(0, Math.min(lane.minClear, lane.clear) - spec.beam / 2 - 3);
      const side = Math.min(room, Math.max(spec.beam * 0.8, lane.clear * 0.3)) * (0.6 + hash01(li * 97 + i, 13) * 0.4);
      out.push({
        kind,
        lane,
        d: spec.len + hash01(li * 97 + i, 12) * Math.max(1, lane.len - spec.len * 2),
        dir: hash01(li * 97 + i, 14) < 0.5 ? 1 : -1,
        speed: spec.speed * (0.8 + seed * 0.4),
        side,
        seed,
        turn: -1,
        turnTime: Math.min(45, Math.max(6, spec.len / 3)),
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        moving: 1,
      });
    }
  });
  return out;
}

/* ---------------------------------------------------------------- models */

interface BoatModel {
  parts: { geometry: BufferGeometry; material: Material }[];
}

const modelCache = new Map<BoatKind, Promise<BoatModel | null>>();
function loadBoat(kind: BoatKind): Promise<BoatModel | null> {
  let p = modelCache.get(kind);
  if (!p) {
    p = new GLTFLoader()
      .loadAsync(`${BASE}/models/boats/${kind}.glb`)
      .then((gltf) => {
        gltf.scene.updateMatrixWorld(true);
        const parts: BoatModel['parts'] = [];
        gltf.scene.traverse((o) => {
          const mesh = o as Mesh;
          if (!mesh.isMesh) return;
          parts.push({ geometry: mesh.geometry.clone().applyMatrix4(mesh.matrixWorld), material: Array.isArray(mesh.material) ? mesh.material[0]! : mesh.material });
        });
        return parts.length ? { parts } : null;
      })
      .catch(() => null);
    modelCache.set(kind, p);
  }
  return p;
}

/** Stand-in while loading (or if the file is missing): a hull and a cabin of the right size. */
function proceduralBoat(kind: BoatKind): BoatModel {
  const { len, beam } = KINDS[kind];
  const depth = Math.max(1, len * 0.09);
  const s = new Shape();
  s.moveTo(-len / 2, -beam / 2);
  s.lineTo(len / 2 - len * 0.22, -beam / 2);
  s.quadraticCurveTo(len / 2, -beam * 0.15, len / 2, 0);
  s.quadraticCurveTo(len / 2, beam * 0.15, len / 2 - len * 0.22, beam / 2);
  s.lineTo(-len / 2, beam / 2);
  s.lineTo(-len / 2, -beam / 2);
  const hull = new ExtrudeGeometry(s, { depth, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, -depth * 0.4, 0);
  const cabin = new BoxGeometry(len * 0.35, depth * 0.9, beam * 0.75).translate(-len * 0.12, depth * 0.6 + depth * 0.45, 0);
  return {
    parts: [
      { geometry: hull, material: new MeshStandardMaterial({ color: kind === 'barge' || kind === 'cargo' ? '#2d2d2d' : '#eeeeea', roughness: 0.5 }) },
      { geometry: cabin, material: new MeshStandardMaterial({ color: '#e8e6df', roughness: 0.4 }) },
    ],
  };
}

/* ---------------------------------------------------------------- wake */

const WAKE_LEN = 2.6;
const wakeMaterial = new ShaderMaterial({
  uniforms: UniformsUtils.merge([UniformsLib.fog, { uTime: { value: 0 }, uNight: { value: 0 } }]),
  transparent: true,
  depthWrite: false,
  fog: true,
  polygonOffset: true,
  polygonOffsetFactor: -4,
  polygonOffsetUnits: -8,
  vertexShader: /* glsl */ `
    #include <fog_pars_vertex>
    varying vec2 vUv;
    varying vec3 vWorld;
    varying vec3 vInfo;
    void main() {
      vUv = vec2(-position.x, position.z * 2.0);
      vInfo = instanceColor;
      vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
      vWorld = wp.xyz;
      vec4 mvPosition = viewMatrix * wp;
      gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`,
  fragmentShader: /* glsl */ `
    #include <fog_pars_fragment>
    uniform float uTime;
    uniform float uNight;
    varying vec2 vUv;
    varying vec3 vWorld;
    varying vec3 vInfo;
    float h(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
    float n(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
    void main() {
      float u = vUv.x;          // 0 at the stern -> 1 at the end of the wake
      float v = vUv.y;          // -1..1 across
      float beam = vInfo.r;     // hull half-width in wake units
      float k = vInfo.g;        // strength (speed)
      float fade = pow(1.0 - u, 1.6);
      // Kelvin arms spreading from the stern, and the churned trail behind the hull.
      float armW = 0.025 + 0.06 * u;
      float arm = exp(-pow((abs(v) - (beam + u * (1.0 - beam))) / armW, 2.0));
      float trail = exp(-pow(v / (beam * (0.8 + 2.5 * u)), 2.0));
      float foamN = n(vWorld.xz * 0.9 + vec2(uTime * 0.6, 0.0)) * 0.6 + n(vWorld.xz * 2.7 - uTime * 0.8) * 0.4;
      float a = (arm * 0.5 + trail * 0.6) * fade * smoothstep(0.0, 0.02, u);
      a *= smoothstep(0.35, 0.85, foamN + 0.2 * (1.0 - u));
      a *= k;
      if (a < 0.01) discard;
      vec3 col = vec3(0.92, 0.95, 0.97) * mix(1.0, 0.12, uNight);
      gl_FragColor = vec4(col, a * 0.75);
      #include <fog_fragment>
    }`,
});
// Unit wake: from the stern (x = 0) back to x = -1, across z -0.5..0.5, lying flat.
const wakeGeometry = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(-0.5, 0, 0);

/* ---------------------------------------------------------------- component */

export function Boats({ world }: { world: World }) {
  const lanes = useMemo(() => findLanes(world.areas, world.extent), [world]);
  const boats = useMemo(() => populate(lanes), [lanes]);
  if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
    const life = ((window as unknown as { __life?: Record<string, unknown> }).__life ??= {});
    life.boats = boats;
    life.boatLanes = lanes;
  }
  const byKind = useMemo(() => {
    const g = new Map<BoatKind, Boat[]>();
    for (const b of boats) g.set(b.kind, [...(g.get(b.kind) ?? []), b]);
    return g;
  }, [boats]);

  // Advance every boat once per frame (the kind groups and the wake only read the pose).
  useFrame((_, rawDt) => {
    const dt = useGame.getState().paused ? 0 : Math.min(rawDt, 0.05);
    for (const b of boats) step(b, dt);
    wakeMaterial.uniforms.uTime!.value += dt;
    wakeMaterial.uniforms.uNight!.value = sharedUniforms.uNight.value;
  }, -1);

  if (!boats.length) return null;
  return (
    <>
      {/* Boats sit on the water: their reflection is most of what makes them look afloat. */}
      <group userData={{ reflect: true }}>
        {[...byKind].map(([kind, list]) => (
          <BoatGroup key={kind} kind={kind} boats={list} />
        ))}
      </group>
      <Wakes boats={boats} />
    </>
  );
}

const at = { x: 0, z: 0, tx: 1, tz: 0 };
const at2 = { x: 0, z: 0, tx: 1, tz: 0 };

function step(b: Boat, dt: number) {
  const spec = KINDS[b.kind];
  const l = b.lane;
  const margin = spec.len * 0.6 + 4;
  if (b.turn >= 0) {
    b.turn += dt / b.turnTime;
    if (b.turn >= 1) {
      b.turn = -1;
      b.dir = b.dir === 1 ? -1 : 1;
    }
  } else {
    b.d += b.dir * b.speed * dt;
    if (b.d > l.len - margin || b.d < margin) {
      b.d = Math.max(margin, Math.min(l.len - margin, b.d));
      b.turn = 0;
    }
  }
  // Heading from a chord over the hull length (smooth through the lane's corners).
  laneAt(l, b.d - spec.len * 0.4, at);
  laneAt(l, b.d + spec.len * 0.4, at2);
  let tx = at2.x - at.x;
  let tz = at2.z - at.z;
  const tl = Math.hypot(tx, tz) || 1;
  tx /= tl;
  tz /= tl;
  laneAt(l, b.d, at);
  // Right of travel = (-tz, tx) for the current direction; mid-turn the boat crosses over.
  let lateral = b.dir * b.side;
  let heading = Math.atan2(-tz * b.dir, tx * b.dir);
  b.moving = 1;
  if (b.turn >= 0) {
    const e = b.turn * b.turn * (3 - 2 * b.turn);
    lateral = b.dir * b.side * (1 - 2 * e);
    heading += Math.PI * e * (b.seed < 0.5 ? 1 : -1);
    b.moving = 0.35 + 0.65 * Math.abs(1 - 2 * e);
  }
  b.x = at.x - tz * lateral;
  b.z = at.z + tx * lateral;
  b.y = groundY(b.x, b.z) + 0.05;
  b.yaw = heading;
}

const m4 = new Matrix4();
const q = new Quaternion();
const e = new Euler();
const v = new Vector3();
const sc = new Vector3();

function BoatGroup({ kind, boats }: { kind: BoatKind; boats: Boat[] }) {
  const [model, setModel] = useState<BoatModel>(() => proceduralBoat(kind));
  useEffect(() => {
    let alive = true;
    loadBoat(kind).then((m) => alive && m && setModel(m));
    return () => {
      alive = false;
    };
  }, [kind]);
  const meshes = useRef<(InstancedMesh | null)[]>([]);
  const spec = KINDS[kind];
  const big = spec.len > 60;

  useFrame(({ clock, camera }) => {
    const t = clock.elapsedTime;
    const f = camera.position;
    // Small boats pitch and roll; big ships barely move. A little more swell at sea.
    const amp = Math.min(1, 12 / spec.len);
    boats.forEach((b, i) => {
      const sea = b.lane.cls === 'sea' ? 1.6 : 1;
      const far = Math.hypot(b.x - f.x, b.z - f.z) > spec.view;
      const bob = Math.sin(t * 1.3 + b.seed * 20) * 0.07 * amp * sea;
      // Roll about the hull (x), pitch about z; sailing boats heel a little under sail.
      e.set(Math.sin(t * 0.9 + b.seed * 9) * 0.035 * amp * sea + (kind === 'sailboat' ? 0.09 : 0), b.yaw, Math.sin(t * 1.1 + b.seed * 5) * 0.02 * amp * sea, 'YXZ');
      q.setFromEuler(e);
      m4.compose(v.set(b.x, b.y + bob, b.z), q, far ? sc.set(0, 0, 0) : sc.set(1, 1, 1));
      for (const m of meshes.current) m?.setMatrixAt(i, m4);
    });
    for (const m of meshes.current) {
      if (!m) continue;
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
  });

  return (
    <>
      {model.parts.map((p, i) => (
        <instancedMesh
          key={`${kind}-${i}-${p.geometry.uuid}`}
          ref={(m) => {
            meshes.current[i] = m;
          }}
          args={[p.geometry, p.material, boats.length]}
          castShadow
          receiveShadow={big}
        />
      ))}
    </>
  );
}

function Wakes({ boats }: { boats: Boat[] }) {
  const mesh = useRef<InstancedMesh>(null);
  const info = useMemo(() => new InstancedBufferAttribute(new Float32Array(boats.length * 3), 3), [boats]);
  useFrame(({ camera }) => {
    const m = mesh.current;
    if (!m) return;
    const f = camera.position;
    boats.forEach((b, i) => {
      const spec = KINDS[b.kind];
      const len = Math.min(320, spec.len * WAKE_LEN + b.speed * 6) * (0.4 + 0.6 * b.moving);
      const width = len * 0.72;
      const far = Math.hypot(b.x - f.x, b.z - f.z) > Math.min(spec.view, 900);
      q.setFromEuler(e.set(0, b.yaw, 0));
      // Starts a little in front of the stern so the foam hugs the hull.
      const sx = b.x - Math.cos(b.yaw) * spec.len * 0.42;
      const sz = b.z + Math.sin(b.yaw) * spec.len * 0.42;
      m4.compose(v.set(sx, b.y + 0.07, sz), q, far ? sc.set(0, 0, 0) : sc.set(len, 1, width));
      m.setMatrixAt(i, m4);
      info.setXYZ(i, Math.min(0.5, (spec.beam * 0.5) / (width * 0.5)), Math.min(1, 0.35 + b.speed / 8) * b.moving, 0);
    });
    m.instanceMatrix.needsUpdate = true;
    info.needsUpdate = true;
    m.computeBoundingSphere();
  });
  return (
    <instancedMesh
      ref={(m) => {
        mesh.current = m;
        // Per-wake data rides in instanceColor (set before the first render compiles the shader).
        if (m) m.instanceColor = info;
      }}
      args={[wakeGeometry, wakeMaterial, boats.length]}
      renderOrder={1}
    />
  );
}

