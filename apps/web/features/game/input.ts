'use client';

import { useEffect, useSyncExternalStore } from 'react';

/** Keyboard state, read every frame by controllers. */
export const keys = new Set<string>();
/** Mouse movement accumulated since last read (pointer lock). */
export const mouse = { dx: 0, dy: 0, lastMove: 0, /** Wheel delta since last read (zoom). */ wheel: 0 };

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
      if (coarse()) return;
      if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.()?.catch?.(() => {});
    };
    const move = (e: MouseEvent) => {
      if (document.pointerLockElement !== canvas) return;
      mouse.dx += e.movementX;
      mouse.dy += e.movementY;
      mouse.lastMove = performance.now();
    };
    const wheel = (e: WheelEvent) => {
      mouse.wheel += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    };
    // While the mouse is captured, buttons are game input (punch / kick): reported to the key-press
    // handlers as 'Mouse0' (left) and 'Mouse2' (right).
    const button = (e: MouseEvent) => {
      if (document.pointerLockElement !== canvas) return;
      pressHandlers.forEach((fn) => fn(`Mouse${e.button}`));
    };
    const menu = (e: MouseEvent) => {
      if (document.pointerLockElement === canvas) e.preventDefault();
    };
    canvas.addEventListener('click', click);
    canvas.addEventListener('mousedown', button);
    canvas.addEventListener('contextmenu', menu);
    canvas.addEventListener('wheel', wheel, { passive: true });
    window.addEventListener('mousemove', move);
    return () => {
      canvas.removeEventListener('mousedown', button);
      canvas.removeEventListener('contextmenu', menu);
      canvas.removeEventListener('click', click);
      canvas.removeEventListener('wheel', wheel);
      window.removeEventListener('mousemove', move);
    };
  }, [canvas]);
}

/** Analog values (0..1) per key code from the touch joystick; they override the on/off key state. */
export const analog = new Map<string, number>();

const level = (codes: string[]) => {
  let v = 0;
  for (const k of codes) v = Math.max(v, analog.get(k) ?? (keys.has(k) ? 1 : 0));
  return v;
};

export const axis = (neg: string[], pos: string[]) => level(pos) - level(neg);

/**
 * Press or release a key from on-screen controls. Dispatches a real KeyboardEvent so every
 * listener (input state, press handlers, horn key-up, photo mode) behaves exactly as with a keyboard.
 */
export function virtualKey(code: string, down: boolean) {
  if (down === keys.has(code)) return;
  // Dispatched on the document so photo mode's capture listener sees it too; it bubbles up to window.
  document.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true }));
}

/** Tap a key (press + release). */
export function tapKey(code: string) {
  virtualKey(code, true);
  virtualKey(code, false);
}

const coarse = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

/** True on phones and tablets (touch is the main pointer). */
export function useIsTouch() {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia('(pointer: coarse)');
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    coarse,
    () => false,
  );
}
