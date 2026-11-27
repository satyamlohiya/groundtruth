'use client';

import { useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { Quaternion, Vector3 } from 'three';
import { polylineLength, sampleAt, type Road, type World } from '@groundtruth/osm';
import { SIDEWALK } from '../scene/geometry';
import { runtime } from '../runtime';
import { groundY } from '../terrain';
import { useGame } from '../store';
import { addWanted } from '../wanted';
import { animateWalk, Person, type PersonParts } from './models';

interface Walkway {
  road: Road;
  length: number;
  /** Lateral offsets people walk at. */
  lanes: number[];
}

interface Ped {
  parts: PersonParts;
  way: Walkway | null;
  along: number;
  dir: 1 | -1;
  lane: number;
  speed: number;
  phase: number;
  pos: Vector3;
  heading: number;
  knocked: { vel: Vector3; spin: number; t: number } | null;
  look: { shirt: string; pants: string; skin: string };
}

const SHIRTS = ['#3b6ea8', '#c94f4f', '#e3e3e3', '#2f2f2f', '#5f9e5a', '#d1a03a', '#7b4fa3', '#e07a5f', '#264653'];
const PANTS = ['#2a3448', '#3d3d3d', '#5b4a3a', '#1f2a36', '#6b6b6b', '#8a7a5a'];
const SKIN = ['#f1c7a5', '#d9a47e', '#b67b55', '#8d5a3b', '#5e3b26'];
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]!;

// Realistic rigged people are expensive (skinning + ~70 bones each): keep the crowd modest.
const MAX = 26;
const q = new Quaternion();
const local = new Vector3();

export function Pedestrians({ world }: { world: World }) {
  const walkways = useMemo<Walkway[]>(
    () =>
      world.roads
        .filter((r) => r.sidewalk || (r.kind === 'path' && r.width >= 1.5))
        .map((r) => ({
          road: r,
          length: polylineLength(r.points),
          lanes: r.sidewalk ? [-(r.width / 2 + SIDEWALK / 2), r.width / 2 + SIDEWALK / 2] : [-r.width / 4, r.width / 4],
        }))
        .filter((w) => w.length > 12),
    [world],
  );
  // People stay the same as the map streams; they just re-pick walkways when respawning.
  const hasWalkways = walkways.length > 0;
  const peds = useMemo<Ped[]>(
    () =>
      Array.from({ length: hasWalkways ? MAX : 0 }, () => ({
        parts: { root: null, legL: null, legR: null, armL: null, armR: null },
        way: null,
        along: 0,
        dir: 1,
        lane: 0,
        speed: 1.3,
        phase: Math.random() * 6,
        pos: new Vector3(0, -50, 0),
        heading: 0,
        knocked: null,
        look: { shirt: pick(SHIRTS), pants: pick(PANTS), skin: pick(SKIN) },
      })),
    [hasWalkways],
  );

  const respawn = (p: Ped, focus: Vector3) => {
    for (let i = 0; i < 30; i++) {
      const w = pick(walkways);
      const along = Math.random() * w.length;
      const s = sampleAt(w.road.points, along);
      const d = Math.hypot(s.p[0] - focus.x, s.p[1] - focus.z);
      if (d < 25 || d > 150) continue;
      p.way = w;
      p.along = along;
      p.dir = Math.random() < 0.5 ? 1 : -1;
      p.lane = pick(w.lanes) + (Math.random() - 0.5) * 0.6;
      p.speed = 1.1 + Math.random() * 0.6;
      p.knocked = null;
      if (p.parts.root) p.parts.root.rotation.set(0, 0, 0);
      return;
    }
    p.way = null;
  };

  useFrame((_, rawDt) => {
    const s = useGame.getState();
    if (s.status !== 'ready') return;
    const dt = Math.min(rawDt, 0.05);
    const focus = runtime.focus;
    const car = s.vehicleId !== null ? runtime.vehicles.get(s.vehicleId) : undefined;

    for (const p of peds) {
      if (!p.way || (!p.knocked && p.pos.distanceTo(focus) > 190)) respawn(p, focus);
      const root = p.parts.root;
      if (!p.way || !root) continue;
      if (s.paused) continue;

      if (p.knocked) {
        const k = p.knocked;
        k.t += dt;
        const floor = groundY(p.pos.x, p.pos.z);
        if (p.pos.y > floor || k.vel.y > 0) {
          k.vel.y -= 20 * dt;
          p.pos.addScaledVector(k.vel, dt);
          root.rotation.z += k.spin * dt;
          if (p.pos.y <= floor) {
            p.pos.y = floor;
            k.vel.set(0, 0, 0);
            root.rotation.set(0, root.rotation.y, Math.PI / 2);
          }
        }
        root.position.copy(p.pos);
        if (k.t > 6) p.way = null;
        continue;
      }

      p.along += p.dir * p.speed * dt;
      if (p.along < 0 || p.along > p.way.length) {
        p.dir = p.dir === 1 ? -1 : 1;
        p.along = Math.min(Math.max(p.along, 0), p.way.length);
      }
      const smp = sampleAt(p.way.road.points, p.along);
      const dx = smp.dir[0] * p.dir;
      const dz = smp.dir[1] * p.dir;
      const px = smp.p[0] - smp.dir[1] * p.lane;
      const pz = smp.p[1] + smp.dir[0] * p.lane;
      p.pos.set(px, groundY(px, pz), pz);
      p.heading = Math.atan2(-dz, dx);

      // Hit by the player's car?
      if (car) {
        const t = car.body.translation();
        const r = car.body.rotation();
        local.set(p.pos.x - t.x, 0, p.pos.z - t.z).applyQuaternion(q.set(r.x, r.y, r.z, r.w).invert());
        const v = car.body.linvel();
        const sp = Math.hypot(v.x, v.z);
        if (sp > 3 && Math.abs(local.x) < 2.6 && Math.abs(local.z) < 1.25) {
          p.knocked = {
            vel: new Vector3(v.x * 0.8, 3 + sp * 0.2, v.z * 0.8),
            spin: (Math.random() < 0.5 ? -1 : 1) * (4 + sp * 0.2),
            t: 0,
          };
          p.pos.y += 0.01;
          addWanted(1, 2500);
          continue;
        }
      }

      root.position.copy(p.pos);
      root.rotation.set(0, p.heading, 0);
      p.phase += dt * p.speed * 4.2;
      animateWalk(p.parts, p.phase, 0.8);
    }
  });

  return (
    <>
      {peds.map((p, i) => (
        <Person key={i} parts={p.parts} {...p.look} />
      ))}
    </>
  );
}
