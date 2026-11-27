'use client';

import { useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Quaternion, Vector3 } from 'three';
import { gameAudio } from './audio';
import { keys, onKeyPress } from './input';
import { runtime } from './runtime';
import { weatherMix } from './scene/weather';
import { useGame } from './store';

const q = new Quaternion();
const right = new Vector3();

/** Feeds the game state into the synthesised audio ~20x a second. G = horn, K = mute. */
export function AudioSync() {
  const last = useRef(0);
  const prevSpeed = useRef(0);

  useEffect(() => {
    // Browsers only allow audio after a user gesture.
    const start = () => gameAudio.start();
    window.addEventListener('keydown', start);
    window.addEventListener('pointerdown', start);
    const offPress = onKeyPress((code) => {
      if (code === 'KeyK') {
        const s = useGame.getState();
        s.set({ muted: !s.muted });
      } else if (code === 'KeyG' && useGame.getState().mode === 'car') gameAudio.setHorn(true);
    });
    const hornUp = (e: KeyboardEvent) => {
      if (e.code === 'KeyG') gameAudio.setHorn(false);
    };
    window.addEventListener('keyup', hornUp);
    return () => {
      window.removeEventListener('keydown', start);
      window.removeEventListener('pointerdown', start);
      window.removeEventListener('keyup', hornUp);
      offPress();
      gameAudio.setHorn(false);
      gameAudio.suspend();
    };
  }, []);

  useFrame(() => {
    if (!gameAudio.started) return;
    const now = performance.now();
    if (now - last.current < 50) return;
    last.current = now;
    const s = useGame.getState();
    const v = s.mode === 'car' && s.vehicleId !== null ? runtime.vehicles.get(s.vehicleId) : undefined;
    let speed = 0;
    let slip = 0;
    if (v) {
      speed = Math.abs(v.controller.currentVehicleSpeed());
      const r = v.body.rotation();
      // Car's sideways axis is local +z.
      right.set(0, 0, 1).applyQuaternion(q.set(r.x, r.y, r.z, r.w));
      const lv = v.body.linvel();
      slip = Math.abs(lv.x * right.x + lv.z * right.z);
      if (keys.has('Space') && speed > 6) slip = Math.max(slip, speed * 0.5);
      // Sudden loss of speed = a crash.
      const drop = prevSpeed.current - speed;
      if (drop > 5) gameAudio.thump(drop);
    }
    prevSpeed.current = speed;
    const throttle = v && (keys.has('KeyW') || keys.has('ArrowUp') || keys.has('KeyS') || keys.has('ArrowDown')) ? 1 : 0;
    gameAudio.update({
      driving: !!v,
      speed,
      throttle,
      slip,
      siren: s.wanted > 0,
      rain: weatherMix.rain,
      night: s.time === 'night',
      silent: s.muted || s.paused,
    });
  });
  return null;
}
