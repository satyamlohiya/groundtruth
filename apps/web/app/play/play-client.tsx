'use client';

import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';

// three.js, Rapier (WASM) and maplibre are browser-only: never prerender the game.
const Game = dynamic(() => import('@/features/game/game').then((m) => m.Game), { ssr: false });

export function PlayClient() {
  // From the router, not window.location: on a client-side navigation (PLAY in the lobby) the page
  // renders before the address bar changes, so window.location still holds the lobby URL.
  const search = useSearchParams().toString();
  // A new place is a fresh game.
  return <Game key={search} search={search} />;
}
