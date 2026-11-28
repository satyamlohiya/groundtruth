'use client';

import { useEffect, useMemo } from 'react';
import { RigidBody, TrimeshCollider } from '@react-three/rapier';
import { BufferAttribute, BufferGeometry, Color, DoubleSide, MeshStandardMaterial } from 'three';
import { offsetPolyline, roadSidewalk, type Road, type Vec2, type World } from '@groundtruth/osm';
import { groundY } from '../terrain';
import { junctionEnds, Ribbons, SURFACE } from './geometry';
import { createRoadMaterial } from './materials';

/**
 * Flyovers: bridges that pass over other roads, raised to the height `elevateBridges` gave them
 * (Road.elev). Each is a concrete deck with parapets on hammerhead piers, the usual road surface on
 * top (lane markings and all), and one trimesh collider so cars drive over and under it.
 * The chunks leave these roads out of their flat road meshes (see city.tsx).
 */

/** Deck slab thickness (m). */
const SLAB = 1.1;
const PARAPET = 0.95;
const PARAPET_T = 0.35;
/** Road surface above the concrete (pavement / carriageway), like the ground roads' lift. */
const LIFT_UNDER = 0.05;
const LIFT_OVER = 0.08;
/** A pier every PIER_EVERY m where the deck is at least PIER_MIN m up. */
const PIER_EVERY = 30;
const PIER_MIN = 3.2;

const CONCRETE = new Color('#b9b3a8');
const UNDERSIDE = new Color('#a39e95');
const PIER = new Color('#aaa49a');

export function Flyovers({ world }: { world: World }) {
  const decks = useMemo(() => world.roads.filter((r) => r.elev && r.drivable), [world]);
  // The world is recomposed whenever a tile loads: rebuild only when the flyovers themselves change.
  const key = decks.map((r) => `${r.id}:${r.points.length}:${r.points[0]![0].toFixed(1)}:${r.elev![1]?.toFixed(2)}`).join('|');
  const built = useMemo(
    () => (decks.length ? buildFlyovers(decks, world.roads) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  const mats = useMemo(() => {
    const surface = (k: number) => {
      const m = createRoadMaterial();
      // Drawn after the concrete it lies on, never hiding what's under the deck.
      m.depthWrite = false;
      m.polygonOffset = true;
      m.polygonOffsetFactor = -k;
      m.polygonOffsetUnits = -4 * k;
      return m;
    };
    return {
      under: surface(2),
      over: surface(3),
      concrete: new MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0, side: DoubleSide }),
    };
  }, []);
  useEffect(
    () => () => {
      built?.under.dispose();
      built?.over.dispose();
      built?.solid.dispose();
    },
    [built],
  );
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  if (!built) return null;
  return (
    <group>
      <mesh geometry={built.solid} material={mats.concrete} castShadow receiveShadow />
      <mesh geometry={built.under} material={mats.under} renderOrder={1} receiveShadow />
      <mesh geometry={built.over} material={mats.over} renderOrder={2} receiveShadow />
      <RigidBody key={key} type="fixed" colliders={false} friction={0.9}>
        <TrimeshCollider args={[built.colliderVertices, built.colliderIndices]} />
      </RigidBody>
    </group>
  );
}

/** Concrete triangles (drawn and collided with). */
class Solid {
  pos: number[] = [];
  col: number[] = [];

  tri(a: number[], b: number[], c: number[], colour: Color) {
    this.pos.push(...a, ...b, ...c);
    for (let k = 0; k < 3; k++) this.col.push(colour.r, colour.g, colour.b);
  }

  quad(a: number[], b: number[], c: number[], d: number[], colour: Color) {
    this.tri(a, b, c, colour);
    this.tri(a, c, d, colour);
  }

  /** Box between heights y0..y1 at centre c, `dir` along, half sizes along / across. */
  box(c: Vec2, dir: Vec2, along: number, across: number, y0: number, y1: number, colour: Color, taper = 0) {
    const n: Vec2 = [-dir[1], dir[0]];
    const corner = (sa: number, sn: number, y: number, shrink: number) => [
      c[0] + dir[0] * along * sa + n[0] * (across - shrink) * sn,
      y,
      c[1] + dir[1] * along * sa + n[1] * (across - shrink) * sn,
    ];
    const ring = (y: number, shrink: number) => [corner(-1, -1, y, shrink), corner(1, -1, y, shrink), corner(1, 1, y, shrink), corner(-1, 1, y, shrink)];
    const lo = ring(y0, taper);
    const hi = ring(y1, 0);
    for (let k = 0; k < 4; k++) this.quad(lo[k]!, lo[(k + 1) % 4]!, hi[(k + 1) % 4]!, hi[k]!, colour);
    this.quad(hi[0]!, hi[1]!, hi[2]!, hi[3]!, colour);
    this.quad(lo[0]!, lo[3]!, lo[2]!, lo[1]!, colour);
  }

  geometry() {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

/** Ground-level carriageways and railways, for keeping piers off them. */
class GroundRoads {
  private cells = new Map<string, { a: Vec2; b: Vec2; hw: number }[]>();
  private static C = 30;

  constructor(roads: Road[]) {
    for (const r of roads) {
      if (r.elev || !(r.drivable || r.kind === 'rail')) continue;
      const hw = r.kind === 'rail' ? 2.5 : r.width / 2 + (r.sidewalk ? Math.min(2, roadSidewalk(r)) : 0.5);
      for (let i = 0; i < r.points.length - 1; i++) {
        const a = r.points[i]!;
        const b = r.points[i + 1]!;
        const C = GroundRoads.C;
        for (let x = Math.floor((Math.min(a[0], b[0]) - hw) / C); x <= Math.floor((Math.max(a[0], b[0]) + hw) / C); x++) {
          for (let z = Math.floor((Math.min(a[1], b[1]) - hw) / C); z <= Math.floor((Math.max(a[1], b[1]) + hw) / C); z++) {
            const k = `${x},${z}`;
            let list = this.cells.get(k);
            if (!list) this.cells.set(k, (list = []));
            list.push({ a, b, hw });
          }
        }
      }
    }
  }

  /** Is the point on (or within `margin` of) a road? */
  blocked(p: Vec2, margin: number) {
    const C = GroundRoads.C;
    for (const s of this.cells.get(`${Math.floor(p[0] / C)},${Math.floor(p[1] / C)}`) ?? []) {
      const dx = s.b[0] - s.a[0];
      const dz = s.b[1] - s.a[1];
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dz) / l2));
      if (Math.hypot(p[0] - s.a[0] - dx * t, p[1] - s.a[1] - dz * t) < s.hw + margin) return true;
    }
    return false;
  }
}

function buildFlyovers(decks: Road[], all: Road[]) {
  const under = new Ribbons();
  const over = new Ribbons();
  const solid = new Solid();
  const collider = new Solid();
  const ends = junctionEnds(all);
  const ground = new GroundRoads(all);

  for (const r of decks) {
    const elev = r.elev!;
    const pts = r.points;
    const gy = pts.map((p) => groundY(p[0], p[1]));
    const top = elev.map((e, i) => gy[i]! + e);
    const hw = r.width / 2;
    const side = r.sidewalk ? roadSidewalk(r) : 0.7;
    const W = hw + side + PARAPET_T;

    // Road surface: pavements (or a hard shoulder) under the carriageway.
    under.ribbon(pts, hw + side, r.sidewalk ? SURFACE.sidewalk : SURFACE.plain, true, [false, false], top.map((y) => y + LIFT_UNDER));
    const lanes = Math.min(8, r.lanes);
    over.ribbon(pts, hw, SURFACE.asphalt + 10 * lanes + (r.oneway ? 100 : 0), true, ends(r), top.map((y) => y + LIFT_OVER));

    // Concrete deck: top, underside, outer faces, parapets (growing from nothing at ground level).
    const L = offsetPolyline(pts, -W);
    const R = offsetPolyline(pts, W);
    const Li = offsetPolyline(pts, -(W - PARAPET_T));
    const Ri = offsetPolyline(pts, W - PARAPET_T);
    const bottom = elev.map((e, i) => gy[i]! + Math.max(0, e - SLAB));
    const wall = elev.map((e) => PARAPET * smooth(e / 1.5));
    const v = (p: Vec2, y: number) => [p[0], y, p[1]];
    for (let i = 0; i < pts.length - 1; i++) {
      if (Math.max(elev[i]!, elev[i + 1]!) < 0.05) continue;
      const j = i + 1;
      const both = (fn: (s: Solid) => void) => {
        fn(solid);
        fn(collider);
      };
      // Deck top (the road surface lies on it).
      both((s) => s.quad(v(L[i]!, top[i]!), v(R[i]!, top[i]!), v(R[j]!, top[j]!), v(L[j]!, top[j]!), CONCRETE));
      // Underside.
      both((s) => s.quad(v(L[i]!, bottom[i]!), v(L[j]!, bottom[j]!), v(R[j]!, bottom[j]!), v(R[i]!, bottom[i]!), UNDERSIDE));
      for (const [O, I] of [
        [L, Li],
        [R, Ri],
      ] as const) {
        // Outer face, slab and parapet in one.
        both((s) => s.quad(v(O[i]!, bottom[i]!), v(O[j]!, bottom[j]!), v(O[j]!, top[j]! + wall[j]!), v(O[i]!, top[i]! + wall[i]!), CONCRETE));
        if (wall[i]! + wall[j]! < 0.02) continue;
        // Parapet: inner face and coping.
        both((s) => s.quad(v(I[i]!, top[i]!), v(I[j]!, top[j]!), v(I[j]!, top[j]! + wall[j]!), v(I[i]!, top[i]! + wall[i]!), CONCRETE));
        both((s) => s.quad(v(I[i]!, top[i]! + wall[i]!), v(I[j]!, top[j]! + wall[j]!), v(O[j]!, top[j]! + wall[j]!), v(O[i]!, top[i]! + wall[i]!), CONCRETE));
      }
    }

    // Hammerhead piers, kept off the roads and railways below.
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
    const total = cum[cum.length - 1]!;
    const at = (d: number) => {
      let i = 0;
      while (i < pts.length - 2 && cum[i + 1]! < d) i++;
      const l = cum[i + 1]! - cum[i]! || 1;
      const t = Math.max(0, Math.min(1, (d - cum[i]!) / l));
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const dir: Vec2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t] as Vec2, dir, e: elev[i]! + (elev[i + 1]! - elev[i]!) * t };
    };
    const COL_ACROSS = Math.min(1.4, hw * 0.5);
    for (let d = PIER_EVERY / 2; d < total - 4; d += PIER_EVERY) {
      for (const shift of [0, 4, -4, 8, -8, 12, -12]) {
        const s = at(Math.max(2, Math.min(total - 2, d + shift)));
        if (s.e < PIER_MIN) break;
        const n: Vec2 = [-s.dir[1], s.dir[0]];
        const feet: Vec2[] = [-1, 0, 1].map((k) => [s.p[0] + n[0] * COL_ACROSS * k, s.p[1] + n[1] * COL_ACROSS * k]);
        if (feet.some((f) => ground.blocked(f, 1.2))) continue;
        const g = groundY(s.p[0], s.p[1]);
        const under = g + s.e - SLAB;
        // Column, then the cap that spreads under the deck.
        solid.box(s.p, s.dir, 0.8, COL_ACROSS, g - 0.4, under - 0.9, PIER);
        solid.box(s.p, s.dir, 0.95, W - 0.3, under - 0.9, under, PIER, W - 0.3 - COL_ACROSS);
        collider.box(s.p, s.dir, 0.8, COL_ACROSS, g - 0.4, under, PIER);
        break;
      }
    }
  }

  const colliderVertices = new Float32Array(collider.pos);
  const colliderIndices = new Uint32Array(colliderVertices.length / 3).map((_, i) => i);
  return { under: under.geometry(), over: over.geometry(), solid: solid.geometry(), colliderVertices, colliderIndices };
}

const smooth = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};
