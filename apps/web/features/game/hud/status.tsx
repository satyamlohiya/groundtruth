'use client';

import { Star } from 'lucide-react';
import { cn } from '@groundtruth/ui/lib/utils';
import { useGame } from '../store';
import { useStatus } from '../wanted';
import { HudPanel } from './hud';

function Bar({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-9 text-[10px] font-semibold tracking-widest text-zinc-400 uppercase">
        {label}
      </span>
      <div className="h-1.5 w-28 overflow-hidden rounded-full bg-white/10">
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-300',
            value < 25 ? 'bg-zinc-400' : 'bg-zinc-100',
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
            className={cn('size-4', i <= wanted ? 'fill-zinc-100 text-zinc-100' : 'text-zinc-600')}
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
  return (
    <>
      {panel && <StatusPanel className="absolute right-5 bottom-[120px]" />}

      {overlay && (
        <div className="absolute inset-0 flex items-center justify-center bg-zinc-950/55 backdrop-grayscale">
          <div className="flex flex-col items-center gap-2 text-center">
            <div className="text-6xl font-black tracking-[0.2em] text-zinc-100 uppercase drop-shadow-[0_4px_12px_rgba(0,0,0,0.8)] sm:text-7xl short:text-4xl sm:short:text-5xl">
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
