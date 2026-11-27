'use client';

import dynamic from 'next/dynamic';

// Reads saved settings (browser storage) and draws a 3D character: browser-only, like the game.
const Lobby = dynamic(() => import('@/features/picker/lobby').then((m) => m.Lobby), {
  ssr: false,
  loading: () => <main className="h-dvh w-full bg-zinc-950" />,
});

export function LobbyClient() {
  return <Lobby />;
}
