'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Home, MapIcon, Maximize, Pause, Play, Search, Smartphone, Video, Wand2 } from 'lucide-react';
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
import { CHARACTERS } from '../characters';
import { CheatDialog } from './cheats';
import { CityMap } from './city-map';
import { Minimap } from './minimap';
import { NearbyPhotos } from './photos';
import { Phone } from './phone';
import { PhotoOverlay } from './photo-overlay';
import { goLandscape } from './rotate-prompt';
import { StatusHud, StatusPanel } from './status';

const CONTROLS: [string[], string][] = [
  [['W', 'A', 'S', 'D'], 'Walk / drive'],
  [['Mouse'], 'Look around (click first)'],
  [['Shift'], 'Run (hold to sprint)'],
  [['Space'], 'Jump / handbrake'],
  [['Click', 'Z'], 'Punch (press again for a combo)'],
  [['Right click', 'X'], 'Kick'],
  [['F'], 'Get in / out of a car or the helicopter'],
  [['Space', 'Shift'], 'Helicopter: climb / descend'],
  [['A', 'D'], 'Helicopter: turn'],
  [['R'], 'Flip car back over'],
  [['V'], 'Camera view (close, far, overhead, first person)'],
  [['Wheel'], 'Zoom camera'],
  [['M'], 'City map'],
  [['N'], 'Day / dusk / night'],
  [['B'], 'Weather'],
  [['T'], 'Phone (camera, feed, maps)'],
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

/** Frosted near-black panel used for every HUD block (`accent`: amber edge on the left). */
export function HudPanel({
  className,
  children,
  accent = false,
}: {
  className?: string;
  children: ReactNode;
  accent?: boolean;
}) {
  return (
    <div
      className={cn(
        'rounded-lg border border-white/10 bg-zinc-950/65 text-zinc-100 shadow-[0_8px_30px_rgba(0,0,0,0.35)] backdrop-blur-md',
        accent && 'border-l-2 border-l-amber-400',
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
        if (code === 'Escape' && s.showPhone) {
          s.set({ showPhone: false });
        } else if (code === 'KeyT') {
          if (!s.showPhone && document.pointerLockElement) document.exitPointerLock();
          s.set({ showPhone: !s.showPhone, paused: false });
        } else if (code === 'KeyP' || code === 'Escape') {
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
    <div className="dark game-theme pointer-events-none absolute inset-0 z-10 text-zinc-100 select-none">
      {/* Top left: where am I */}
      <HudPanel
        accent
        className={cn(
          'absolute top-4 left-4 flex max-w-[min(60vw,420px)] items-center gap-3 py-2 pr-4 pl-2 short:top-2 short:left-2 short:gap-2 short:py-1 short:pr-3',
          touch && 'max-w-[32vw]',
        )}
      >
        <Icon3D
          name={mode === 'car' ? 'car' : mode === 'heli' ? 'helicopter' : mode === 'bike' ? 'speedometer' : 'walking-person'}
          className="size-10 shrink-0 short:size-7"
        />
        <div className="min-w-0">
          <div className="truncate text-[10px] font-bold tracking-[0.25em] text-amber-400 uppercase short:text-[8px]">
            {place}
          </div>
          <div className="truncate text-xl font-black tracking-tight uppercase italic sm:text-2xl short:text-sm sm:short:text-base">
            {hud.street || name}
          </div>
        </div>
      </HudPanel>

      {/* Top right: money + job */}
      <div className="absolute top-4 right-4 flex flex-col items-end gap-2 short:top-2 short:right-2 short:gap-1.5">
        <Wallet cash={cash} />
        {mission && (
          <HudPanel
            accent
            className="flex max-w-[min(40vw,320px)] items-center gap-2.5 py-2 pr-3 pl-2 short:gap-2 short:py-1"
          >
            <Icon3D name="package" className="size-8 shrink-0 short:size-6" />
            <div className="flex min-w-0 flex-col leading-tight">
              <span className="text-[10px] font-bold tracking-[0.25em] text-amber-400 uppercase short:text-[8px]">
                Deliver
              </span>
              <span className="truncate text-sm font-semibold short:text-xs">{mission.label}</span>
            </div>
            <Badge className="ml-1 shrink-0 bg-amber-400 font-mono text-zinc-950 tabular-nums hover:bg-amber-400">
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
          <HudButton label="Phone" shortcut="T" onClick={() => set({ showPhone: !useGame.getState().showPhone })}>
            <Smartphone />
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
          <HudPanel className="flex items-center gap-2 px-3 py-1 text-xs font-semibold tracking-wider text-amber-300 uppercase">
            <Video className="size-3.5" /> {viewToast}
          </HudPanel>
        )}
        {streaming > 0 && (
          <HudPanel className="flex items-center gap-2 px-2.5 py-0.5 text-[11px] text-zinc-300 short:text-[10px]">
            <Spinner className="size-3 text-amber-400" /> Loading map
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
        <div className="max-w-52 text-[10px] text-zinc-300/70 [text-shadow:0_1px_2px_rgb(0_0_0/0.9)] short:max-w-32 short:text-[7px] short:leading-tight">
          © OpenStreetMap contributors · OpenFreeMap · © OpenMapTiles · © CARTO
          {process.env.NEXT_PUBLIC_MAPILLARY_TOKEN ? ' · Mapillary' : ''}
        </div>
      </div>

      {/* Bottom right: speed */}
      {(mode === 'car' || mode === 'heli' || mode === 'bike') && (
        <div
          className={cn(
            'absolute',
            // Touch: buttons own the bottom right, so the speedo goes bottom centre.
            touch ? 'bottom-2 left-1/2 -translate-x-1/2' : 'right-5 bottom-5',
          )}
        >
          <Speedometer speed={hud.speed} altitude={mode === 'heli' ? hud.altitude : null} />
        </div>
      )}

      {/* Context prompt */}
      {prompt && (
        <HudPanel
          accent
          className={cn(
            'absolute left-1/2 flex max-w-[min(70vw,480px)] -translate-x-1/2 items-center gap-2.5 px-4 py-2 text-sm font-semibold short:py-1.5 short:text-xs',
            touch ? 'bottom-36 short:bottom-[7.5rem]' : 'bottom-32 short:bottom-24',
          )}
        >
          {!touch && /^Press \w to /.test(prompt) && (
            <Kbd className="bg-amber-400 font-bold text-zinc-950">{/^Press (\w) to /.exec(prompt)![1]}</Kbd>
          )}{' '}
          {prompt.replace(/^Press \w to /, '').replace(/^./, (c) => c.toUpperCase())}
        </HudPanel>
      )}

      {/* Controls */}
      {showHelp && !touch && (
        // pointer-events-auto: the HUD layer ignores the mouse, but this list must take the wheel.
        <HudPanel className="pointer-events-auto absolute top-24 bottom-[272px] left-4 hidden min-h-[120px] w-60 flex-col overflow-hidden text-xs md:flex [@media(max-height:640px)]:hidden">
          <div className="flex shrink-0 items-center gap-2 border-b border-white/10 px-3 py-2 text-[10px] font-bold tracking-[0.25em] text-amber-400 uppercase">
            <Icon3D name="keyboard" className="size-5" /> Controls
            <span className="ml-auto font-normal tracking-normal text-zinc-500 normal-case">
              <Kbd className="text-[10px]">H</Kbd> hide
            </span>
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
      <Phone world={world} name={name} />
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
          className="text-zinc-100 hover:bg-amber-400/15 hover:text-amber-300 short:size-8"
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

function SectionLabel({ children }: { children: ReactNode }) {
  return <Label className="text-[10px] font-bold tracking-[0.25em] text-zinc-400 uppercase">{children}</Label>;
}

function StatTile({ icon, value, label }: { icon: Icon3DName; value: string; label: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] p-3 short:p-2">
      <Icon3D name={icon} className="size-9 shrink-0 short:size-7" />
      <div className="min-w-0">
        <div className="truncate font-mono text-xl font-bold text-amber-300 tabular-nums short:text-lg">{value}</div>
        <div className="text-[10px] font-semibold tracking-widest text-zinc-400 uppercase">{label}</div>
      </div>
    </div>
  );
}

/** Cash, with a floating "+$N" when it goes up. */
function Wallet({ cash }: { cash: number }) {
  const prev = useRef(cash);
  const [gain, setGain] = useState<{ n: number; key: number } | null>(null);
  useEffect(() => {
    const d = cash - prev.current;
    prev.current = cash;
    if (d <= 0) return;
    setGain({ n: d, key: Date.now() });
    const t = setTimeout(() => setGain(null), 1800);
    return () => clearTimeout(t);
  }, [cash]);
  return (
    <div className="relative">
      <HudPanel className="flex items-center gap-2 py-1.5 pr-4 pl-2 short:py-1 short:pr-3">
        <Icon3D name="wallet" className="size-8 short:size-6" />
        <span className="font-mono text-2xl font-bold text-amber-300 tabular-nums sm:text-3xl short:text-lg sm:short:text-xl">
          ${cash.toLocaleString()}
        </span>
      </HudPanel>
      {gain && (
        <span
          key={gain.key}
          className="absolute top-full right-2 mt-1 font-mono text-lg font-black text-emerald-400 [text-shadow:0_2px_6px_rgb(0_0_0/0.8)]"
          style={{ animation: 'gt-cash 1.8s ease-out forwards' }}
        >
          +${gain.n.toLocaleString()}
        </span>
      )}
    </div>
  );
}

/** Arc speedometer (and altitude in the helicopter). */
function Speedometer({ speed, altitude }: { speed: number; altitude: number | null }) {
  const max = altitude === null ? 200 : 300;
  const f = Math.max(0, Math.min(1, speed / max));
  // 240° arc, open at the bottom.
  const r = 42;
  const len = 2 * Math.PI * r * (240 / 360);
  return (
    <HudPanel className="flex items-center gap-1 p-1.5 pr-3 short:p-1 short:pr-2">
      <div className="relative size-28 short:size-20">
        <svg viewBox="0 0 100 100" className="size-full -rotate-[210deg]">
          <circle
            cx="50"
            cy="50"
            r={r}
            fill="none"
            stroke="rgb(255 255 255 / 0.1)"
            strokeWidth="7"
            strokeLinecap="round"
            strokeDasharray={`${len} 999`}
          />
          <circle
            cx="50"
            cy="50"
            r={r}
            fill="none"
            stroke={f > 0.85 ? '#f87171' : '#fbbf24'}
            strokeWidth="7"
            strokeLinecap="round"
            strokeDasharray={`${len * f} 999`}
            className="transition-[stroke-dasharray] duration-150"
            style={{ filter: 'drop-shadow(0 0 4px rgb(251 191 36 / 0.6))' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pt-1">
          <div className="font-mono text-4xl leading-none font-black tabular-nums short:text-2xl">
            {Math.round(speed)}
          </div>
          <div className="text-[10px] font-bold tracking-[0.2em] text-amber-400 short:text-[8px]">KM/H</div>
        </div>
      </div>
      {altitude !== null && (
        <div className="border-l border-white/10 pl-3 text-right short:pl-2">
          <div className="font-mono text-3xl leading-none font-black tabular-nums short:text-xl">
            {Math.round(altitude)}
          </div>
          <div className="text-[10px] font-bold tracking-[0.2em] text-amber-400 short:text-[8px]">M ALT</div>
        </div>
      )}
    </HudPanel>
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
  const character = useGame((s) => s.character);
  const cash = useGame((s) => s.cash);
  const weather = useGame((s) => s.weather);
  const muted = useGame((s) => s.muted);
  const missions = useGame((s) => s.missions);
  const set = useGame((s) => s.set);
  return (
    <Dialog open={paused} onOpenChange={(o) => set({ paused: o })}>
      <DialogContent className="game-theme pointer-events-auto flex max-h-[min(90dvh,860px)] flex-col gap-0 overflow-hidden border-white/10 bg-zinc-950/95 p-0 backdrop-blur-xl sm:max-w-lg sm:p-0 short:max-h-[96dvh] short:sm:max-w-2xl">
        <DialogHeader className="relative shrink-0 overflow-hidden border-b border-white/10 px-6 pt-5 pb-4 text-left short:px-4 short:pt-3 short:pb-2">
          <div className="absolute inset-y-0 left-0 w-1 bg-amber-400" />
          <div className="text-[10px] font-bold tracking-[0.35em] text-amber-400 uppercase">Game menu</div>
          <DialogTitle className="text-4xl font-black tracking-tight uppercase italic short:text-2xl">
            Paused
          </DialogTitle>
          <DialogDescription className="short:hidden">Take a breather. The city will wait.</DialogDescription>
        </DialogHeader>
        <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-1 gap-4 overflow-y-auto px-6 py-4 short:grid-cols-2 short:gap-3 short:px-4 short:py-3 [&>*]:min-w-0">
          <div className="grid grid-cols-2 gap-2">
            <StatTile icon="package" value={deliveries.toLocaleString()} label="Deliveries" />
            <StatTile icon="coins" value={`$${cash.toLocaleString()}`} label="Earned" />
          </div>
          <div className="flex flex-col gap-2">
            <SectionLabel>Time of day</SectionLabel>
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
            <SectionLabel>Character</SectionLabel>
            <ToggleGroup
              type="single"
              variant="outline"
              className="grid w-full grid-cols-3"
              value={character}
              onValueChange={(v) => v && set({ character: v })}
            >
              {CHARACTERS.map((c) => (
                <ToggleGroupItem key={c.id} value={c.id}>
                  {c.name}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <div className="flex flex-col gap-2">
            <SectionLabel>Weather</SectionLabel>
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
            <SectionLabel>Graphics</SectionLabel>
            <ToggleGroup
              type="single"
              variant="outline"
              className="w-full"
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
          <div className="flex flex-col gap-3 rounded-lg border border-white/10 bg-white/[0.02] p-3 short:row-span-2">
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
          <Button variant="outline" className="border-dashed" onClick={() => set({ paused: false, showCheats: true })}>
            <Wand2 /> Cheats
          </Button>
          <Teleport />
        </div>
        <div className="flex shrink-0 flex-wrap gap-2 border-t border-white/10 px-6 py-4 short:px-4 short:py-2.5">
          <Button
            className="min-w-32 flex-1 bg-gradient-to-b from-amber-300 to-amber-500 font-black tracking-wider text-zinc-950 uppercase italic shadow-[0_8px_30px_-8px_rgba(245,184,46,0.8)] hover:from-amber-200 hover:to-amber-400"
            onClick={() => set({ paused: false })}
          >
            <Play className="fill-current" /> Resume
          </Button>
          <Button variant="outline" onClick={() => set({ paused: false, photoMode: true })}>
            <Icon3D name="camera" className="size-4" /> <span className="max-sm:hidden">Photo mode</span>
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
    title: "Lightbody Lifted '85 - Low poly model",
    author: 'Daniel Zhabotinsky',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/lightbody-lifted-85-low-poly-model-67beae18c3d24be68f9c8f0ec382d8e3',
  },
  {
    title: "Doutrive '78 - Low poly model",
    author: 'Daniel Zhabotinsky',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/doutrive-78-low-poly-model-30700a84311c4bea9ef722f0773ce92a',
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
  {
    title: 'Classic Bicycle | LowPoly | Game ready',
    author: 'by__Rx',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/classic-bicycle-lowpoly-game-ready-da6507928c0c4a5c8776008cdb9f747e',
  },
  {
    title: 'Vino (scooter)',
    author: 'minghauLoh',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/vino-2205f4e69bc64df3aab03c71ab9d7492',
  },
  {
    title: 'Honda CB 750 F Super Sport 1970',
    author: 'Alex.Ka.',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/honda-cb-750-f-super-sport-1970-f121301624174b179ca4d50158797b03',
  },
  {
    title: 'Honda NR750 1994',
    author: 'comrade1280',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/honda-nr750-1994-89a79e0a3c334b23830561961f9644c8',
  },
  {
    title: 'Harley-Davidson Seventy-Two HD FXT 2015',
    author: 'Alex.Ka.',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/harley-davidson-seventy-two-hd-fxt-2015-15e67a3076494bb99ba7504c9913ceb5',
  },
  {
    title: 'Z1000 2014',
    author: 'EmanuelRestrepoVelez',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/z1000-2014-70cecfa5568347428c5ad72e9a156be9',
  },
  {
    title: 'Worn Out Old School Vespa',
    author: 'Jakob_Forseth',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/worn-out-old-school-vespa-358a77040c53419b9bb50c462a160e6f',
  },
  {
    title: 'Garden Urn',
    author: 'Lyskilde',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/garden-urn-c0c7f5fa24704a23b0f3cbdd689b8176',
  },
  {
    title: 'The statue of St. Jan Nepomucký',
    author: '3dhdscan',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/the-statue-of-st-jan-nepomucky-6b559515f88449138a9366d22b0ccaed',
  },
  {
    title: 'Outdoor two-tier stone fountain',
    author: 'AlejandroCossi',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/outdoor-two-tier-stone-fountain-ef997f4900bf40c2a81445fd18056f8d',
  },
  {
    title: 'Public Trash Bin 2',
    author: 'Elasta Kristya',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/public-trash-bin-2-4f14b949e522401eadbd536904da5236',
  },
  {
    title: 'Street bin',
    author: 'Faheem Yusuf',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/street-bin-2b359b9b474a421b9532dea5342bff25',
  },
  {
    title: 'Garbage Can / Bin',
    author: 'Belonosoff',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/garbage-can-bin-8dca3d38daf44ef9b3866efdce2eb8bb',
  },
  {
    title: 'Cedric-EC135- Waving-190 Rotor (helicopter)',
    author: 'PatrickBiani',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/cedric-ec135-waving-190-rotor-09fbae3edc0a44bea7dbb7ed7644df6b',
  },
  {
    title: 'Riva aquarama lamborghini (speedboat)',
    author: 'Anton Kovalev',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/riva-aquarama-lamborghini-9d5716a2ab6645b9a1452f1d6b0372ef',
  },
  {
    title: 'Free Low Poly Yacth (motoryacht)',
    author: 'GameAssetsFin',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/free-low-poly-yacth-fafb7f55aeae460a8dbac92968a9a141',
  },
  {
    title: 'Sailboat (sailboat)',
    author: 'Sergei',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/sailboat-76d0b1e24be14d2f9a524bfce3001aeb',
  },
  {
    title: 'Yacht (yacht)',
    author: 'Sergei',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/yacht-0dd451f295d049cea20c17d3ffa87ee3',
  },
  {
    title: 'Sydney Emerald-Class Low Poly (ferry)',
    author: 'A Certain Duck',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/sydney-emerald-class-low-poly-8b39b8957231420d919b60febb627bd5',
  },
  {
    title: 'Barge Ship (barge)',
    author: 'ShinArtVi',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/barge-ship-18ef98f0d84047368bc8ebb702f140ba',
  },
  {
    title: 'Small Cargo Ship (cargo)',
    author: 'Styx',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/small-cargo-ship-6362d3e9b11e4396aaafa854c3aa6f06',
  },
  {
    title: 'Viking Cruise Ship (cruise)',
    author: 'jfactory',
    licence: 'CC BY 4.0',
    url: 'https://sketchfab.com/3d-models/viking-cruise-ship-c82a7e2bbf4c44e3ac1d1e7bac42e2b7',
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
      <DialogContent className="game-theme pointer-events-auto max-h-[85vh] overflow-y-auto sm:max-w-lg">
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
            <h3 className="mb-1 font-semibold">Shop brands</h3>
            <p className="text-muted-foreground">
              Chain stores matched with the Name Suggestion Index (nsi.guide) · logos from Wikidata / Wikimedia Commons · all
              logos and brand names are trademarks of their owners, shown only to identify real shops; no endorsement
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
            <p className="text-muted-foreground">Characters and motion-capture animations from Adobe Mixamo.</p>
          </section>
          <section>
            <h3 className="mb-1 font-semibold">Textures and icons</h3>
            <p className="text-muted-foreground">
              Generated locally with Z-Image Turbo; icons from BetaIcons. Water normal map from the three.js examples (MIT).
            </p>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
