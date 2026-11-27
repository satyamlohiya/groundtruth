'use client';

import dynamic from 'next/dynamic';

// three.js, Rapier (WASM) and maplibre are browser-only: never prerender the game.
const Game = dynamic(() => import('@/features/game/game').then((m) => m.Game), { ssr: false });

export function PlayClient() {
  return <Game />;
}
