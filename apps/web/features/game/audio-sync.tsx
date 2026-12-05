'use client';

import { useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Quaternion, Vector3 } from 'three';
import { gameAudio } from './audio';
import { keys, onKeyPress } from './input';
import { interior } from './interiors/state';
import { runtime } from './runtime';
import { quietScape, surveyMotion, surveyPlace, type Soundscape } from './soundscape';
import { weatherMix } from './scene/weather';
import { useGame } from './store';

const q = new Quaternion();
const right = new Vector3();

/** Feeds the game state into the synthesised audio ~20x a second. G = horn, K = mute. */
export function AudioSync() {
  const last = useRef(0);
  const prevSpeed = useRef(0);
  const scape = useRef<Soundscape>({ ...quietScape });
  const lastSurvey = useRef(0);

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
    const v =
      s.mode === 'car' && s.vehicleId !== null ? runtime.vehicles.get(s.vehicleId) : undefined;
    let speed = 0;
    let slip = 0;
    const ridden = s.mode === 'bike' && s.bikeId !== null ? runtime.bikes.get(s.bikeId) : undefined;
    // A bicycle has no engine to hear.
    const bike = ridden?.pedal ? undefined : ridden;
    if (bike) speed = Math.abs(bike.speed);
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
    // Ambience: slow survey of the surroundings once a second, traffic every update.
    const f = runtime.focus;
    if (now - lastSurvey.current > 1000) {
      lastSurvey.current = now;
      Object.assign(scape.current, surveyPlace(s.world, f.x, f.z));
    }
    Object.assign(scape.current, surveyMotion(f.x, f.y, f.z));
    const throttle =
      (v || bike) && (keys.has('KeyW') || keys.has('ArrowUp') || keys.has('KeyS') || keys.has('ArrowDown'))
        ? 1
        : 0;
    gameAudio.update({
      driving: !!v || !!bike,
      speed,
      throttle,
      slip,
      siren: s.wanted > 0,
      rotor: rotorLevel(s.mode === 'heli'),
      rain: weatherMix.rain,
      night: s.time === 'night',
      scape: scape.current,
      indoor: interior.active,
      silent: s.muted || s.paused,
    });
  });
  return null;
}

/** Rotor loudness: full in the cockpit, fading out ~120 m away. */
function rotorLevel(flying: boolean): number {
  const h = runtime.heli;
  if (!h || h.rotor < 0.02) return 0;
  if (flying) return h.rotor;
  const t = h.body.translation();
  const d = Math.hypot(t.x - runtime.focus.x, t.z - runtime.focus.z);
  return h.rotor * Math.max(0, 1 - d / 120);
}
