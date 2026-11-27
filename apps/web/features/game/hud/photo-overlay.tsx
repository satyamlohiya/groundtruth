'use client';

import { useState } from 'react';
import { Camera, X } from 'lucide-react';
import { Button } from '@groundtruth/ui/components/button';
import { Kbd } from '@groundtruth/ui/components/kbd';
import { Slider } from '@groundtruth/ui/components/slider';
import { ToggleGroup, ToggleGroupItem } from '@groundtruth/ui/components/toggle-group';
import { Icon3D } from '@/components/icon-3d';
import { photo } from '../photo-mode';
import { useGame, type TimeOfDay } from '../store';

const TIMES: { value: TimeOfDay; icon: 'sun' | 'sunset' | 'moon'; label: string }[] = [
  { value: 'day', icon: 'sun', label: 'Day' },
  { value: 'dusk', icon: 'sunset', label: 'Dusk' },
  { value: 'night', icon: 'moon', label: 'Night' },
];

/** Photo mode controls; while active, the rest of the HUD is hidden. */
export function PhotoOverlay() {
  const photoMode = useGame((s) => s.photoMode);
  const time = useGame((s) => s.time);
  const set = useGame((s) => s.set);
  const [fov, setFov] = useState(photo.fov);
  if (!photoMode) return null;
  return (
    <>
      {/* Hide every other HUD block (this overlay is marked so it stays). */}
      <style>{`.game-root .z-10 > :not([data-photo-overlay]) { visibility: hidden !important; }`}</style>
      <div data-photo-overlay className="pointer-events-auto absolute top-4 left-1/2 -translate-x-1/2">
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-zinc-950/60 px-3 py-2 text-zinc-100 shadow-lg backdrop-blur-md">
          <span className="flex items-center gap-1.5 text-sm font-semibold">
            <Camera className="size-4" /> Photo mode
          </span>
          <div className="flex w-40 items-center gap-2 text-xs text-zinc-400">
            FOV
            <Slider
              min={20}
              max={100}
              step={1}
              value={[fov]}
              onValueChange={([v]) => {
                photo.fov = v ?? 55;
                setFov(photo.fov);
              }}
            />
            <span className="w-6 font-mono tabular-nums">{fov}</span>
          </div>
          <ToggleGroup type="single" variant="outline" size="sm" value={time} onValueChange={(v) => v && set({ time: v as TimeOfDay })}>
            {TIMES.map((t) => (
              <ToggleGroupItem key={t.value} value={t.value} aria-label={t.label} title={t.label}>
                <Icon3D name={t.icon} className="size-4" />
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Button size="sm" onClick={() => photo.capture?.()}>
            <Camera /> Save <Kbd className="ml-1">P</Kbd>
          </Button>
          <Button size="sm" variant="ghost" className="text-zinc-100 hover:bg-white/10" onClick={() => set({ photoMode: false })}>
            <X /> Exit <Kbd className="ml-1">O</Kbd>
          </Button>
        </div>
        <div className="mt-2 text-center text-[11px] text-zinc-300 drop-shadow">
          <span className="touch:hidden">WASD move · Q/E down/up · mouse or arrows look · Shift fast</span>
          <span className="hidden touch:inline">Left stick moves · drag on the right to look</span>
        </div>
      </div>
    </>
  );
}
