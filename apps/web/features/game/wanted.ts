import { create } from 'zustand';
import type { RapierRigidBody } from '@react-three/rapier';
import { useGame } from './store';

/**
 * Wanted level, health, car damage and the wasted/busted flow. Stars and health live in the main
 * store (`wanted`, `health`); the rest (car health, overlays, search state) lives here.
 */

export type Overlay = { kind: 'wasted' | 'busted'; until: number } | null;

interface StatusState {
  /** Health per vehicle id (0–100); missing = 100. */
  carHealth: Record<number, number>;
  /** Vehicles that blew up. */
  wrecked: Record<number, true>;
  /** Police lost sight of you: stars flash. */
  searching: boolean;
  overlay: Overlay;
}

export const useStatus = create<StatusState>(() => ({
  carHealth: {},
  wrecked: {},
  searching: false,
  overlay: null,
}));

/** Police bodies by id (for sight checks, busting and rams). */
export const policeBodies = new Map<number, RapierRigidBody>();

/** Hooks other modules register (e.g. the player can be pulled out of a burning car). */
export const hooks = {
  exitCar: null as null | (() => void),
};

let lastStarAt = 0;
/** Add wanted stars (capped at 5). `cooldownMs` stops one incident counting many times. */
export function addWanted(n = 1, cooldownMs = 2500) {
  const now = performance.now();
  if (now - lastStarAt < cooldownMs) return;
  lastStarAt = now;
  const s = useGame.getState();
  if (s.cheats.noPolice) return;
  if (useStatus.getState().overlay) return;
  s.set({ wanted: Math.min(5, s.wanted + n) });
  useStatus.setState({ searching: false });
}

let crashTimes: number[] = [];
/** Crashing into traffic: every third hard crash within 30 s is a star. */
export function trafficCrash() {
  const now = performance.now();
  crashTimes = crashTimes.filter((t) => now - t < 30_000);
  crashTimes.push(now);
  if (crashTimes.length >= 3) {
    crashTimes = [];
    addWanted(1, 0);
  }
}

let lastHurtAt = 0;
/** Hurt the player (ignored while an overlay is up). */
export function damagePlayer(amount: number, cooldownMs = 0) {
  const now = performance.now();
  if (now - lastHurtAt < cooldownMs) return;
  lastHurtAt = now;
  const s = useGame.getState();
  if (s.cheats.godMode || useStatus.getState().overlay || amount <= 0) return;
  s.set({ health: Math.max(0, s.health - amount) });
}

export const carHealthOf = (id: number) => useStatus.getState().carHealth[id] ?? 100;

/** Damage a car; returns its new health. Blowing up is handled by the vehicle itself. */
export function damageCar(id: number, amount: number): number {
  const st = useStatus.getState();
  if (st.wrecked[id]) return 0;
  const g = useGame.getState();
  if (g.cheats.ironCar && g.mode === 'car' && g.vehicleId === id) return st.carHealth[id] ?? 100;
  const h = Math.max(0, (st.carHealth[id] ?? 100) - amount);
  useStatus.setState({ carHealth: { ...st.carHealth, [id]: h } });
  return h;
}

export function markWrecked(id: number) {
  const st = useStatus.getState();
  useStatus.setState({
    wrecked: { ...st.wrecked, [id]: true },
    carHealth: { ...st.carHealth, [id]: 0 },
  });
}

export function showOverlay(kind: 'wasted' | 'busted') {
  if (useStatus.getState().overlay) return;
  useStatus.setState({ overlay: { kind, until: performance.now() + 3500 } });
}

if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
  (window as unknown as { __police?: unknown }).__police = { policeBodies, useStatus };
}
