'use client';

import { useEffect } from 'react';
import { useThree } from '@react-three/fiber';
import { keys, onKeyPress } from './input';
import { useGame } from './store';

/** Shared with the camera (free-fly) and the overlay (FOV, save). */
export const photo = {
  fov: 55,
  /** Keys held while flying (kept away from the player/car controls). */
  keys: new Set<string>(),
  /** Set by <PhotoMode/> inside the Canvas: renders a frame and downloads it as PNG. */
  capture: null as null | (() => void),
  /** Scripted camera (tools/capture): when set in photo mode, the camera sits here looking at `look`. */
  pose: null as null | { pos: [number, number, number]; look: [number, number, number] },
  /** The game's WebGL canvas (the in-game phone camera reads frames from it). */
  canvas: null as HTMLCanvasElement | null,
};

// Dev only: lets tools/capture drive photo mode (camera poses, time of day) for screenshots / video.
if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
  (window as unknown as { __groundtruth: unknown }).__groundtruth = { photo, useGame };
}

/** O toggles photo mode: free camera, HUD hidden, save a PNG. Keys go to the camera only. */
export function PhotoMode() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const photoMode = useGame((s) => s.photoMode);

  // Dev only: renderer / scene for profiling from the console (renderer.info: draw calls, triangles).
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    const hook = (window as unknown as { __groundtruth?: Record<string, unknown> }).__groundtruth;
    if (hook) hook.three = { gl, scene, camera };
  }, [gl, scene, camera]);

  useEffect(() => {
    photo.canvas = gl.domElement;
    photo.capture = () => {
      // Render now and read the canvas in the same task (no preserveDrawingBuffer needed).
      gl.render(scene, camera);
      gl.domElement.toBlob((blob) => {
        if (!blob) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `groundtruth-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }, 'image/png');
    };
    return () => {
      photo.capture = null;
      photo.canvas = null;
    };
  }, [gl, scene, camera]);

  useEffect(
    () =>
      onKeyPress((code) => {
        const s = useGame.getState();
        if (code === 'KeyO' && !s.photoMode && !s.paused) s.set({ photoMode: true });
      }),
    [],
  );

  // While in photo mode, every key goes to the free camera (captured before the game's handlers).
  useEffect(() => {
    if (!photoMode) return;
    keys.clear();
    photo.keys.clear();
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.isContentEditable)) return;
      e.stopPropagation();
      if (e.code === 'KeyO' || e.code === 'Escape') {
        useGame.getState().set({ photoMode: false });
        return;
      }
      if (e.code === 'KeyP' && !e.repeat) photo.capture?.();
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      photo.keys.add(e.code);
    };
    const up = (e: KeyboardEvent) => {
      photo.keys.delete(e.code);
      e.stopPropagation();
    };
    document.addEventListener('keydown', down, true);
    document.addEventListener('keyup', up, true);
    return () => {
      document.removeEventListener('keydown', down, true);
      document.removeEventListener('keyup', up, true);
      photo.keys.clear();
    };
  }, [photoMode]);

  return null;
}
