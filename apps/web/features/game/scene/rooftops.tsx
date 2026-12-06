'use client';

import { useLayoutEffect, useMemo, useRef } from 'react';
import {
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  type InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { hash01, pointInRing, type Building, type Vec2, type World } from '@groundtruth/osm';
import { roofShape } from './geometry';
import { buildingBase } from './drape';

interface Item {
  p: Vec2;
  y: number;
  yaw: number;
  s: [number, number, number];
}

interface Layout {
  ac: Item[];
  housing: Item[];
  tankBody: Item[];
  tankRoof: Item[];
  tankLegs: Item[];
  mast: Item[];
}

function ringArea(ring: Vec2[]) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j]![0] * ring[i]![1] - ring[i]![0] * ring[j]![1];
  return Math.abs(s / 2);
}

/** Distance from p to the nearest edge of the ring. */
function edgeDistance(p: Vec2, ring: Vec2[]) {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2));
    best = Math.min(best, Math.hypot(a[0] + dx * t - p[0], a[1] + dz * t - p[1]));
  }
  return best;
}

/** A point on the roof at least `margin` from its edges, or undefined. */
function spotOnRoof(b: Building, salt: number, margin: number, rect: ReturnType<typeof roofShape>['rect']): Vec2 | undefined {
  const bx: Vec2 = [-rect.ax[1], rect.ax[0]];
  for (let k = 0; k < 6; k++) {
    const a = (hash01(b.id, salt + k * 2) - 0.5) * 2 * rect.L;
    const w = (hash01(b.id, salt + k * 2 + 1) - 0.5) * 2 * rect.W;
    const p: Vec2 = [rect.c[0] + rect.ax[0] * a + bx[0] * w, rect.c[1] + rect.ax[1] * a + bx[1] * w];
    if (!pointInRing(p, b.outer) || b.holes.some((h) => pointInRing(p, h))) continue;
    if (edgeDistance(p, b.outer) < margin) continue;
    return p;
  }
  return undefined;
}

function layout(world: World): Layout {
  const out: Layout = { ac: [], housing: [], tankBody: [], tankRoof: [], tankLegs: [], mast: [] };
  for (const b of world.buildings) {
    if (b.height < 5) continue;
    const area = ringArea(b.outer);
    if (area < 150) continue;
    const roof = roofShape(b);
    if (roof.kind !== 'flat') continue;
    // On the roof: wall top plus the building's ground (terrain).
    const y = b.height + buildingBase(b);
    const yaw = Math.atan2(-roof.rect.ax[1], roof.rect.ax[0]);
    const taken: Vec2[] = [];
    const free = (p: Vec2, r: number) => taken.every((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) > r);

    // Stair / lift housing.
    if (area > 300 && hash01(b.id, 40) < 0.75) {
      const p = spotOnRoof(b, 41, 3, roof.rect);
      if (p) {
        const w = 2.6 + hash01(b.id, 42) * 2;
        out.housing.push({ p, y, yaw, s: [w, 2.6 + hash01(b.id, 43) * 0.8, 2.4 + hash01(b.id, 44) * 1.5] });
        taken.push(p);
      }
    }
    // NYC-style wooden water tanks on mid-rise and tall blocks.
    if (b.height > 18 && hash01(b.id, 50) < 0.45) {
      const p = spotOnRoof(b, 51, 3, roof.rect);
      if (p && free(p, 4)) {
        const r = 1.4 + hash01(b.id, 52) * 0.6;
        const h = 2.6 + hash01(b.id, 53) * 1.2;
        const legs = 1.6;
        out.tankLegs.push({ p, y, yaw, s: [r * 1.5, legs, r * 1.5] });
        out.tankBody.push({ p, y: y + legs, yaw, s: [r, h, r] });
        out.tankRoof.push({ p, y: y + legs + h, yaw, s: [r * 1.08, r * 0.7, r * 1.08] });
        taken.push(p);
      }
    }
    // Antenna masts on towers.
    if (b.height > 45 && hash01(b.id, 60) < 0.6) {
      const p = spotOnRoof(b, 61, 2, roof.rect);
      if (p) out.mast.push({ p, y, yaw: 0, s: [1, 6 + hash01(b.id, 62) * 14, 1] });
    }
    // AC units.
    const n = Math.min(8, Math.floor(area / 140));
    for (let i = 0; i < n; i++) {
      const p = spotOnRoof(b, 70 + i * 12, 1.4, roof.rect);
      if (!p || !free(p, 1.8)) continue;
      taken.push(p);
      out.ac.push({ p, y, yaw: yaw + (hash01(b.id, 90 + i) < 0.5 ? 0 : Math.PI / 2), s: [1.3, 1.0, 0.9] });
    }
  }
  return out;
}

function useInstances(ref: React.RefObject<InstancedMesh | null>, items: Item[]) {
  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    const m = new Matrix4();
    const q = new Quaternion();
    const e = new Euler();
    const p = new Vector3();
    const s = new Vector3();
    items.forEach((it, i) => {
      m.compose(p.set(it.p[0], it.y, it.p[1]), q.setFromEuler(e.set(0, it.yaw, 0)), s.set(...it.s));
      mesh.setMatrixAt(i, m);
    });
    mesh.count = items.length;
    mesh.visible = mesh.count > 0;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, [ref, items]);
}

/** Rooftop clutter on flat roofs: AC units, stair housings, water tanks, masts. All instanced. */
export function Rooftops({ world }: { world: World }) {
  const items = useMemo(() => layout(world), [world]);
  const geo = useMemo(
    () => ({
      // Unit shapes with their base at y = 0 so scale.y is the height.
      box: new BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
      tank: new CylinderGeometry(1, 1, 1, 14).translate(0, 0.5, 0),
      cone: new ConeGeometry(1, 1, 14).translate(0, 0.5, 0),
      legs: new CylinderGeometry(0.6, 0.75, 1, 6, 1, true).translate(0, 0.5, 0),
      mast: new CylinderGeometry(0.08, 0.15, 1, 5).translate(0, 0.5, 0),
    }),
    [],
  );
  const mat = useMemo(
    () => ({
      ac: new MeshStandardMaterial({ color: '#b9bcbd', roughness: 0.6, metalness: 0.3 }),
      housing: new MeshStandardMaterial({ color: '#8f8b84', roughness: 0.95 }),
      wood: new MeshStandardMaterial({ color: '#6f5440', roughness: 0.9 }),
      roof: new MeshStandardMaterial({ color: '#3c3a38', roughness: 0.8 }),
      steel: new MeshStandardMaterial({ color: '#4a4d50', roughness: 0.6, metalness: 0.5 }),
    }),
    [],
  );
  const ac = useRef<InstancedMesh>(null);
  const housing = useRef<InstancedMesh>(null);
  const tankBody = useRef<InstancedMesh>(null);
  const tankRoof = useRef<InstancedMesh>(null);
  const tankLegs = useRef<InstancedMesh>(null);
  const mast = useRef<InstancedMesh>(null);
  useInstances(ac, items.ac);
  useInstances(housing, items.housing);
  useInstances(tankBody, items.tankBody);
  useInstances(tankRoof, items.tankRoof);
  useInstances(tankLegs, items.tankLegs);
  useInstances(mast, items.mast);

  const max = (xs: Item[]) => Math.max(1, xs.length);
  return (
    <group>
      <instancedMesh ref={ac} args={[geo.box, mat.ac, max(items.ac)]} castShadow receiveShadow />
      <instancedMesh ref={housing} args={[geo.box, mat.housing, max(items.housing)]} castShadow receiveShadow />
      <instancedMesh ref={tankBody} args={[geo.tank, mat.wood, max(items.tankBody)]} castShadow receiveShadow />
      <instancedMesh ref={tankRoof} args={[geo.cone, mat.roof, max(items.tankRoof)]} castShadow />
      <instancedMesh ref={tankLegs} args={[geo.legs, mat.steel, max(items.tankLegs)]} castShadow />
      <instancedMesh ref={mast} args={[geo.mast, mat.steel, max(items.mast)]} castShadow />
    </group>
  );
}
