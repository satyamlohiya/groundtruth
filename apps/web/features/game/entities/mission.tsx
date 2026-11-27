'use client';

import { useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { AdditiveBlending, DoubleSide, type Group } from 'three';
import { toast } from '@groundtruth/ui/components/sonner';
import type { Vec2, World } from '@groundtruth/osm';
import { runtime } from '../runtime';
import { useGame } from '../store';
import { groundY } from '../terrain';

const LABELS = [
  'a pizza',
  'a parcel',
  'flowers',
  'a mystery briefcase',
  'groceries',
  'a birthday cake',
  'documents',
];

/** A delivery target: a graph node 250–700 m from `from`, preferring named roads. */
export function newMission(world: World, from: Vec2) {
  const nodes = world.graph.nodes;
  if (nodes.length === 0) return null;
  let best = nodes[0]!;
  for (let i = 0; i < 60; i++) {
    const n = nodes[Math.floor(Math.random() * nodes.length)]!;
    const d = Math.hypot(n.p[0] - from[0], n.p[1] - from[1]);
    const x = world.extent;
    if (
      d > 250 &&
      d < 700 &&
      n.p[0] > x.minX + 20 &&
      n.p[0] < x.maxX - 20 &&
      n.p[1] > x.minZ + 20 &&
      n.p[1] < x.maxZ - 20
    ) {
      best = n;
      break;
    }
    if (d > Math.hypot(best.p[0] - from[0], best.p[1] - from[1])) best = n;
  }
  const distance = Math.hypot(best.p[0] - from[0], best.p[1] - from[1]);
  return {
    target: best.p,
    reward: Math.round(40 + distance * 0.25),
    label: LABELS[Math.floor(Math.random() * LABELS.length)]!,
    startedAt: performance.now(),
    distance,
  };
}

/** Beacon at the delivery target; completing it pays out and starts the next one. */
export function MissionBeacon({ world }: { world: World }) {
  const mission = useGame((s) => s.mission);
  const enabled = useGame((s) => s.missions);
  const ring = useRef<Group>(null);

  // Delivery jobs are opt-in (pause menu): start one when switched on, drop it when switched off.
  useEffect(() => {
    const s = useGame.getState();
    if (!enabled) {
      if (s.mission) s.set({ mission: null });
    } else if (!s.mission) {
      s.set({ mission: newMission(world, [runtime.focus.x, runtime.focus.z]) });
    }
  }, [world, enabled]);

  useFrame((state) => {
    const s = useGame.getState();
    const m = s.mission;
    if (ring.current) {
      ring.current.rotation.y = state.clock.elapsedTime * 1.5;
      ring.current.position.y = 0.3 + Math.sin(state.clock.elapsedTime * 3) * 0.15;
    }
    if (!m || !s.missions || s.paused || s.status !== 'ready') return;
    const d = Math.hypot(runtime.focus.x - m.target[0], runtime.focus.z - m.target[1]);
    if (d < 8) {
      const secs = (performance.now() - m.startedAt) / 1000;
      // Bonus for beating ~10 m/s average.
      const par = m.distance / 10 + 20;
      const bonus = Math.max(0, Math.round((par - secs) * 2));
      const total = m.reward + bonus;
      toast.success(`Delivered ${m.label}! +$${total}`, {
        description:
          bonus > 0
            ? `$${m.reward} + $${bonus} speed bonus (${secs.toFixed(0)} s)`
            : `${secs.toFixed(0)} s`,
      });
      s.set({
        cash: s.cash + total,
        deliveries: s.deliveries + 1,
        mission: newMission(world, [runtime.focus.x, runtime.focus.z]),
      });
    }
  });

  if (!mission) return null;
  return (
    <group
      position={[
        mission.target[0],
        groundY(mission.target[0], mission.target[1]),
        mission.target[1],
      ]}
    >
      <mesh position={[0, 40, 0]}>
        <cylinderGeometry args={[2.2, 2.2, 80, 24, 1, true]} />
        <meshBasicMaterial
          color="#e4e4e7"
          transparent
          opacity={0.16}
          side={DoubleSide}
          depthWrite={false}
          blending={AdditiveBlending}
        />
      </mesh>
      <group ref={ring}>
        <mesh rotation-x={-Math.PI / 2}>
          <ringGeometry args={[4.2, 5, 40]} />
          <meshBasicMaterial color="#fafafa" transparent opacity={0.8} side={DoubleSide} />
        </mesh>
      </group>
    </group>
  );
}
