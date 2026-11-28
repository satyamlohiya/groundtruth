'use client';

import { useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { closestOnSegment, type World } from '@groundtruth/osm';
import { bodyHeading, nearestBike, nearestCar } from './entities/player';
import { interiorPrompt } from './interiors/interiors';
import { runtime } from './runtime';
import { HELI_RANGE } from './entities/helicopter';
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
    let altitude = 0;
    const bike = s.mode === 'bike' && s.bikeId !== null ? runtime.bikes.get(s.bikeId) : undefined;
    if (bike) {
      heading = bike.yaw;
      speed = Math.abs(bike.speed) * 3.6;
    } else if (s.mode === 'heli' && runtime.heli) {
      const h = runtime.heli;
      heading = h.yaw;
      speed = Math.hypot(h.vel.x, h.vel.z) * 3.6;
      altitude = Math.max(0, h.altitude);
    } else if (s.mode === 'car' && s.vehicleId !== null) {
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
    s.set({ hud: { x: f.x, z: f.z, heading, cameraHeading: runtime.cameraYaw, speed, altitude, street: street.current } });

    let p: string | null = null;
    if (s.mode === 'foot') {
      // A door right next to you wins over a car nearby.
      p = interiorPrompt();
      const heli = runtime.heli;
      if (!p && heli) {
        const t = heli.body.translation();
        if (Math.hypot(t.x - f.x, t.z - f.z) < HELI_RANGE && Math.abs(t.y - f.y - 1.5) < 4) p = 'Press F to fly the helicopter';
      }
      const near = p ? undefined : nearestCar(f);
      const nearBike = p ? undefined : nearestBike(f);
      if (nearBike && (!near || nearBike.dist <= near.dist))
        p = nearBike.kind === 'parked' ? `Press F to ride this ${nearBike.model}` : 'Press F to get on';
      else if (near) p = near.kind === 'npc' ? 'Press F to take this car' : 'Press F to get in';
    } else if (s.mode === 'heli' && runtime.heli) {
      const h = runtime.heli;
      if (h.rotor < 0.9 && h.altitude < 0.5) p = 'Rotor spinning up…';
      else if (h.altitude < 1.5) p = 'Press F to get out · Space to take off';
      else p = null;
    } else p = null;
    if (p !== prompt.current) {
      prompt.current = p;
      onPrompt(p);
    }
  });
  return null;
}
