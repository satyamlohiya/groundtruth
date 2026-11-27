'use client';

import { useEffect, useRef } from 'react';
import { useThree } from '@react-three/fiber';
import { useGame } from './store';

/**
 * Compile shaders for new content in the background (KHR_parallel_shader_compile) instead of on
 * the frame it first appears: new map chunks, landmark detail, cars and people otherwise freeze the
 * game for 100–500 ms while their programs compile.
 */
export function ShaderWarmup() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const chunks = useGame((s) => s.chunks.length);
  const details = useGame((s) => s.detailCells.length);
  const vehicles = useGame((s) => s.vehicles.length);
  const time = useGame((s) => s.time);
  const weather = useGame((s) => s.weather);
  const busy = useRef(false);

  useEffect(() => {
    // Let React mount the new objects first, then compile everything not yet compiled.
    const id = setTimeout(() => {
      if (busy.current) return;
      busy.current = true;
      gl.compileAsync(scene, camera)
        .catch(() => {})
        .finally(() => {
          busy.current = false;
        });
    }, 250);
    return () => clearTimeout(id);
  }, [gl, scene, camera, chunks, details, vehicles, time, weather]);

  // Models (cars, people) load a moment after the world: warm up again once they're in.
  useEffect(() => {
    const ids = [2000, 6000].map((ms) => setTimeout(() => void gl.compileAsync(scene, camera).catch(() => {}), ms));
    return () => ids.forEach(clearTimeout);
  }, [gl, scene, camera]);
  return null;
}
