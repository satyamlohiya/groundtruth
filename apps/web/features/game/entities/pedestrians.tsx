'use client';

import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { Frustum, Matrix4, Quaternion, Sphere, Vector3 } from 'three';
import { polylineLength, sampleAt, roadSidewalk, type Road, type World } from '@groundtruth/osm';
import { runtime } from '../runtime';
import { groundY } from '../terrain';
import { useGame } from '../store';
import { addWanted } from '../wanted';
import { animatePerson, Person, type PersonParts } from './models';

interface Walkway {
  road: Road;
  length: number;
  /** Lateral offsets people walk at. */
  lanes: number[];
}

interface Knocked {
  vel: Vector3;
  spin: number;
  t: number;
  /** Knocked down in a fight (gets back up and runs off) rather than run over (stays down). */
  getsUp: boolean;
  /** Lying on the ground since. */
  downAt: number;
  rising: boolean;
}

interface Ped {
  parts: PersonParts;
  way: Walkway | null;
  along: number;
  dir: 1 | -1;
  lane: number;
  /** Walking pace (m/s). */
  pace: number;
  /** Current speed (m/s), eased. */
  speed: number;
  phase: number;
  pos: Vector3;
  heading: number;
  knocked: Knocked | null;
  /** Standing still for this many more seconds (stopped to look around / wait). */
  pause: number;
  /** Running away for this many more seconds. */
  flee: number;
  /** Hits left before going down. */
  hp: number;
  /** Shoved by a blow: remaining push (m/s along x/z), decays quickly. */
  push: Vector3;
  animAcc: number;
  /** Casting a shadow (only near the player). */
  shadow?: boolean;
  look: { shirt: string; pants: string; skin: string };
}

const SHIRTS = ['#3b6ea8', '#c94f4f', '#e3e3e3', '#2f2f2f', '#5f9e5a', '#d1a03a', '#7b4fa3', '#e07a5f', '#264653'];
const PANTS = ['#2a3448', '#3d3d3d', '#5b4a3a', '#1f2a36', '#6b6b6b', '#8a7a5a'];
const SKIN = ['#f1c7a5', '#d9a47e', '#b67b55', '#8d5a3b', '#5e3b26'];
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]!;

// Realistic rigged people are expensive (skinning + ~70 bones each): keep the crowd modest, a few
// more on high quality. They spawn fairly close so the ones there are, are seen.
const MAX = 26;
const MAX_HIGH = 40;
const FLEE_SPEED = 4.4;
const HP = 3;
const q = new Quaternion();
const local = new Vector3();
/**
 * Skinned bodies can't be frustum-culled by three.js (their bounds don't follow the animation), so
 * every pedestrian was drawn, and cast a shadow, even behind the camera. Each one is culled here by
 * a sphere round the body (generous, so a shadow falling into view still shows), and only those
 * within SHADOW_DIST cast shadows (a far figure's shadow is a few pixels).
 */
const CULL_RADIUS = 3;
const SHADOW_DIST = 45;
const frustum = new Frustum();
const viewProj = new Matrix4();
const bodySphere = new Sphere();

export function Pedestrians({ world }: { world: World }) {
  const walkways = useMemo<Walkway[]>(
    () =>
      world.roads
        // Not on flyovers (people walk at ground level).
        .filter((r) => !r.elev && (r.sidewalk || (r.kind === 'path' && r.width >= 1.5)))
        .map((r) => ({
          road: r,
          length: polylineLength(r.points),
          lanes: r.sidewalk ? [-(r.width / 2 + roadSidewalk(r) / 2), r.width / 2 + roadSidewalk(r) / 2] : [-r.width / 4, r.width / 4],
        }))
        .filter((w) => w.length > 12),
    [world],
  );
  // People stay the same as the map streams; they just re-pick walkways when respawning.
  const hasWalkways = walkways.length > 0;
  const high = useGame((st) => st.quality) === 'high';
  const peds = useMemo<Ped[]>(
    () =>
      Array.from({ length: hasWalkways ? (high ? MAX_HIGH : MAX) : 0 }, () => ({
        parts: { root: null, legL: null, legR: null, armL: null, armR: null },
        way: null,
        along: 0,
        dir: 1,
        lane: 0,
        pace: 1.3,
        speed: 1.3,
        phase: Math.random() * 6,
        pos: new Vector3(0, -50, 0),
        heading: 0,
        knocked: null,
        pause: 0,
        flee: 0,
        hp: HP,
        push: new Vector3(),
        animAcc: 0,
        look: { shirt: pick(SHIRTS), pants: pick(PANTS), skin: pick(SKIN) },
      })),
    [hasWalkways, high],
  );

  const respawn = (p: Ped, focus: Vector3) => {
    for (let i = 0; i < 30; i++) {
      const w = pick(walkways);
      const along = Math.random() * w.length;
      const s = sampleAt(w.road.points, along);
      const d = Math.hypot(s.p[0] - focus.x, s.p[1] - focus.z);
      if (d < 20 || d > 115) continue;
      p.way = w;
      p.along = along;
      p.dir = Math.random() < 0.5 ? 1 : -1;
      p.lane = pick(w.lanes) + (Math.random() - 0.5) * 0.6;
      // Everyone walks at their own pace (the animation is matched to it).
      p.pace = 1.05 + Math.random() * 0.65;
      p.speed = p.pace;
      p.knocked = null;
      p.pause = 0;
      p.flee = 0;
      p.hp = HP;
      p.push.set(0, 0, 0);
      p.parts.anim?.reset();
      if (p.parts.root) p.parts.root.rotation.set(0, 0, 0);
      return;
    }
    p.way = null;
  };

  /** Turn to run away from (x, z) along the walkway. */
  const startFleeing = (p: Ped, x: number, z: number, seconds: number) => {
    if (!p.way) return;
    const s = sampleAt(p.way.road.points, p.along);
    const away = (p.pos.x - x) * s.dir[0] + (p.pos.z - z) * s.dir[1];
    p.dir = away >= 0 ? 1 : -1;
    p.flee = Math.max(p.flee, seconds);
    p.pause = 0;
  };

  // Punches and kicks from the player.
  useEffect(() => {
    runtime.melee = {
      target(x, z, fx, fz, range) {
        let best: Ped | null = null;
        let bestD = range;
        for (const p of peds) {
          if (!p.way || p.knocked) continue;
          const dx = p.pos.x - x;
          const dz = p.pos.z - z;
          const d = Math.hypot(dx, dz);
          // Within ~60° of where you're aiming.
          if (d < bestD && dx * fx + dz * fz > d * 0.5) {
            best = p;
            bestD = d;
          }
        }
        return best ? { x: best.pos.x, z: best.pos.z } : null;
      },
      hit(x, z, fx, fz, reach, kind, clip) {
        let n = 0;
        for (const p of peds) {
          if (!p.way || p.knocked) continue;
          const dx = p.pos.x - x;
          const dz = p.pos.z - z;
          const ahead = dx * fx + dz * fz;
          const side = Math.abs(-dx * fz + dz * fx);
          // A body is ~0.5 m across: the fist / foot only has to reach its near side.
          if (ahead < -0.1 || ahead > reach + 0.45 || side > 0.75) continue;
          n++;
          p.hp -= kind === 'kick' ? 2 : clip === 'punch-jab' ? 1 : 1.5;
          // Face the attacker, so a knock-down falls backwards away from them.
          p.heading = Math.atan2(dz, -dx);
          if (p.hp <= 0) {
            const power = kind === 'kick' ? 3.6 : 2.6;
            p.knocked = {
              vel: new Vector3(fx * power, 2.2, fz * power),
              spin: 5,
              t: 0,
              getsUp: true,
              downAt: -1,
              rising: false,
            };
            p.pos.y += 0.01;
            p.parts.anim?.knockDown();
            addWanted(1, 4000);
          } else {
            // Rock back from the blow, get shoved a little, then run off.
            const h = p.heading;
            // Blow direction in the body's frame (body faces +z, +x = its left).
            const bz = fx * Math.cos(h) - fz * Math.sin(h);
            const bx = -fx * Math.sin(h) - fz * Math.cos(h);
            p.parts.anim?.recoil(bx, bz);
            p.push.set(fx, 0, fz).multiplyScalar(kind === 'kick' ? 2.4 : 1.6);
            startFleeing(p, x, z, 10);
          }
        }
        // Everyone who saw it gets out of there.
        if (n) {
          for (const p of peds) {
            if (!p.way || p.knocked) continue;
            if (Math.hypot(p.pos.x - x, p.pos.z - z) < 20) startFleeing(p, x, z, 6 + Math.random() * 5);
          }
        }
        return n;
      },
    };
    return () => {
      runtime.melee = null;
    };
  }, [peds]);

  useFrame(({ camera }, rawDt) => {
    const s = useGame.getState();
    if (s.status !== 'ready') return;
    const dt = Math.min(rawDt, 0.05);
    const focus = runtime.focus;
    camera.updateMatrixWorld();
    frustum.setFromProjectionMatrix(viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const car = s.vehicleId !== null ? runtime.vehicles.get(s.vehicleId) : undefined;

    for (const p of peds) {
      if (!p.way || (!p.knocked && p.pos.distanceTo(focus) > 150)) respawn(p, focus);
      const root = p.parts.root;
      // Nobody spawned yet (no walkway in range) or out of view: not drawn.
      bodySphere.center.set(p.pos.x, p.pos.y + 1, p.pos.z);
      bodySphere.radius = CULL_RADIUS;
      const seen = !!p.way && frustum.intersectsSphere(bodySphere);
      if (root) root.visible = seen;
      if (!p.way || !root) continue;
      if (s.paused) continue;
      const dist = p.pos.distanceTo(focus);
      const shadow = dist < SHADOW_DIST;
      if (p.shadow !== shadow) {
        p.shadow = shadow;
        root.traverse((o) => (o.castShadow = shadow));
      }
      // Animation detail by distance: every frame up close, every 3rd far away, not at all unseen
      // (the time saved up is played on the next update, capped).
      p.animAcc += dt;
      const animate = seen && (dist < 45 || p.animAcc > 0.1);
      const animDt = Math.min(p.animAcc, 0.25);
      if (animate) p.animAcc = 0;

      if (p.knocked) {
        const k = p.knocked;
        k.t += dt;
        const floor = groundY(p.pos.x, p.pos.z);
        if (p.pos.y > floor || k.vel.y > 0) {
          k.vel.y -= 20 * dt;
          p.pos.addScaledVector(k.vel, dt);
          root.rotation.z = Math.min(Math.PI / 2, root.rotation.z + k.spin * dt);
          if (p.pos.y <= floor) {
            p.pos.y = floor;
            k.vel.set(0, 0, 0);
            k.downAt = k.t;
            root.rotation.set(0, root.rotation.y, Math.PI / 2);
            p.parts.anim?.settle();
          }
        } else if (k.getsUp && k.downAt >= 0 && k.t - k.downAt > 3.5) {
          // Back on their feet (over ~0.7 s), then off they run.
          if (!k.rising) {
            k.rising = true;
            p.parts.anim?.getUp();
          }
          root.rotation.z = Math.max(0, root.rotation.z - dt * 2.4);
          if (root.rotation.z <= 0) {
            p.knocked = null;
            p.hp = HP;
            // Carry on from where they landed: re-anchor along / across the walkway.
            const smp = sampleAt(p.way.road.points, p.along);
            const ox = p.pos.x - (smp.p[0] - smp.dir[1] * p.lane);
            const oz = p.pos.z - (smp.p[1] + smp.dir[0] * p.lane);
            p.along = Math.min(Math.max(p.along + ox * smp.dir[0] + oz * smp.dir[1], 0), p.way.length);
            p.lane = Math.max(-8, Math.min(8, p.lane - ox * smp.dir[1] + oz * smp.dir[0]));
            startFleeing(p, focus.x, focus.z, 12);
          }
        }
        root.position.copy(p.pos);
        if (animate) animatePerson(p.parts, animDt, { speed: 0, grounded: true, vy: 0 }, p.phase);
        if (!k.getsUp && k.t > 6) p.way = null;
        continue;
      }

      // Pace: run away, stop now and then, or stroll.
      if (p.flee > 0) p.flee -= dt;
      else if (p.pause > 0) p.pause -= dt;
      else if (Math.random() < dt / 25) p.pause = 2 + Math.random() * 5;
      const want = p.flee > 0 ? FLEE_SPEED : p.pause > 0 ? 0 : p.pace;
      p.speed += (want - p.speed) * Math.min(1, dt * (want > p.speed ? 2.5 : 4));

      p.along += p.dir * p.speed * dt;
      if (p.along < 0 || p.along > p.way.length) {
        p.dir = p.dir === 1 ? -1 : 1;
        p.along = Math.min(Math.max(p.along, 0), p.way.length);
      }
      const smp = sampleAt(p.way.road.points, p.along);
      // A shove from a blow moves them off their line for a moment.
      if (p.push.lengthSq() > 0.01) {
        p.along += (p.push.x * smp.dir[0] + p.push.z * smp.dir[1]) * dt;
        p.lane += (p.push.x * -smp.dir[1] + p.push.z * smp.dir[0]) * dt;
        p.push.multiplyScalar(Math.max(0, 1 - dt * 6));
      }
      const dx = smp.dir[0] * p.dir;
      const dz = smp.dir[1] * p.dir;
      const px = smp.p[0] - smp.dir[1] * p.lane;
      const pz = smp.p[1] + smp.dir[0] * p.lane;
      p.pos.set(px, groundY(px, pz), pz);
      // Turn smoothly towards where they're going (and back after facing an attacker).
      let dh = Math.atan2(-dz, dx) - p.heading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      p.heading += dh * Math.min(1, dt * (p.push.lengthSq() > 0.01 ? 0 : 5));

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
            getsUp: false,
            downAt: -1,
            rising: false,
          };
          p.pos.y += 0.01;
          p.parts.anim?.knockDown();
          addWanted(1, 2500);
          continue;
        }
      }

      root.position.copy(p.pos);
      root.rotation.set(0, p.heading, 0);
      p.phase += dt * p.speed * 4.2;
      if (animate) animatePerson(p.parts, animDt, { speed: p.speed, grounded: true, vy: 0 }, p.phase);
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
