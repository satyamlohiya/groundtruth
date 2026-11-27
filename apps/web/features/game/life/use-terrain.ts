'use client';

import { useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import { terrainVersion } from '../terrain';

/** Re-renders (returns a new number) when terrain heights change, polled every ~0.5 s. */
export function useTerrainVersion(): number {
  const [v, setV] = useState(() => terrainVersion());
  const last = useRef(0);
  useFrame(() => {
    const now = performance.now();
    if (now - last.current < 500) return;
    last.current = now;
    const cur = terrainVersion();
    if (cur !== v) setV(cur);
  });
  return v;
}

/** Re-renders when the player moves into another `cell`-metre grid cell; returns that cell. */
export function usePlayerCell(cell: number, focus: { x: number; z: number }): [number, number] {
  const [c, setC] = useState<[number, number]>([Math.floor(focus.x / cell), Math.floor(focus.z / cell)]);
  useFrame(() => {
    const cx = Math.floor(focus.x / cell);
    const cz = Math.floor(focus.z / cell);
    if (cx !== c[0] || cz !== c[1]) setC([cx, cz]);
  });
  return c;
}
