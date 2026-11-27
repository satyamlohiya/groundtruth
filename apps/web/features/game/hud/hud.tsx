'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Home, MapIcon, Maximize, Pause, Play, Search, Video, Wand2 } from 'lucide-react';
import { Badge } from '@groundtruth/ui/components/badge';
import { Button } from '@groundtruth/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@groundtruth/ui/components/dialog';
import { Input } from '@groundtruth/ui/components/input';
import { Kbd } from '@groundtruth/ui/components/kbd';
import { Label } from '@groundtruth/ui/components/label';
import { Spinner } from '@groundtruth/ui/components/spinner';
import { Switch } from '@groundtruth/ui/components/switch';
import { ToggleGroup, ToggleGroupItem } from '@groundtruth/ui/components/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@groundtruth/ui/components/tooltip';
import { cn } from '@groundtruth/ui/lib/utils';
import type { World } from '@groundtruth/osm';
import { Icon3D, type Icon3DName } from '@/components/icon-3d';
import { onKeyPress, useIsTouch } from '../input';
import { CAMERA_VIEW_LABELS, CAMERA_VIEWS, useGame, type TimeOfDay } from '../store';
import { loadManifest, type LandmarkEntry } from '../scene/landmarks';
import { CheatDialog } from './cheats';
import { CityMap } from './city-map';
import { Minimap } from './minimap';
import { NearbyPhotos } from './photos';
import { PhotoOverlay } from './photo-overlay';
import { goLandscape } from './rotate-prompt';
import { StatusHud, StatusPanel } from './status';

const CONTROLS: [string[], string][] = [
  [['W', 'A', 'S', 'D'], 'Walk / drive'],
  [['Mouse'], 'Look around (click first)'],
  [['Shift'], 'Run'],
  [['Space'], 'Jump / handbrake'],
  [['F'], 'Get in / out of a car or the helicopter'],
  [['Space', 'Shift'], 'Helicopter: climb / descend'],
  [['A', 'D'], 'Helicopter: turn'],
  [['R'], 'Flip car back over'],
  [['V'], 'Camera view (close, far, overhead, first person)'],
  [['Wheel'], 'Zoom camera'],
  [['M'], 'City map'],
  [['N'], 'Day / dusk / night'],
  [['B'], 'Weather'],
  [['I'], 'Photos of this place'],
  [['O'], 'Photo mode'],
  [['G'], 'Horn'],
  [['K'], 'Sound on / off'],
  [['`'], 'Cheats'],
  [['H'], 'Show / hide controls'],
  [['P'], 'Pause'],
];

/** Next camera view (V / camera button). */
export function cycleCameraView() {
  const s = useGame.getState();
  const i = CAMERA_VIEWS.indexOf(s.cameraView);
  s.set({ cameraView: CAMERA_VIEWS[(i + 1) % CAMERA_VIEWS.length]! });
}

const WEATHER: { value: 'clear' | 'rain' | 'fog'; label: string; icon: Icon3DName }[] = [
  { value: 'clear', label: 'Clear', icon: 'sun' },
  { value: 'rain', label: 'Rain', icon: 'rain' },
  { value: 'fog', label: 'Fog', icon: 'fog' },
];

const TIMES: { value: TimeOfDay; label: string; icon: Icon3DName }[] = [
  { value: 'day', label: 'Day', icon: 'sun' },
  { value: 'dusk', label: 'Dusk', icon: 'sunset' },
  { value: 'night', label: 'Night', icon: 'moon' },
];

export const km = (m: number) => (m < 1000 ? `${m.toFixed(0)} m` : `${(m / 1000).toFixed(1)} km`);

/** Frosted dark-grey panel used for every HUD block. */
export function HudPanel({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'rounded-xl border border-white/10 bg-zinc-950/60 text-zinc-100 shadow-lg backdrop-blur-md',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Hud({
  world,
  prompt,
  name,
}: {
  world: World;
  prompt: string | null;
  name: string;
}) {
  const hud = useGame((s) => s.hud);
  const mode = useGame((s) => s.mode);
  const cash = useGame((s) => s.cash);
  const mission = useGame((s) => s.mission);
  const showHelp = useGame((s) => s.showHelp);
  const streaming = useGame((s) => s.streaming);
  const set = useGame((s) => s.set);
  const touch = useIsTouch();
  const cameraView = useGame((s) => s.cameraView);
  // Briefly name the camera view after it changes.
  const [viewToast, setViewToast] = useState<string | null>(null);
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    setViewToast(CAMERA_VIEW_LABELS[cameraView]);
    const t = setTimeout(() => setViewToast(null), 1400);
    return () => clearTimeout(t);
  }, [cameraView]);
  const canFullscreen =
    touch && typeof document !== 'undefined' && !!document.documentElement.requestFullscreen;

  useEffect(
    () =>
      onKeyPress((code) => {
        const s = useGame.getState();
        // Photo mode has its own keys (P saves, Esc/O exits).
        if (s.photoMode) return;
        if (code === 'KeyP' || code === 'Escape') {
          if (document.pointerLockElement) document.exitPointerLock();
          s.set({ paused: !s.paused, showMap: false });
        } else if (code === 'KeyM') {
          if (document.pointerLockElement) document.exitPointerLock();
          s.set({ showMap: !s.showMap, paused: false });
        } else if (code === 'KeyI') {
          if (document.pointerLockElement) document.exitPointerLock();
          s.set({ showPhotos: !s.showPhotos });
        } else if (code === 'Backquote') {
          if (document.pointerLockElement) document.exitPointerLock();
          s.set({ showCheats: true, paused: false });
        } else if (code === 'KeyV') cycleCameraView();
        else if (code === 'KeyH') s.set({ showHelp: !s.showHelp });
        else if (code === 'KeyN') {
          const i = TIMES.findIndex((t) => t.value === s.time);
          s.set({ time: TIMES[(i + 1) % TIMES.length]!.value });
        }
      }),
    [],
  );

  const missionDist = mission
    ? Math.hypot(mission.target[0] - hud.x, mission.target[1] - hud.z)
    : 0;
  const place = world.place.names.slice(-2).reverse().join(', ') || name;

  return (
    <div className="dark pointer-events-none absolute inset-0 z-10 text-zinc-100 select-none">
      {/* Top left: where am I */}
      <HudPanel
        className={cn(
          'absolute top-4 left-4 flex max-w-[60vw] items-center gap-3 py-2 pr-4 pl-2 short:top-2 short:left-2 short:gap-2 short:py-1 short:pr-3',
          touch && 'max-w-[30vw]',
        )}
      >
        <Icon3D
          name={mode === 'car' ? 'car' : mode === 'heli' ? 'helicopter' : 'walking-person'}
          className="size-10 shrink-0 short:size-7"
        />
        <div className="min-w-0">
          <div className="truncate text-[11px] font-medium tracking-widest text-zinc-400 uppercase short:text-[9px]">
            {place}
          </div>
          <div className="truncate text-xl font-bold tracking-tight sm:text-2xl short:text-sm sm:short:text-base">
            {hud.street || name}
          </div>
        </div>
      </HudPanel>

      {/* Top right: money + job */}
      <div className="absolute top-4 right-4 flex flex-col items-end gap-2 short:top-2 short:right-2 short:gap-1.5">
        <HudPanel className="flex items-center gap-2 py-1.5 pr-4 pl-2 short:py-1 short:pr-3">
          <Icon3D name="wallet" className="size-8 short:size-6" />
          <span className="font-mono text-2xl font-bold tabular-nums sm:text-3xl short:text-lg sm:short:text-xl">
            ${cash.toLocaleString()}
          </span>
        </HudPanel>
        {mission && (
          <HudPanel className="flex items-center gap-2.5 py-2 pr-3 pl-2 short:gap-2 short:py-1">
            <Icon3D name="package" className="size-8 short:size-6" />
            <div className="flex flex-col leading-tight">
              <span className="text-xs text-zinc-400">Deliver</span>
              <span className="text-sm font-semibold">{mission.label}</span>
            </div>
            <Badge variant="secondary" className="ml-1 font-mono tabular-nums">
              {km(missionDist)}
            </Badge>
          </HudPanel>
        )}
        {touch && <StatusPanel />}
      </div>

      {/* Top centre: buttons + streaming status */}
      <div className="pointer-events-auto absolute top-4 left-1/2 flex -translate-x-1/2 flex-col items-center gap-2 short:top-2">
        <HudPanel className="flex gap-1 p-1">
          <HudButton label="City map" shortcut="M" onClick={() => set({ showMap: true })}>
            <MapIcon />
          </HudButton>
          <HudButton
            label="Photos of this place"
            shortcut="I"
            onClick={() => set({ showPhotos: true })}
          >
            <Icon3D name="camera" className="size-5" primary="#e4e4e7" secondary="#a1a1aa" />
          </HudButton>
          <HudButton
            label={`Camera: ${CAMERA_VIEW_LABELS[cameraView]}`}
            shortcut="V"
            onClick={cycleCameraView}
          >
            <Video />
          </HudButton>
          <HudButton label="Pause" shortcut="P" onClick={() => set({ paused: true })}>
            <Pause />
          </HudButton>
          {canFullscreen && (
            <HudButton label="Full screen" shortcut="" onClick={() => void goLandscape()}>
              <Maximize />
            </HudButton>
          )}
        </HudPanel>
        {viewToast && (
          <HudPanel className="flex items-center gap-2 px-3 py-1 text-xs font-medium text-zinc-200">
            <Video className="size-3.5" /> {viewToast}
          </HudPanel>
        )}
        {streaming > 0 && (
          <HudPanel className="flex items-center gap-2 px-3 py-1 text-xs text-zinc-300">
            <Spinner className="size-3" /> Loading map
          </HudPanel>
        )}
      </div>

      {/* Bottom left: minimap */}
      <div
        className={cn(
          'absolute flex flex-col items-start gap-1.5',
          // Touch: the joystick owns the bottom left, so the minimap sits under the place name.
          touch ? 'top-[68px] left-2 short:top-[50px]' : 'bottom-4 left-4',
        )}
      >
        <Minimap world={world} />
        <div className="max-w-52 text-[10px] text-zinc-400 drop-shadow short:max-w-40 short:text-[8px]">
          © OpenStreetMap contributors · OpenFreeMap · © OpenMapTiles · © CARTO
          {process.env.NEXT_PUBLIC_MAPILLARY_TOKEN ? ' · Mapillary' : ''}
        </div>
      </div>

      {/* Bottom right: speed */}
      {(mode === 'car' || mode === 'heli') && (
        <HudPanel
          className={cn(
            'absolute flex items-center gap-3 py-2 pr-5 pl-3',
            // Touch: buttons own the bottom right, so the speedo goes bottom centre.
            touch
              ? 'bottom-3 left-1/2 -translate-x-1/2 short:gap-2 short:py-1 short:pr-4 short:pl-2'
              : 'right-5 bottom-5',
          )}
        >
          <Icon3D name="speedometer" className="size-12 short:size-8" />
          <div className="text-right">
            <div className="font-mono text-5xl leading-none font-bold tabular-nums short:text-3xl">
              {Math.round(hud.speed)}
            </div>
            <div className="text-xs font-semibold tracking-widest text-zinc-400">KM/H</div>
          </div>
          {mode === 'heli' && (
            <div className="ml-2 border-l border-white/10 pl-4 text-right">
              <div className="font-mono text-5xl leading-none font-bold tabular-nums short:text-3xl">
                {Math.round(hud.altitude)}
              </div>
              <div className="text-xs font-semibold tracking-widest text-zinc-400">M ALT</div>
            </div>
          )}
        </HudPanel>
      )}

      {/* Context prompt */}
      {prompt && (
        <HudPanel className="absolute bottom-28 left-1/2 flex max-w-[50vw] -translate-x-1/2 items-center gap-2 px-4 py-2 text-sm font-medium short:bottom-24 short:py-1.5 short:text-xs">
          {!touch && /^Press \w to /.test(prompt) && (
            <Kbd>{/^Press (\w) to /.exec(prompt)![1]}</Kbd>
          )}{' '}
          {prompt.replace(/^Press \w to /, '').replace(/^./, (c) => c.toUpperCase())}
        </HudPanel>
      )}

      {/* Controls */}
      {showHelp && !touch && (
        // pointer-events-auto: the HUD layer ignores the mouse, but this list must take the wheel.
        <HudPanel className="pointer-events-auto absolute top-24 bottom-[272px] left-4 hidden min-h-[120px] w-64 flex-col overflow-hidden text-xs md:flex">
          <div className="flex shrink-0 items-center gap-2 border-b border-white/10 px-3 py-2 font-semibold text-zinc-300">
            <Icon3D name="keyboard" className="size-6" /> Controls
            <span className="ml-auto text-[10px] font-normal text-zinc-500">H to hide</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-3 py-2 [scrollbar-color:rgba(255,255,255,0.25)_transparent]">
            {CONTROLS.map(([ks, label]) => (
              <div key={label} className="flex items-center justify-between gap-2">
                <span className="text-zinc-400">{label}</span>
                <span className="flex gap-1">
                  {ks.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </HudPanel>
      )}

      <StatusHud panel={!touch} />
      <PhotoOverlay />
      <NearbyPhotos world={world} />
      <PauseMenu />
      <CheatDialog />
      <CityMap world={world} />
    </div>
  );
}

function HudButton({
  label,
  shortcut,
  onClick,
  children,
}: {
  label: string;
  shortcut: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="text-zinc-100 hover:bg-white/10 hover:text-white"
          onClick={onClick}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        {label} {shortcut && <Kbd className="ml-1">{shortcut}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

function SettingRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = `setting-${label.toLowerCase().replace(/\s+/g, '-')}`;
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex flex-col">
        <Label htmlFor={id}>{label}</Label>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

function PauseMenu() {
  const paused = useGame((s) => s.paused);
  const time = useGame((s) => s.time);
  const shadows = useGame((s) => s.shadows);
  const effects = useGame((s) => s.effects);
  const quality = useGame((s) => s.quality);
  const showHelp = useGame((s) => s.showHelp);
  const deliveries = useGame((s) => s.deliveries);
  const cash = useGame((s) => s.cash);
  const weather = useGame((s) => s.weather);
  const muted = useGame((s) => s.muted);
  const missions = useGame((s) => s.missions);
  const set = useGame((s) => s.set);
  return (
    <Dialog open={paused} onOpenChange={(o) => set({ paused: o })}>
      <DialogContent className="pointer-events-auto flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-md sm:p-0">
        <DialogHeader className="shrink-0 border-b px-6 pt-6 pb-4">
          <DialogTitle>Paused</DialogTitle>
          <DialogDescription>Take a breather. The city will wait.</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
          <div className="grid grid-cols-2 gap-2">
            <div className="flex items-center gap-3 rounded-lg border p-3">
              <Icon3D name="package" className="size-9" />
              <div>
                <div className="text-xl font-bold tabular-nums">{deliveries}</div>
                <div className="text-xs text-muted-foreground">Deliveries</div>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-lg border p-3">
              <Icon3D name="coins" className="size-9" />
              <div>
                <div className="text-xl font-bold tabular-nums">${cash.toLocaleString()}</div>
                <div className="text-xs text-muted-foreground">Earned</div>
              </div>
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <Label>Time of day</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              className="w-full"
              value={time}
              onValueChange={(v) => v && set({ time: v as TimeOfDay })}
            >
              {TIMES.map((t) => (
                <ToggleGroupItem key={t.value} value={t.value} className="flex-1 gap-1.5">
                  <Icon3D name={t.icon} className="size-5" /> {t.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <div className="flex flex-col gap-2">
            <Label>Weather</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              className="w-full"
              value={weather}
              onValueChange={(v) => v && set({ weather: v as typeof weather })}
            >
              {WEATHER.map((w) => (
                <ToggleGroupItem key={w.value} value={w.value} className="flex-1 gap-1.5">
                  <Icon3D name={w.icon} className="size-5" /> {w.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <div className="flex flex-col gap-2">
            <Label>Graphics</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              value={quality}
              onValueChange={(v) => v && set({ quality: v as typeof quality })}
            >
              <ToggleGroupItem value="fast" className="flex-1">
                Fast
              </ToggleGroupItem>
              <ToggleGroupItem value="high" className="flex-1">
                High
              </ToggleGroupItem>
            </ToggleGroup>
            <p className="text-xs text-muted-foreground">
              Fast skips ambient occlusion and keeps shadows close by. High looks best on a strong
              graphics card.
            </p>
          </div>
          <div className="flex flex-col gap-3 rounded-lg border p-3">
            <SettingRow
              label="Delivery jobs"
              hint="Off: just explore the city"
              checked={missions}
              onChange={(v) => set({ missions: v })}
            />
            <SettingRow
              label="Sound"
              hint="Engine, sirens and the city"
              checked={!muted}
              onChange={(v) => set({ muted: !v })}
            />
            <SettingRow
              label="Shadows"
              hint="Turn off on slower computers"
              checked={shadows}
              onChange={(v) => set({ shadows: v })}
            />
            <SettingRow
              label="Effects"
              hint="Ambient occlusion, bloom, anti-aliasing"
              checked={effects}
              onChange={(v) => set({ effects: v })}
            />
            <SettingRow
              label="Show controls"
              hint="Keyboard help on screen"
              checked={showHelp}
              onChange={(v) => set({ showHelp: v })}
            />
          </div>
          <Button variant="outline" onClick={() => set({ paused: false, showCheats: true })}>
            <Wand2 /> Cheats
          </Button>
          <Teleport />
        </div>
        <div className="flex shrink-0 gap-2 border-t px-6 py-4">
          <Button className="flex-1" onClick={() => set({ paused: false })}>
            <Play /> Resume
          </Button>
          <Button variant="outline" onClick={() => set({ paused: false, photoMode: true })}>
            <Icon3D name="camera" className="size-4" /> Photo mode
          </Button>
          <Credits />
          <Button variant="outline" size="icon" asChild aria-label="Back to the map picker">
            <Link href="/">
              <Home />
            </Link>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface Place {
  display_name: string;
  lat: string;
  lon: string;
}

/** Jump to any other place without going back to the picker (keeps your cash and settings). */
function Teleport() {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Place[]>([]);
  const [busy, setBusy] = useState(false);
  const go = (lat: number, lon: number, name: string) => {
    const p = new URLSearchParams(window.location.search);
    p.set('lat', lat.toFixed(6));
    p.set('lon', lon.toFixed(6));
    p.set('name', name);
    // Full reload so the new place starts fresh (progress and settings are saved).
    window.location.assign(new URL(`?${p}`, window.location.href).href);
  };
  const search = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!q.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(q)}`,
        {
          headers: { Accept: 'application/json' },
        },
      );
      setResults(res.ok ? ((await res.json()) as Place[]) : []);
    } catch {
      setResults([]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="teleport">Go somewhere else</Label>
      <form onSubmit={search} className="relative">
        <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="teleport"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="City, street or landmark"
          className="pr-9 pl-9"
        />
        {busy && <Spinner className="absolute top-1/2 right-3 size-4 -translate-y-1/2" />}
      </form>
      {results.length > 0 && (
        <ul className="flex flex-col overflow-hidden rounded-md border text-sm">
          {results.map((r) => (
            <li key={`${r.lat},${r.lon}`}>
              <button
                type="button"
                className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-accent"
                onClick={() => go(Number(r.lat), Number(r.lon), r.display_name.split(',')[0]!)}
              >
                <Icon3D name="location" className="size-5" />
                <span className="line-clamp-2">{r.display_name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const CAR_CREDITS = [
  {
    title: '2019 Toyota Camry Hybrid XSE',
    author: '007',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/2019-toyota-camry-hybrid-xse-71b43f1854184e0db651c923df711e4e',
  },
  {
    title: '2025 Toyota Camry (XV80) Hybrid',
    author: 'Ddiaz Design',
    licence: 'CC BY-NC-SA 4.0',
    url: 'https://sketchfab.com/3d-models/2025-toyota-camry-xv80-hybrid-53f8cbf2483940fba956f4e740a3a4ae',
  },
  {
    title: '1994 Ferrari F355 Berlinetta',
    author: 'Ddiaz Design',
    licence: 'CC BY-NC-SA 4.0',
    url: 'https://sketchfab.com/3d-models/1994-ferrari-f355-berlinetta-b2207d1e115940beb4e25f83987a6192',
  },
  {
    title: '2012 BMW M6 Coupe (F13) - Patrol',
    author: 'Ddiaz Design',
    licence: 'CC BY-NC-SA 4.0',
    url: 'https://sketchfab.com/3d-models/2012-bmw-m6-coupe-f13-patrol-df09eab1442d43cdadab51d329045c02',
  },
  {
    title: '1987 Ferrari F40 - Patrol',
    author: 'Ddiaz Design',
    licence: 'CC BY-NC-SA 4.0',
    url: 'https://sketchfab.com/3d-models/1987-ferrari-f40-patrol-f0f9c39aafd24e6bb36e225ed10688a4',
  },
  {
    title: 'Toyota HiAce Ambulance',
    author: 'Sketchfab (author to be added)',
    licence: 'see CREDITS.md',
    url: '',
  },
  {
    title: "Milano '95 - Low poly model",
    author: 'Daniel Zhabotinsky',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/milano-95-low-poly-model-122a22d210234596ad23623588d0d166',
  },
  {
    title: "Lasley '67 - Low poly model",
    author: 'Daniel Zhabotinsky',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/lasley-67-low-poly-model-1269720ec7b84c899eac77c1d325141e',
  },
  {
    title: '(FREE) 1995 Fiat Punto GT',
    author: 'Lionsharp Studios',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/free-1995-fiat-punto-gt-48db6facb4b64e99b60f36b8c01185e1',
  },
  {
    title: "Kiri '86 - Low poly model",
    author: 'Daniel Zhabotinsky',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/kiri-86-low-poly-model-5c17c582ef9549798f694b660feea42a',
  },
  {
    title: 'Low Poly Car - BMW E30 1985 White',
    author: 'ROH3D',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/low-poly-car-bmw-e30-1985-white-9dea494b447e442fafbddfc7eccbf158',
  },
  {
    title: "Canyon '75 Taxi - Low poly model",
    author: 'Daniel Zhabotinsky',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/canyon-75-taxi-low-poly-model-9e8f92a215784f3d8aaaaeab1bef54c4',
  },
  {
    title: "Libeccio V6 '91 - Low poly model",
    author: 'Daniel Zhabotinsky',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/libeccio-v6-91-low-poly-model-2e14302c06b546b0821af441da718b68',
  },
  {
    title: 'Low Poly Car - Chevrolet C10 Pickup 1963',
    author: 'ROH3D',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/low-poly-car-chevrolet-c10-pickup-1963-679354c151984747bb74310ec5af8995',
  },
];

const PROP_CREDITS = [
  {
    title: 'Oak tree',
    author: 'massive-graphisme',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/oak-tree-3dc59560f2d24345bdbe65c44636453b',
  },
  {
    title: 'Tree',
    author: 'Billy Jackman',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/tree-615fbc82493c49569dab81a7b7e535e5',
  },
  {
    title: 'Pine Tree [Game-ready]',
    author: 'Wenedi (^-^)/',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/pine-tree-game-ready-dc3fbd9205cf4027a4455d1f415e0478',
  },
  {
    title: 'Palm Tree Realistic',
    author: '00amza',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/palm-tree-realistic-ced3b31f14f940d0b7480a83e6f8c9c0',
  },
  {
    title: 'Street Light Pole – Low Poly / Game Ready – Free',
    author: 'marcosnegrao',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/street-light-pole-low-poly-game-ready-free-df766545c1af4184b7f0291147b21b5d',
  },
  {
    title: 'Classic Park Bench (Low Poly)',
    author: 'Berk Gedik',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/classic-park-bench-low-poly-01a5b64427984632bb44242da3813bb1',
  },
  {
    title: 'Blue City Trash Can',
    author: 'Raphael Escamilla',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/blue-city-trash-can-cb486920d18f4802b1f31bd949530240',
  },
  {
    title: 'Fire Hydrant',
    author: 'TraianDumbrava',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/fire-hydrant-d012d05e8bca49928a2944e043d93fb7',
  },
  {
    title: 'Standard Bus Stop',
    author: 'Pukka Films',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/standard-bus-stop-32cc4c5f6aa147acabdb173e2d2373fa',
  },
];

/** Landmark models (from public/landmarks/landmarks.json). */
function LandmarkCredits() {
  const [list, setList] = useState<LandmarkEntry[]>([]);
  useEffect(() => {
    let alive = true;
    void loadManifest().then((l) => alive && setList(l));
    return () => {
      alive = false;
    };
  }, []);
  if (list.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1 font-semibold">Landmarks</h3>
      <ul className="flex flex-col gap-1">
        {list.map((l) => (
          <li key={l.id} className="flex flex-wrap justify-between gap-x-2">
            {l.credit.url ? (
              <a
                href={l.credit.url}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                {l.credit.title}
              </a>
            ) : (
              <span>{l.credit.title}</span>
            )}
            <span className="text-muted-foreground">
              {l.credit.author} · {l.credit.license}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Credits for the map data and 3D models (CC BY requires showing them). */
function Credits() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">Credits</Button>
      </DialogTrigger>
      <DialogContent className="pointer-events-auto max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Credits</DialogTitle>
          <DialogDescription>Groundtruth is free and non-commercial. Thanks to:</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4 text-sm">
          <section>
            <h3 className="mb-1 font-semibold">Map data</h3>
            <p className="text-muted-foreground">
              © OpenStreetMap contributors (ODbL) · OpenFreeMap · © OpenMapTiles · © CARTO ·
              Nominatim · Wikimedia Commons photographers (licences shown per photo)
              {process.env.NEXT_PUBLIC_MAPILLARY_TOKEN
                ? ' · Street lights, benches, bins and traffic signs from Mapillary detections (CC BY-SA)'
                : ''}
            </p>
          </section>
          <section>
            <h3 className="mb-1 font-semibold">Cars (Sketchfab)</h3>
            <ul className="flex flex-col gap-1">
              {CAR_CREDITS.map((c) => (
                <li key={c.title} className="flex flex-wrap justify-between gap-x-2">
                  {c.url ? (
                    <a
                      href={c.url}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-2"
                    >
                      {c.title}
                    </a>
                  ) : (
                    <span>{c.title}</span>
                  )}
                  <span className="text-muted-foreground">
                    {c.author} · {c.licence}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-muted-foreground">
              Models were reduced and recoloured for the game. Car makes are trademarks of their
              owners.
            </p>
          </section>
          <section>
            <h3 className="mb-1 font-semibold">Street furniture and trees (Sketchfab)</h3>
            <ul className="flex flex-col gap-1">
              {PROP_CREDITS.map((c) => (
                <li key={c.title} className="flex flex-wrap justify-between gap-x-2">
                  <a
                    href={c.url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-2"
                  >
                    {c.title}
                  </a>
                  <span className="text-muted-foreground">
                    {c.author} · {c.licence}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <LandmarkCredits />
          <section>
            <h3 className="mb-1 font-semibold">People</h3>
            <p className="text-muted-foreground">Characters from Adobe Mixamo.</p>
          </section>
          <section>
            <h3 className="mb-1 font-semibold">Textures and icons</h3>
            <p className="text-muted-foreground">
              Generated locally with Z-Image Turbo; icons from BetaIcons.
            </p>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
