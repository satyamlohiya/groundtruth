'use client';

import { useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { BoxGeometry, Color, CylinderGeometry, ExtrudeGeometry, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Euler, Shape, Vector3, type BufferGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { area, hash01, pointInRing, type Area, type Vec2, type World } from '@groundtruth/osm';
import { runtime } from '../runtime';
import { useGame } from '../store';
import { groundY } from '../terrain';

/**
 * Boats on rivers, lakes and the sea: each big water area gets a few boats cruising back and forth
 * along its long axis (staying clear of the banks), bobbing on the surface.
 */

type BoatKind = 'motor' | 'tour' | 'barge';
interface Lane {
  a: Vec2;
  b: Vec2;
  len: number;
}
interface Boat {
  lane: Lane;
  d: number;
  dir: 1 | -1;
  speed: number;
  kind: BoatKind;
  seed: number;
  offset: number;
}

const MARGIN = 9;

/** Longest straight run inside the polygon (with margin) along its principal axis. */
function laneFor(a: Area): Lane | null {
  const pts = a.outer;
  let cx = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p[0];
    cz += p[1];
  }
  cx /= pts.length;
  cz /= pts.length;
  let sxx = 0;
  let szz = 0;
  let sxz = 0;
  for (const p of pts) {
    const dx = p[0] - cx;
    const dz = p[1] - cz;
    sxx += dx * dx;
    szz += dz * dz;
    sxz += dx * dz;
  }
  const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  const ax: Vec2 = [Math.cos(ang), Math.sin(ang)];
  const nx: Vec2 = [-ax[1], ax[0]];
  // Try a few parallel offsets; keep the longest continuous inside run.
  let best: Lane | null = null;
  for (const off of [0, -25, 25, -60, 60]) {
    const ox = cx + nx[0] * off;
    const oz = cz + nx[1] * off;
    const step = 6;
    let run: Vec2 | null = null;
    let last: Vec2 | null = null;
    const inside = (p: Vec2) =>
      pointInRing(p, pts) &&
      !a.holes.some((h) => pointInRing(p, h)) &&
      pointInRing([p[0] + nx[0] * MARGIN, p[1] + nx[1] * MARGIN], pts) &&
      pointInRing([p[0] - nx[0] * MARGIN, p[1] - nx[1] * MARGIN], pts);
    for (let t = -3000; t <= 3000; t += step) {
      const p: Vec2 = [ox + ax[0] * t, oz + ax[1] * t];
      if (inside(p)) {
        run ??= p;
        last = p;
      } else if (run && last) {
        const len = Math.hypot(last[0] - run[0], last[1] - run[1]);
        if (!best || len > best.len) best = { a: run, b: last, len };
        run = null;
      }
    }
  }
  return best && best.len > 60 ? best : null;
}

function hullGeo(len: number, beam: number, depth: number): BufferGeometry {
  const s = new Shape();
  s.moveTo(-len / 2, -beam / 2);
  s.lineTo(len / 2 - len * 0.22, -beam / 2);
  s.quadraticCurveTo(len / 2, -beam * 0.15, len / 2, 0);
  s.quadraticCurveTo(len / 2, beam * 0.15, len / 2 - len * 0.22, beam / 2);
  s.lineTo(-len / 2, beam / 2);
  s.lineTo(-len / 2, -beam / 2);
  const g = new ExtrudeGeometry(s, { depth, bevelEnabled: false });
  // Shape is in x/y; extrude along z -> make it lie flat with the deck on top.
  g.rotateX(-Math.PI / 2).translate(0, -depth * 0.55, 0);
  return g;
}

function boatGeos(kind: BoatKind) {
  if (kind === 'motor') {
    return {
      hull: hullGeo(7, 2.4, 1.1),
      top: mergeGeometries([new BoxGeometry(2.2, 0.9, 1.8).translate(-0.4, 0.95, 0), new BoxGeometry(0.1, 0.6, 1.7).rotateZ(-0.5).translate(0.9, 0.95, 0)])!,
    };
  }
  if (kind === 'tour') {
    return {
      hull: hullGeo(24, 5.5, 1.6),
      top: mergeGeometries([new BoxGeometry(16, 2.2, 4.8).translate(-1.5, 1.6, 0), new BoxGeometry(16.4, 0.15, 5.1).translate(-1.5, 2.78, 0)])!,
    };
  }
  return {
    hull: hullGeo(32, 6.5, 2.0),
    top: mergeGeometries([new BoxGeometry(5, 2.6, 5.2).translate(-12.5, 1.9, 0), new CylinderGeometry(0.25, 0.25, 2.4, 8).translate(-12.5, 4.2, 1.5)])!,
  };
}

const HULL = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.45 });
const TOP = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.25, metalness: 0.2 });
const COLORS: Record<BoatKind, { hull: string[]; top: string[] }> = {
  motor: { hull: ['#f4f4f0', '#1f3a5f', '#b23b2b'], top: ['#2a3540', '#e8e8e4'] },
  tour: { hull: ['#1b2d4a', '#ece8dc'], top: ['#3f5a6e', '#4d6878'] },
  barge: { hull: ['#2d2d2d', '#3f2a1e', '#1f3a2a'], top: ['#c9c2b0', '#8a1e1e'] },
};

const KINDS: BoatKind[] = ['motor', 'tour', 'barge'];

export function Boats({ world }: { world: World }) {
  const lanes = useMemo(
    () =>
      world.areas
        .filter((a) => a.kind === 'water' && area(a.outer) > 15000)
        .map((a) => ({ a, lane: laneFor(a) }))
        .filter((x): x is { a: Area; lane: Lane } => x.lane !== null),
    [world],
  );
  const boats = useMemo<Boat[]>(() => {
    const out: Boat[] = [];
    lanes.forEach(({ a, lane }, li) => {
      const n = Math.min(5, Math.max(1, Math.round(lane.len / 250)));
      for (let i = 0; i < n; i++) {
        const seed = hash01(a.id + i * 31, li + 1);
        const kind = lane.len > 300 ? KINDS[Math.floor(seed * 3)]! : 'motor';
        out.push({ lane, d: seed * lane.len, dir: hash01(a.id + i, 7) < 0.5 ? 1 : -1, speed: kind === 'motor' ? 6 + seed * 3 : 3 + seed, kind, seed, offset: (hash01(a.id + i, 9) - 0.5) * MARGIN });
      }
    });
    return out;
  }, [lanes]);

  if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
    ((window as unknown as { __life?: Record<string, unknown> }).__life ??= {}).boats = boats;
  }
  const byKind = useMemo(() => {
    const g: Record<BoatKind, Boat[]> = { motor: [], tour: [], barge: [] };
    for (const b of boats) g[b.kind].push(b);
    return g;
  }, [boats]);

  if (boats.length === 0) return null;
  return (
    <>
      {KINDS.map((k) => (byKind[k].length ? <BoatGroup key={k} kind={k} boats={byKind[k]} /> : null))}
    </>
  );
}

const m4 = new Matrix4();
const q = new Quaternion();
const e = new Euler();
const v = new Vector3();
const one = new Vector3(1, 1, 1);

function BoatGroup({ kind, boats }: { kind: BoatKind; boats: Boat[] }) {
  const geos = useMemo(() => boatGeos(kind), [kind]);
  const hull = useRef<InstancedMesh>(null);
  const top = useRef<InstancedMesh>(null);
  const [colored, setColored] = useState(false);
  useFrame(({ clock }, rawDt) => {
    const dt = useGame.getState().paused ? 0 : Math.min(rawDt, 0.05);
    const t = clock.elapsedTime;
    const f = runtime.focus;
    boats.forEach((b, i) => {
      b.d += b.dir * b.speed * dt;
      if (b.d > b.lane.len) {
        b.d = b.lane.len;
        b.dir = -1;
      } else if (b.d < 0) {
        b.d = 0;
        b.dir = 1;
      }
      const ux = (b.lane.b[0] - b.lane.a[0]) / b.lane.len;
      const uz = (b.lane.b[1] - b.lane.a[1]) / b.lane.len;
      // Keep to one side of the channel depending on direction (like river traffic).
      const side = b.offset + b.dir * 3;
      const x = b.lane.a[0] + ux * b.d - uz * side;
      const z = b.lane.a[1] + uz * b.d + ux * side;
      const far = Math.hypot(x - f.x, z - f.z) > 1500;
      const yaw = Math.atan2(-uz * b.dir, ux * b.dir);
      const bob = Math.sin(t * 1.3 + b.seed * 20) * 0.08;
      q.setFromEuler(e.set(Math.sin(t * 0.9 + b.seed * 9) * 0.03, yaw, Math.sin(t * 1.1 + b.seed * 5) * 0.02));
      m4.compose(v.set(x, groundY(x, z) + bob, z), q, far ? v.clone().set(0, 0, 0) : one);
      hull.current?.setMatrixAt(i, m4);
      top.current?.setMatrixAt(i, m4);
    });
    for (const m of [hull.current, top.current]) {
      if (m) m.instanceMatrix.needsUpdate = true;
    }
    if (!colored && hull.current && top.current) {
      boats.forEach((b, i) => {
        const pal = COLORS[kind];
        hull.current!.setColorAt(i, new Color(pal.hull[Math.floor(b.seed * pal.hull.length)]!));
        top.current!.setColorAt(i, new Color(pal.top[Math.floor(hash01(Math.round(b.seed * 1000), 2) * pal.top.length)]!));
      });
      hull.current.instanceColor!.needsUpdate = true;
      top.current.instanceColor!.needsUpdate = true;
      setColored(true);
    }
  });
  return (
    <>
      <instancedMesh ref={hull} args={[geos.hull, HULL, boats.length]} castShadow frustumCulled={false} />
      <instancedMesh ref={top} args={[geos.top, TOP, boats.length]} castShadow frustumCulled={false} />
    </>
  );
}
