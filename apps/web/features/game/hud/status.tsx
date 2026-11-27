'use client';

import { Star } from 'lucide-react';
import { cn } from '@groundtruth/ui/lib/utils';
import { useGame } from '../store';
import { useStatus } from '../wanted';
import { HudPanel } from './hud';

function Bar({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-9 text-[10px] font-bold tracking-widest text-zinc-400 uppercase short:w-7 short:text-[8px]">
        {label}
      </span>
      <div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/10 short:w-20">
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-300',
            value < 25
              ? 'animate-pulse bg-red-500'
              : value < 50
                ? 'bg-gradient-to-r from-orange-500 to-amber-400'
                : 'bg-gradient-to-r from-emerald-500 to-emerald-300',
          )}
          style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
        />
      </div>
    </div>
  );
}

/** Wanted stars, health and car health. */
export function StatusPanel({ className }: { className?: string }) {
  const health = useGame((s) => s.health);
  const wanted = useGame((s) => s.wanted);
  const mode = useGame((s) => s.mode);
  const vehicleId = useGame((s) => s.vehicleId);
  const carHealth = useStatus((s) => (vehicleId !== null ? (s.carHealth[vehicleId] ?? 100) : 100));
  const searching = useStatus((s) => s.searching);
  return (
    <HudPanel
      className={cn('flex flex-col items-end gap-2 px-3 py-2 short:gap-1 short:py-1.5', className)}
    >
      <div className={cn('flex gap-0.5', searching && wanted > 0 && 'animate-pulse')}>
        {[1, 2, 3, 4, 5].map((i) => (
          <Star
            key={i}
            className={cn(
              'size-4 short:size-3',
              i <= wanted
                ? 'fill-amber-400 text-amber-400 drop-shadow-[0_0_4px_rgba(251,191,36,0.8)]'
                : 'text-zinc-600',
            )}
            strokeWidth={i <= wanted ? 1.5 : 1.25}
          />
        ))}
      </div>
      <Bar label="You" value={health} />
      {mode === 'car' && <Bar label="Car" value={carHealth} />}
    </HudPanel>
  );
}

/**
 * Status panel (bottom right, above the speedometer; `panel={false}` when the HUD docks it
 * elsewhere) + knocked out / busted screen.
 */
export function StatusHud({ panel = true }: { panel?: boolean }) {
  const overlay = useStatus((s) => s.overlay);
  // Above the speedometer when driving or flying, in the corner on foot.
  const riding = useGame((s) => s.mode !== 'foot');
  return (
    <>
      {panel && (
        <StatusPanel className={cn('absolute right-5', riding ? 'bottom-[156px] short:bottom-[112px]' : 'bottom-5')} />
      )}

      {overlay && (
        <div className="absolute inset-0 flex items-center justify-center bg-zinc-950/55 backdrop-grayscale">
          <div
            className="flex w-full flex-col items-center gap-2 border-y border-white/10 bg-black/60 py-6 text-center short:py-3"
            style={{ animation: 'gt-rise 0.5s ease-out both' }}
          >
            <div
              className={cn(
                'px-4 text-6xl font-black tracking-[0.15em] uppercase italic drop-shadow-[0_4px_12px_rgba(0,0,0,0.8)] sm:text-7xl short:text-4xl sm:short:text-5xl',
                overlay.kind === 'wasted' ? 'text-red-500' : 'text-amber-400',
              )}
            >
              {overlay.kind === 'wasted' ? 'Knocked out' : 'Busted'}
            </div>
            <div className="text-sm text-zinc-300">
              {overlay.kind === 'wasted'
                ? 'Patched up for $100.'
                : 'Released after paying a $100 fine.'}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
