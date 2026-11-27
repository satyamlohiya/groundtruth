'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { ChevronLeft, ChevronRight, MapPin, Play } from 'lucide-react';
import { cn } from '@groundtruth/ui/lib/utils';
import { Icon3D } from '@/components/icon-3d';
import { BASE, NAME, TAGLINE } from '@/lib/site';
import { useGame } from '@/features/game/store';
import { CHARACTERS, characterInfo } from '@/features/game/characters';
import { goLandscape } from '@/features/game/hud/rotate-prompt';
import { MapScreen } from './map-screen';
import { backdropFor, loadPick, savePick, type Spot } from './spot';

const CharacterStage = dynamic(() => import('@/features/game/character-stage'), { ssr: false });

/**
 * The start screen, laid out like a game lobby: your character on a pad in front of a shot of
 * the city you picked, the place and a big PLAY button. The map opens full screen to pick a place.
 */
export function Lobby() {
  const router = useRouter();
  const [pick, setPick] = useState(loadPick);
  const [screen, setScreen] = useState<'lobby' | 'map'>('lobby');
  const character = useGame((s) => s.character);
  const cash = useGame((s) => s.cash);
  const deliveries = useGame((s) => s.deliveries);
  const info = characterInfo(character);
  const index = CHARACTERS.indexOf(info);
  const backdrop = backdropFor(pick.spot);

  const cycle = (d: number) => {
    const next = CHARACTERS[(index + d + CHARACTERS.length) % CHARACTERS.length]!;
    useGame.getState().set({ character: next.id });
  };

  const play = () => {
    savePick(pick.spot, pick.radius);
    // Phones: go full screen and sideways while we still have the tap (the game is landscape).
    if (window.matchMedia('(pointer: coarse)').matches) void goLandscape();
    const params = new URLSearchParams({
      lat: pick.spot.lat.toFixed(6),
      lon: pick.spot.lon.toFixed(6),
      r: String(pick.radius),
      name: pick.spot.name,
    });
    router.push(`/play/?${params}`);
  };

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (screen !== 'lobby') return;
    if (e.key === 'ArrowLeft' || e.key === 'a') cycle(-1);
    else if (e.key === 'ArrowRight' || e.key === 'd') cycle(1);
    else if (e.key === 'Enter') play();
    else if (e.key === 'm') setScreen('map');
  });
  useEffect(() => {
    const h = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  if (screen === 'map') {
    return (
      <MapScreen
        initial={pick.spot}
        radius={pick.radius}
        onCancel={() => setScreen('lobby')}
        onDone={(spot: Spot, radius: number) => {
          setPick({ spot, radius });
          savePick(spot, radius);
          setScreen('lobby');
        }}
      />
    );
  }

  return (
    <main className="dark relative h-dvh w-full overflow-hidden bg-zinc-950 text-zinc-100 select-none">
      {/* The city you picked, in-game, slowly drifting behind everything. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={backdrop}
        src={`${BASE}/lobby/${backdrop}.jpg`}
        alt=""
        className="absolute inset-0 size-full scale-110 object-cover blur-[2px] brightness-[0.5] saturate-[1.15]"
        style={{ animation: 'gt-drift 38s ease-in-out infinite alternate, gt-fade 0.8s ease-out' }}
      />
      <style>{`
        @keyframes gt-drift { from { transform: scale(1.1) translateX(-1.5%) } to { transform: scale(1.18) translateX(1.5%) } }
        @keyframes gt-fade { from { opacity: 0 } to { opacity: 1 } }
        @keyframes gt-glow { 0%, 100% { box-shadow: 0 0 0 0 rgba(245,184,46,0.55) } 50% { box-shadow: 0 0 0 10px rgba(245,184,46,0) } }
      `}</style>
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_65%_55%,transparent_0%,rgba(9,9,11,0.45)_55%,rgba(9,9,11,0.92)_100%)]" />
      <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/95 via-transparent to-zinc-950/60 md:bg-gradient-to-r md:from-zinc-950/90 md:via-zinc-950/25 md:to-transparent landscape:bg-gradient-to-r landscape:from-zinc-950/90 landscape:via-zinc-950/25 landscape:to-transparent" />

      {/* Top bar */}
      <header className="absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-3 p-4 short:p-2.5 md:px-8">
        <div className="flex items-center gap-2">
          <Icon3D name="steering-wheel" className="size-8 short:size-6" />
          <span className="text-sm font-extrabold tracking-[0.2em] uppercase short:text-xs">{NAME}</span>
        </div>
        <div className="flex items-center gap-2 text-sm font-semibold short:text-xs">
          <span className="flex items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900/70 px-3 py-1 backdrop-blur">
            <Icon3D name="wallet" className="size-5 short:size-4" /> ${cash.toLocaleString()}
          </span>
          <span className="hidden items-center gap-1.5 rounded-full border border-white/10 bg-zinc-900/70 px-3 py-1 backdrop-blur sm:flex">
            <Icon3D name="package" className="size-5 short:size-4" /> {deliveries}
          </span>
        </div>
      </header>

      <div className="relative z-10 flex h-full flex-col pt-14 short:pt-11 md:flex-row landscape:flex-row">
        {/* Character */}
        <section className="relative min-h-0 flex-1 md:order-2 landscape:order-2">
          <div className="absolute inset-0">
            <CharacterStage variant={character} />
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-2 flex items-center justify-center gap-3 short:bottom-1">
            <button
              type="button"
              onClick={() => cycle(-1)}
              aria-label="Previous character"
              className="pointer-events-auto flex size-10 items-center justify-center rounded-full border border-white/15 bg-zinc-900/70 backdrop-blur hover:border-amber-400 hover:text-amber-400 short:size-8"
            >
              <ChevronLeft />
            </button>
            <div className="min-w-36 text-center">
              <div className="text-[10px] font-bold tracking-[0.3em] text-amber-400 uppercase">Character</div>
              <div className="text-lg leading-tight font-extrabold uppercase short:text-base">{info.name}</div>
              <div className="mt-1 flex justify-center gap-1">
                {CHARACTERS.map((c) => (
                  <span key={c.id} className={cn('h-1 rounded-full transition-all', c.id === info.id ? 'w-5 bg-amber-400' : 'w-2 bg-white/30')} />
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => cycle(1)}
              aria-label="Next character"
              className="pointer-events-auto flex size-10 items-center justify-center rounded-full border border-white/15 bg-zinc-900/70 backdrop-blur hover:border-amber-400 hover:text-amber-400 short:size-8"
            >
              <ChevronRight />
            </button>
          </div>
        </section>

        {/* Title, place, play */}
        <section className="flex shrink-0 flex-col justify-end gap-3 p-4 pt-2 short:gap-2 short:p-3 md:order-1 md:w-[42%] md:max-w-xl md:justify-center md:gap-5 md:pl-10 landscape:order-1 landscape:w-[44%] landscape:max-w-xl landscape:justify-center">
          <div className="hidden md:block landscape:block">
            <div className="text-xs font-bold tracking-[0.35em] text-amber-400 uppercase short:text-[10px]">Open world · real streets</div>
            <h1 className="mt-1 text-6xl leading-[0.9] font-black tracking-tight uppercase italic drop-shadow-lg short:text-4xl lg:text-7xl">
              {NAME}
            </h1>
            <p className="mt-2 max-w-sm text-sm text-zinc-300 short:hidden">{TAGLINE}. Walk, drive, steal a car or fly over any place on Earth.</p>
          </div>

          <button
            type="button"
            onClick={() => setScreen('map')}
            className="group flex items-center gap-3 overflow-hidden rounded-xl border border-white/10 bg-zinc-900/75 p-2 pr-4 text-left backdrop-blur transition-colors hover:border-amber-400/60"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`${BASE}/lobby/${backdrop}.jpg`} alt="" className="h-14 w-20 shrink-0 rounded-lg object-cover short:h-10 short:w-14" />
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-bold tracking-[0.3em] text-zinc-400 uppercase">Location</div>
              <div className="truncate font-bold">{pick.spot.name}</div>
              <div className="truncate font-mono text-xs text-zinc-400 short:hidden">
                {pick.spot.lat.toFixed(4)}, {pick.spot.lon.toFixed(4)} · {pick.radius} m view
              </div>
            </div>
            <span className="flex shrink-0 items-center gap-1 text-xs font-bold text-amber-400 uppercase group-hover:underline">
              <MapPin className="size-4" /> Change
            </span>
          </button>

          <button
            type="button"
            onClick={play}
            className="group relative flex h-16 items-center justify-center gap-3 rounded-xl bg-gradient-to-b from-amber-300 to-amber-500 text-zinc-950 shadow-[0_10px_40px_-10px_rgba(245,184,46,0.8)] transition-transform hover:scale-[1.02] active:scale-[0.98] short:h-12"
            style={{ animation: 'gt-glow 2.4s ease-in-out infinite' }}
          >
            <Play className="size-7 fill-current short:size-5" />
            <span className="text-3xl font-black tracking-wider uppercase italic short:text-2xl">Play</span>
          </button>
          <p className="hidden text-center text-xs text-zinc-500 md:block touch:hidden">
            Enter to play · ← → change character · M to pick a place
          </p>
        </section>
      </div>

      <div className="absolute bottom-1 left-3 z-10 hidden text-[10px] text-zinc-500 md:left-10 md:block short:hidden">
        © OpenStreetMap contributors · OpenFreeMap · © OpenMapTiles
      </div>
    </main>
  );
}
