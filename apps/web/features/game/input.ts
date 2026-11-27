'use client';

import { useEffect } from 'react';

/** Keyboard state, read every frame by controllers. */
export const keys = new Set<string>();
/** Mouse movement accumulated since last read (pointer lock). */
export const mouse = { dx: 0, dy: 0, lastMove: 0 };

type PressHandler = (code: string) => void;
const pressHandlers = new Set<PressHandler>();

/** Subscribe to single key presses (not repeats). */
export function onKeyPress(fn: PressHandler): () => void {
  pressHandlers.add(fn);
  return () => {
    pressHandlers.delete(fn);
  };
}

export function useInput(canvas: HTMLElement | null) {
  useEffect(() => {
    const isTyping = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    };
    const down = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
      if (!e.repeat) pressHandlers.forEach((fn) => fn(e.code));
      keys.add(e.code);
    };
    const up = (e: KeyboardEvent) => keys.delete(e.code);
    const blur = () => keys.clear();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  useEffect(() => {
    if (!canvas) return;
    const click = () => {
      if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.()?.catch?.(() => {});
    };
    const move = (e: MouseEvent) => {
      if (document.pointerLockElement !== canvas) return;
      mouse.dx += e.movementX;
      mouse.dy += e.movementY;
      mouse.lastMove = performance.now();
    };
    canvas.addEventListener('click', click);
    window.addEventListener('mousemove', move);
    return () => {
      canvas.removeEventListener('click', click);
      window.removeEventListener('mousemove', move);
    };
  }, [canvas]);
}

export const axis = (neg: string[], pos: string[]) =>
  (pos.some((k) => keys.has(k)) ? 1 : 0) - (neg.some((k) => keys.has(k)) ? 1 : 0);
