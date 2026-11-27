'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { BufferAttribute, BufferGeometry, LineBasicMaterial, type LineSegments } from 'three';
import { onKeyPress } from '../input';
import { useGame } from '../store';

/** Eased weather amounts (0..1), shared with the environment and the audio. */
export const weatherMix = { rain: 0, fog: 0 };

const WEATHERS = ['clear', 'rain', 'fog'] as const;
const DROPS = 4000;
const BOX = { x: 70, y: 36, z: 70 };
const STREAK = 0.7;

/** Rain streaks recycled in a box around the camera; B cycles clear → rain → fog. */
export function Weather() {
  const lines = useRef<LineSegments>(null);
  const { geometry, material, seeds } = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(DROPS * 6), 3));
    const m = new LineBasicMaterial({ color: '#c8d0da', transparent: true, opacity: 0, depthWrite: false, fog: true });
    const seeds = new Float32Array(DROPS * 3);
    for (let i = 0; i < DROPS; i++) {
      seeds[i * 3] = Math.random() * BOX.x;
      seeds[i * 3 + 1] = Math.random() * BOX.y;
      seeds[i * 3 + 2] = Math.random() * BOX.z;
    }
    return { geometry: g, material: m, seeds };
  }, []);

  useEffect(
    () =>
      onKeyPress((code) => {
        if (code !== 'KeyB') return;
        const s = useGame.getState();
        if (s.paused || s.photoMode) return;
        s.set({ weather: WEATHERS[(WEATHERS.indexOf(s.weather) + 1) % WEATHERS.length]! });
      }),
    [],
  );

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  const fall = useRef(0);
  useFrame(({ camera }, rawDt) => {
    const mesh = lines.current;
    if (!mesh) return;
    const rain = weatherMix.rain;
    mesh.visible = rain > 0.02;
    if (!mesh.visible) return;
    material.opacity = 0.35 * rain;
    fall.current = (fall.current + Math.min(rawDt, 0.05) * 22) % BOX.y;
    const pos = geometry.getAttribute('position') as BufferAttribute;
    const arr = pos.array as Float32Array;
    const cx = camera.position.x - BOX.x / 2;
    const cy = camera.position.y - BOX.y / 2;
    const cz = camera.position.z - BOX.z / 2;
    // Drops sit on a fixed grid in world space (wrapped into the box), so moving the camera doesn't drag them.
    for (let i = 0; i < DROPS; i++) {
      const x = cx + ((((seeds[i * 3]! - cx) % BOX.x) + BOX.x) % BOX.x);
      const z = cz + ((((seeds[i * 3 + 2]! - cz) % BOX.z) + BOX.z) % BOX.z);
      const y = cy + ((((seeds[i * 3 + 1]! - fall.current - cy) % BOX.y) + BOX.y) % BOX.y);
      const o = i * 6;
      arr[o] = x;
      arr[o + 1] = y;
      arr[o + 2] = z;
      arr[o + 3] = x + 0.08;
      arr[o + 4] = y + STREAK;
      arr[o + 5] = z + 0.04;
    }
    pos.needsUpdate = true;
  });

  return <lineSegments ref={lines} geometry={geometry} material={material} frustumCulled={false} renderOrder={5} />;
}
