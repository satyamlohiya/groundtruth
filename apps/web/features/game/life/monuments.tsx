'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { RigidBody, TrimeshCollider } from '@react-three/rapier';
import {
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  IcosahedronGeometry,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  SphereGeometry,
  Vector2,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { usePropModels } from '../scene/prop-models';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { area, BuildingIndex, hash01, pointInRing, type Vec2, type World } from '@groundtruth/osm';
import { mergedColliders } from '../scene/colliders';
import { inZone, type HideZone } from '../scene/landmarks';
import { useGame } from '../store';
import { groundY } from '../terrain';
import { useTerrainVersion } from './use-terrain';

/**
 * Monuments, statues and public art from the map's points of interest, plus fountains in the
 * middle of big plazas. A few instanced meshes in total, one merged collider.
 */

type Kind = 'statue' | 'column' | 'obelisk' | 'fountain';
interface Item {
  p: Vec2;
  kind: Kind;
  yaw: number;
  s: number;
  seed: number;
}

/* --- unit geometries (base on y = 0) --- */

function plinthGeo(h: number, w: number) {
  return mergeGeometries([
    new BoxGeometry(w * 1.25, h * 0.18, w * 1.25).translate(0, h * 0.09, 0),
    new BoxGeometry(w, h * 0.7, w).translate(0, h * 0.18 + h * 0.35, 0),
    new BoxGeometry(w * 1.12, h * 0.12, w * 1.12).translate(0, h * 0.94, 0),
  ])!;
}

/** A standing figure, ~2 m, as a bronze sculpture (blocky but readable from the street). */
function figureGeo() {
  const parts: BufferGeometry[] = [
    new CylinderGeometry(0.2, 0.26, 0.75, 8).translate(0, 1.2, 0), // torso
    new CylinderGeometry(0.28, 0.24, 0.35, 8).translate(0, 0.78, 0), // hips / coat
    new SphereGeometry(0.15, 10, 8).translate(0, 1.72, 0), // head
    new CylinderGeometry(0.08, 0.09, 0.8, 6).translate(0.11, 0.4, 0), // legs
    new CylinderGeometry(0.08, 0.09, 0.8, 6).translate(-0.11, 0.4, 0.05),
    new CylinderGeometry(0.06, 0.07, 0.7, 6).rotateZ(0.25).translate(0.33, 1.15, 0), // arms
    new CylinderGeometry(0.06, 0.07, 0.75, 6).rotateZ(-1.0).translate(-0.42, 1.48, 0.05), // raised arm
  ];
  return mergeGeometries(parts)!;
}

function columnGeo() {
  return mergeGeometries([
    new BoxGeometry(5, 4, 5).translate(0, 2, 0),
    new CylinderGeometry(1.0, 1.15, 26, 16).translate(0, 4 + 13, 0),
    new BoxGeometry(2.6, 1.2, 2.6).translate(0, 30.6, 0),
    new CylinderGeometry(0.35, 0.45, 2.4, 8).translate(0, 32.4, 0),
    new SphereGeometry(0.3, 8, 6).translate(0, 33.8, 0),
  ])!;
}

function obeliskGeo() {
  const shaft = new CylinderGeometry(0.55, 0.85, 12, 4, 1)
    .rotateY(Math.PI / 4)
    .translate(0, 2 + 6, 0);
  const tip = new ConeGeometry(0.78, 1.3, 4).rotateY(Math.PI / 4).translate(0, 14.65, 0);
  return mergeGeometries([new BoxGeometry(3, 2, 3).translate(0, 1, 0), shaft, tip])!;
}

function basinGeo() {
  // Lathe profile: outer wall, rim, inner floor.
  const pts = [
    new Vector2(0, 0.05),
    new Vector2(3.4, 0.05),
    new Vector2(3.5, 0.7),
    new Vector2(3.15, 0.75),
    new Vector2(3.0, 0.25),
    new Vector2(0, 0.25),
  ];
  const basin = new LatheGeometry(pts, 32);
  const pedestal = new CylinderGeometry(0.35, 0.5, 1.6, 12).translate(0, 0.8, 0);
  const bowl = new LatheGeometry(
    [new Vector2(0, 1.5), new Vector2(1.2, 1.6), new Vector2(1.25, 1.85), new Vector2(0, 1.75)],
    24,
  );
  return mergeGeometries([basin, pedestal, bowl])!;
}

function itemsFrom(world: World, zones: HideZone[]): Item[] {
  const items: Item[] = [];
  const index = new BuildingIndex(world.buildings);
  for (const f of world.features ?? []) {
    let kind: Kind | null = null;
    // Only columns / obelisks the map names as such. Other monuments and public art are left out:
    // a stand-in statue there looked fake.
    if (f.cls === 'monument' || f.cls === 'artwork')
      kind = /column/i.test(f.name) ? 'column' : /obelisk|needle|pillar/i.test(f.name) ? 'obelisk' : null;
    if (!kind) continue;
    // Monuments mapped as big buildings (e.g. the Eiffel Tower) are already there: skip those.
    if (index.contains(f.p)) continue;
    const seed = hash01(Math.round(f.p[0] * 13 + f.p[1] * 17), 9);
    items.push({ p: f.p, kind, yaw: seed * Math.PI * 2, s: 0.9 + seed * 0.3, seed });
  }
  // Fountains in the middle of big plazas (fountains aren't in the tiles).
  let fountains = 0;
  for (const a of world.areas) {
    if (a.kind !== 'plaza' || fountains >= 40) continue;
    const ar = area(a.outer);
    if (ar < 900) continue;
    let x = 0;
    let z = 0;
    for (const q of a.outer) {
      x += q[0];
      z += q[1];
    }
    const c: Vec2 = [x / a.outer.length, z / a.outer.length];
    if (!pointInRing(c, a.outer) || index.contains(c)) continue;
    if (items.some((it) => Math.hypot(it.p[0] - c[0], it.p[1] - c[1]) < 8)) continue;
    items.push({
      p: c,
      kind: 'fountain',
      yaw: 0,
      s: Math.min(1.6, Math.max(0.8, Math.sqrt(ar) / 45)),
      seed: hash01(a.id, 3),
    });
    fountains++;
  }
  // Nothing generated where a landmark model stands (a few metres of margin).
  // Made-up plaza fountains keep well clear: the landmark is the plaza's centrepiece.
  const grown = zones.map((z) => ({ ...z, r: z.r + 4 }));
  const wide = zones.map((z) => ({ ...z, r: z.r + 30 }));
  return items.filter((it) => !inZone(it.p, it.kind === 'fountain' ? wide : grown));
}

const STONE = new MeshStandardMaterial({ color: '#b8b2a6', roughness: 0.85 });
const BRONZE = new MeshStandardMaterial({ color: '#4a5a45', roughness: 0.45, metalness: 0.75 });
const WATER = new MeshStandardMaterial({
  color: '#4f8fb8',
  roughness: 0.05,
  metalness: 0.2,
  transparent: true,
  opacity: 0.8,
});
const SPRAY = new MeshStandardMaterial({
  color: '#e8f4ff',
  roughness: 0.2,
  transparent: true,
  opacity: 0.45,
  depthWrite: false,
  side: DoubleSide,
  emissive: '#9cc8e8',
  emissiveIntensity: 0.15,
});

interface Layer {
  geo: BufferGeometry;
  mat: Material;
  kinds: Kind[];
  /** Local transform inside the item (e.g. figure on top of plinth). */
  y?: number;
  scale?: (it: Item) => number;
  color?: (it: Item) => Color;
}

export function Monuments({ world }: { world: World }) {
  const zones = useGame((s) => s.landmarkZones);
  const items = useMemo(() => itemsFrom(world, zones), [world, zones]);
  const tv = useTerrainVersion();
  // Real photo-scanned statue / fountain (public/models/props) when loaded; the blocky procedural
  // ones only as a fallback.
  const models = usePropModels();
  const statueModel = models?.statue;
  const fountainModel = models?.fountain;
  const layers = useMemo<Layer[]>(
    () => [
      ...(statueModel
        ? statueModel.parts.map((p): Layer => ({ geo: p.geometry, mat: p.material, kinds: ['statue'] }))
        : [
            { geo: plinthGeo(1.8, 1.1), mat: STONE, kinds: ['statue'] } as Layer,
            { geo: figureGeo(), mat: BRONZE, kinds: ['statue'], y: 1.8 } as Layer,
          ]),
      { geo: columnGeo(), mat: STONE, kinds: ['column'] },
      { geo: obeliskGeo(), mat: STONE, kinds: ['obelisk'] },
      ...(fountainModel
        ? fountainModel.parts.map((p): Layer => ({ geo: p.geometry, mat: p.material, kinds: ['fountain'] }))
        : [
            { geo: basinGeo(), mat: STONE, kinds: ['fountain'] } as Layer,
            {
              geo: new CylinderGeometry(2.95, 2.95, 0.05, 32).translate(0, 0.55, 0),
              mat: WATER,
              kinds: ['fountain'],
            } as Layer,
          ]),
    ],
    [statueModel, fountainModel],
  );
  // Model fountains: radius of the basin, and where the water jet starts (top tier).
  const fountainR = fountainModel ? Math.max(fountainModel.size.x, fountainModel.size.z) / 2 : 3.4;
  const jetY = fountainModel ? fountainModel.size.y - 0.3 : 0;
  const sprayGeo = useMemo(() => {
    const g = new IcosahedronGeometry(1, 2);
    // Teardrop column of water: stretch up, narrow.
    g.scale(0.35, 1.6, 0.35).translate(0, 3.4, 0);
    return g;
  }, []);
  const fountains = useMemo(() => items.filter((i) => i.kind === 'fountain'), [items]);
  const sprayRef = useRef<InstancedMesh>(null);

  const colliders = useMemo(() => {
    void tv;
    return mergedColliders(
      items.map((it) => ({
        x: it.p[0],
        z: it.p[1],
        r:
          it.kind === 'fountain'
            ? fountainR * it.s
            : it.kind === 'column'
              ? 2.6
              : it.kind === 'obelisk'
                ? 1.5
                : 0.85,
        h:
          it.kind === 'column'
            ? 34
            : it.kind === 'obelisk'
              ? 15
              : it.kind === 'fountain'
                ? 0.8
                : statueModel
                  ? statueModel.size.y
                  : 3.6,
      })),
    );
  }, [items, tv, fountainR, statueModel]);

  // Spray pulses.
  useFrame(({ clock }) => {
    const m = sprayRef.current;
    if (!m) return;
    const mat = new Matrix4();
    const t = clock.elapsedTime;
    fountains.forEach((f, i) => {
      const k = 0.85 + 0.15 * Math.sin(t * 3 + f.seed * 10);
      // Model fountain: a small jet out of the top tier (the spray geometry is centred 3.4 m up).
      const small = jetY > 0 ? 0.35 : 1;
      mat.compose(
        new Vector3(f.p[0], groundY(f.p[0], f.p[1]) + (jetY > 0 ? (jetY - 3.4 * small + 0.3) * f.s : 0), f.p[1]),
        new Quaternion(),
        new Vector3(f.s * k * small, f.s * (0.9 + 0.2 * Math.sin(t * 2.3 + i)) * small, f.s * k * small),
      );
      m.setMatrixAt(i, mat);
    });
    m.instanceMatrix.needsUpdate = true;
  });

  if (items.length === 0) return null;
  return (
    <>
      {layers.map((l, i) => (
        <MonumentLayer
          key={`${i}-${layers.length}-${statueModel ? 1 : 0}${fountainModel ? 1 : 0}`}
          layer={l}
          items={items.filter((it) => l.kinds.includes(it.kind))}
          tv={tv}
        />
      ))}
      {fountains.length > 0 && (
        <instancedMesh
          ref={sprayRef}
          args={[sprayGeo, SPRAY, fountains.length]}
          frustumCulled={false}
        />
      )}
      {colliders && (
        <RigidBody type="fixed" colliders={false}>
          <TrimeshCollider key={`${fountainR}-${statueModel ? 1 : 0}`} args={[colliders.vertices, colliders.indices]} />
        </RigidBody>
      )}
    </>
  );
}

function MonumentLayer({ layer, items, tv }: { layer: Layer; items: Item[]; tv: number }) {
  const ref = useRef<InstancedMesh>(null);
  useEffect(() => {
    const m = ref.current;
    if (!m) return;
    const mat = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    items.forEach((it, i) => {
      const s = layer.scale ? layer.scale(it) : it.s;
      const y = groundY(it.p[0], it.p[1]) + (layer.y ?? 0) * s;
      mat.compose(
        new Vector3(it.p[0], y, it.p[1]),
        q.setFromAxisAngle(up, it.yaw),
        new Vector3(s, s, s),
      );
      m.setMatrixAt(i, mat);
      if (layer.color) m.setColorAt(i, layer.color(it));
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.computeBoundingSphere();
  }, [items, layer, tv]);
  if (items.length === 0) return null;
  return (
    <instancedMesh ref={ref} args={[layer.geo, layer.mat, items.length]} castShadow receiveShadow />
  );
}
