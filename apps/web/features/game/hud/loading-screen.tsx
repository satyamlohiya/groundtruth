'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@groundtruth/ui/components/button';
import { Kbd } from '@groundtruth/ui/components/kbd';
import { Map, type MapRef } from '@groundtruth/ui/components/map';
import { cn } from '@groundtruth/ui/lib/utils';

/** Hints shown one after another while loading (keys match the in-game Controls panel). */
const TIPS: { keys: string[]; text: string }[] = [
  { keys: ['F'], text: 'Walk up to any car and press F to get in. If someone is driving it, they will not be for long.' },
  { keys: ['M'], text: 'Open the city map and click anywhere to set a GPS route along the real streets.' },
  { keys: ['N'], text: 'Cycle day, dusk and night. The city lights up after sunset.' },
  { keys: ['B'], text: 'Change the weather: clear skies, rain or fog.' },
  { keys: ['V'], text: 'Switch camera: close, far, overhead or first person.' },
  { keys: ['R'], text: 'Rolled the car? Press R to flip it back onto its wheels.' },
  { keys: ['O'], text: 'Photo mode freezes the action so you can frame the perfect shot.' },
  { keys: ['Space'], text: 'Handbrake turns get you round tight corners. Watch out for traffic lights.' },
  { keys: [], text: 'Every street and building comes from OpenStreetMap. The map keeps loading around you as you drive.' },
  { keys: [], text: 'Deliveries pay more the faster you arrive. Police take an interest if you drive like a maniac.' },
];

/** The real place from above, slowly orbiting (CARTO dark vector style, same as the minimap). */
function MapBackdrop({ lat, lon }: { lat: number; lon: number }) {
  // `isolate`: the map's own loading veil (z-10) stays inside the backdrop, under the UI.
  const ref = useRef<MapRef>(null);
  useEffect(() => {
    let id = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const t = (now - t0) / 1000;
      // Slow push-in and orbit, easing out over a minute.
      ref.current?.jumpTo({ bearing: -20 + t * 2.5, zoom: 15.2 + 1.3 * (1 - Math.exp(-t / 25)) });
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <div className="absolute inset-0 isolate">
      <Map
        ref={ref}
        theme="dark"
        center={[lon, lat]}
        zoom={15.2}
        pitch={55}
        bearing={-20}
        interactive={false}
        attributionControl={false}
        className="pointer-events-none h-full w-full"
      />
      {/* Location marker (the map centre is the screen centre). */}
      <div className="absolute top-1/2 left-1/2">
        <span
          className="absolute size-16 rounded-full border-2 border-amber-400"
          style={{ animation: 'gt-ping 2.4s ease-out infinite' }}
        />
        <span
          className="absolute size-16 rounded-full border-2 border-amber-400"
          style={{ animation: 'gt-ping 2.4s ease-out 1.2s infinite' }}
        />
        <span className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-400 shadow-[0_0_20px_4px_rgba(251,191,36,0.7)]" />
      </div>
    </div>
  );
}

/** Eases the shown value towards the target and never goes backwards. */
function useSmoothed(target: number) {
  const [shown, setShown] = useState(0);
  const value = useRef(0);
  const goal = useRef(target);
  goal.current = Math.max(goal.current, target);
  useEffect(() => {
    let id = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const g = goal.current;
      // Fast catch-up, plus a slow creep inside the current step so the bar never looks frozen.
      value.current += (g - value.current) * (1 - Math.exp(-dt * 4));
      if (g < 1 && value.current > g - 0.005) value.current = Math.min(g + 0.05, value.current + dt * 0.004);
      setShown(value.current);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  return shown;
}

function formatCoord(lat: number, lon: number) {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}° ${ns}   ${Math.abs(lon).toFixed(4)}° ${ew}`;
}

export interface LoadingScreenProps {
  name: string;
  lat: number;
  lon: number;
  /** 0..1 */
  progress: number;
  stage: string;
  detail?: string;
  error?: string;
  /** Fading out (the game is ready underneath). */
  leaving: boolean;
}

export function LoadingScreen({ name, lat, lon, progress, stage, detail, error, leaving }: LoadingScreenProps) {
  const shown = useSmoothed(leaving ? 1 : progress);
  const pct = Math.min(100, Math.floor(shown * 100));
  const [tip, setTip] = useState(() => Math.floor(Math.random() * TIPS.length));
  useEffect(() => {
    const id = setInterval(() => setTip((t) => (t + 1) % TIPS.length), 6000);
    return () => clearInterval(id);
  }, []);
  const current = TIPS[tip]!;

  return (
    <div
      className={cn(
        'dark absolute inset-0 z-50 overflow-hidden bg-black text-white transition-opacity duration-700',
        leaving && 'pointer-events-none opacity-0',
      )}
    >
      <MapBackdrop lat={lat} lon={lon} />

      {/* Grade: vignette, scanlines, darker bottom for the text. */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_20%,rgba(0,0,0,0.85)_100%)]" />
      <div className="absolute inset-0 bg-[repeating-linear-gradient(0deg,rgba(255,255,255,0.025)_0px,rgba(255,255,255,0.025)_1px,transparent_1px,transparent_3px)]" />
      <div className="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black via-black/70 to-transparent" />
      <div className="absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/80 to-transparent" />

      {/* Top bar */}
      <div className="absolute inset-x-0 top-0 flex items-center justify-between p-5 short:p-3 md:p-8">
        <div className="flex items-center gap-3">
          <span className="h-6 w-1.5 -skew-x-12 bg-amber-400" />
          <span className="text-sm font-black tracking-[0.35em] text-white/90 uppercase">Groundtruth</span>
        </div>
        <Button variant="ghost" size="sm" asChild className="text-white/60 hover:text-white">
          <Link href="/">Change location</Link>
        </Button>
      </div>

      {/* Bottom block */}
      <div className="absolute inset-x-0 bottom-0 flex flex-col gap-6 p-5 short:gap-3 short:p-3 md:p-8 md:pb-10">
        <div className="flex flex-col items-start justify-between gap-6 short:gap-3 md:flex-row md:items-end">
          <div className="min-w-0" style={{ animation: 'gt-rise 0.8s ease-out both' }}>
            <div className="mb-2 flex items-center gap-2 text-xs font-semibold tracking-[0.4em] text-amber-400 uppercase short:mb-1">
              <span className="h-px w-8 bg-amber-400" /> {error ? 'Connection lost' : 'Now entering'}
            </div>
            <h1 className="max-w-[18ch] truncate text-5xl leading-none font-black tracking-tight uppercase italic short:text-3xl md:text-7xl">
              {name}
            </h1>
            <div className="mt-3 font-mono text-xs tracking-widest text-white/50 short:mt-1">{formatCoord(lat, lon)}</div>
          </div>

          {!error && (
            <div
              key={tip}
              className="hidden max-w-sm border-l-2 border-amber-400/80 bg-black/40 px-4 py-3 backdrop-blur-sm sm:block short:hidden"
              style={{ animation: 'gt-rise 0.5s ease-out both' }}
            >
              <div className="mb-1.5 text-[10px] font-bold tracking-[0.3em] text-amber-400 uppercase">Tip</div>
              <p className="text-sm leading-snug text-white/80">
                {current.keys.map((k) => (
                  <Kbd key={k} className="mr-1.5 align-middle">
                    {k}
                  </Kbd>
                ))}
                {current.text}
              </p>
            </div>
          )}
        </div>

        {error ? (
          <div className="flex max-w-xl flex-col gap-4 border-l-2 border-red-500 bg-red-950/40 p-4 backdrop-blur-sm">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-red-400" />
              <div>
                <div className="font-semibold">Map data didn&apos;t arrive</div>
                <div className="mt-1 text-sm text-white/70">{error}</div>
              </div>
            </div>
            <div className="flex gap-2">
              <Button onClick={() => window.location.reload()}>Try again</Button>
              <Button variant="outline" asChild>
                <Link href="/">Pick another place</Link>
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-end justify-between gap-4">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold tracking-wider text-white/90 uppercase">{stage}</div>
                {detail && <div className="mt-0.5 truncate font-mono text-[11px] text-white/40">{detail}</div>}
              </div>
              <div className="font-mono text-3xl leading-none font-bold tabular-nums short:text-2xl">
                {pct}
                <span className="text-lg text-white/50">%</span>
              </div>
            </div>
            {/* Progress bar */}
            <div className="relative h-2 w-full overflow-hidden bg-white/10 [clip-path:polygon(0_0,100%_0,calc(100%-6px)_100%,0_100%)]">
              <div
                className="absolute inset-y-0 left-0 bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-300 shadow-[0_0_16px_rgba(251,191,36,0.8)]"
                style={{ width: `${shown * 100}%` }}
              >
                <div
                  className="absolute inset-y-0 w-1/4 bg-gradient-to-r from-transparent via-white/60 to-transparent"
                  style={{ animation: 'gt-shimmer 1.6s linear infinite' }}
                />
              </div>
              {/* Segment ticks */}
              <div className="absolute inset-0 bg-[repeating-linear-gradient(90deg,transparent_0,transparent_calc(10%-2px),rgba(0,0,0,0.6)_calc(10%-2px),rgba(0,0,0,0.6)_10%)]" />
            </div>
            <div className="flex justify-between text-[10px] tracking-wide text-white/30">
              <span>Real streets and buildings from OpenStreetMap</span>
              <span>© OpenStreetMap contributors · © CARTO · OpenFreeMap · © OpenMapTiles</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
