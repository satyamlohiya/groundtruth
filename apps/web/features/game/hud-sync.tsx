'use client';

import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { closestOnSegment, type World } from '@groundtruth/osm';
import { bodyHeading, nearestCar } from './entities/player';
import { interiorPrompt } from './interiors/interiors';
import { runtime } from './runtime';
import { useGame } from './store';

/** Copies live game state into the store ~10x a second for the React HUD. */
export function HudSync({ world, onPrompt }: { world: World; onPrompt: (p: string | null) => void }) {
  const last = useRef(0);
  const lastStreet = useRef(0);
  const street = useRef('');
  const prompt = useRef<string | null>(null);

  useFrame(() => {
    const now = performance.now();
    if (now - last.current < 100) return;
    last.current = now;
    const s = useGame.getState();
    const f = runtime.focus;
    let heading = runtime.cameraYaw;
    let speed = 0;
    if (s.mode === 'car' && s.vehicleId !== null) {
      const v = runtime.vehicles.get(s.vehicleId);
      if (v) {
        heading = bodyHeading(v.body.rotation());
        const lv = v.body.linvel();
        speed = Math.hypot(lv.x, lv.z) * 3.6;
      }
    }
    if (now - lastStreet.current > 500) {
      lastStreet.current = now;
      let best = 25 * 25;
      let name = '';
      for (const r of world.streets) {
        for (let i = 1; i < r.points.length; i++) {
          const h = closestOnSegment([f.x, f.z], r.points[i - 1]!, r.points[i]!);
          if (h.d2 < best) {
            best = h.d2;
            name = r.name;
          }
        }
      }
      street.current = name;
    }
    s.set({ hud: { x: f.x, z: f.z, heading, cameraHeading: runtime.cameraYaw, speed, street: street.current } });

    let p: string | null = null;
    if (s.mode === 'foot') {
      // A door right next to you wins over a car nearby.
      p = interiorPrompt();
      const near = p ? undefined : nearestCar(f);
      if (near) p = near.kind === 'npc' ? 'Press F to take this car' : 'Press F to get in';
    } else p = null;
    if (p !== prompt.current) {
      prompt.current = p;
      onPrompt(p);
    }
  });
  return null;
}
