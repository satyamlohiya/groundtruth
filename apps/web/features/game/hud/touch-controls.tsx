'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import {
  ArrowBigDown,
  ArrowBigUp,
  CarFront,
  DoorOpen,
  Footprints,
  HandFist,
  LogOut,
  Megaphone,
  RotateCcw,
  Square,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@groundtruth/ui/lib/utils';
import { analog, keys, mouse, tapKey, virtualKey } from '../input';
import { useGame } from '../store';

/** Joystick reach in px (knob travel from the centre). */
const REACH = 52;
const DEADZONE = 0.12;
/** Touch drag px → mouse px for the camera (it was tuned for mouse movement). */
const LOOK_GAIN = 2.2;
const STICK_KEYS = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ShiftLeft'] as const;

function releaseStick() {
  for (const k of STICK_KEYS) {
    analog.delete(k);
    virtualKey(k, false);
  }
}

/** Sets the WASD analog levels (and key state, which audio reads) from a stick position in -1..1. */
function setStick(x: number, y: number) {
  const mag = Math.hypot(x, y);
  const scale = mag < DEADZONE ? 0 : (mag - DEADZONE) / (1 - DEADZONE) / Math.max(mag, 1e-6);
  const sx = x * scale;
  const sy = y * scale;
  const levels: Record<(typeof STICK_KEYS)[number], number> = {
    KeyW: Math.max(0, -sy),
    KeyS: Math.max(0, sy),
    KeyA: Math.max(0, -sx),
    KeyD: Math.max(0, sx),
    // Push the stick all the way on foot to run.
    ShiftLeft: useGame.getState().mode === 'foot' && mag > 0.92 ? 1 : 0,
  };
  for (const k of STICK_KEYS) {
    const v = levels[k];
    if (k !== 'ShiftLeft') {
      if (v > 0) analog.set(k, v);
      else analog.delete(k);
    }
    virtualKey(k, v > 0.2);
  }
}

/**
 * On-screen controls for phones and tablets: a floating joystick on the left half, drag anywhere
 * on the right half to look around, and context buttons bottom right. Everything is fed into the
 * same key/mouse state the keyboard uses, so the game code doesn't know the difference.
 */
export function TouchControls({ prompt }: { prompt: string | null }) {
  const mode = useGame((s) => s.mode);
  const paused = useGame((s) => s.paused);
  const photoMode = useGame((s) => s.photoMode);

  const stickId = useRef<number | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const base = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLDivElement>(null);
  const looks = useRef(new Map<number, { x: number; y: number }>());

  // Let go of everything when pausing, switching mode or leaving the game.
  useEffect(() => {
    releaseStick();
    for (const k of ['Space', 'KeyG']) virtualKey(k, false);
    stickId.current = null;
    knob.current?.style.removeProperty('translate');
  }, [mode, paused, photoMode]);
  useEffect(
    () => () => {
      releaseStick();
      keys.clear();
    },
    [],
  );

  const placeStick = (x: number, y: number, active: boolean) => {
    const b = base.current;
    if (!b) return;
    b.style.left = `${x}px`;
    b.style.top = `${y}px`;
    b.dataset.active = active ? 'true' : 'false';
  };

  const endStick = (id: number) => {
    if (id !== stickId.current) return;
    stickId.current = null;
    releaseStick();
    knob.current?.style.removeProperty('translate');
    const b = base.current;
    if (b) {
      b.style.left = '';
      b.style.top = '';
      b.dataset.active = 'false';
    }
  };

  if (paused) return null;
  const actionKey = /^Press ([EF]) to /.exec(prompt ?? '')?.[1];
  const actionLabel = prompt?.replace(/^Press \w to /, '').split(' · ')[0];

  return (
    <div className="absolute inset-0 z-[5] touch-none select-none">
      {/* Left half: floating joystick. */}
      <div
        className="absolute top-0 bottom-0 left-0 w-1/2"
        onPointerDown={(e) => {
          if (stickId.current !== null) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          stickId.current = e.pointerId;
          const r = e.currentTarget.getBoundingClientRect();
          origin.current = { x: e.clientX, y: e.clientY };
          placeStick(e.clientX - r.left, e.clientY - r.top, true);
        }}
        onPointerMove={(e) => {
          if (e.pointerId !== stickId.current) return;
          let dx = e.clientX - origin.current.x;
          let dy = e.clientY - origin.current.y;
          const d = Math.hypot(dx, dy);
          if (d > REACH) {
            dx = (dx / d) * REACH;
            dy = (dy / d) * REACH;
          }
          // `translate` (not transform): Tailwind's centring classes use the translate property.
          knob.current?.style.setProperty('translate', `calc(-50% + ${dx}px) calc(-50% + ${dy}px)`);
          setStick(dx / REACH, dy / REACH);
        }}
        onPointerUp={(e) => endStick(e.pointerId)}
        onPointerCancel={(e) => endStick(e.pointerId)}
      >
        <div
          ref={base}
          data-active="false"
          className="pointer-events-none absolute bottom-[18%] left-[22%] size-32 -translate-x-1/2 translate-y-1/2 rounded-full border border-white/20 bg-white/5 opacity-50 backdrop-blur-sm transition-opacity data-[active=true]:-translate-y-1/2 data-[active=true]:opacity-100 short:size-28"
        >
          <div
            ref={knob}
            className="absolute top-1/2 left-1/2 size-14 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-amber-300/80 bg-amber-400/70 shadow-[0_0_20px_rgba(251,191,36,0.5)] short:size-12"
          />
        </div>
      </div>

      {/* Right half: drag to look around. */}
      <div
        className="absolute top-0 right-0 bottom-0 w-1/2"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          looks.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }}
        onPointerMove={(e) => {
          const last = looks.current.get(e.pointerId);
          if (!last) return;
          mouse.dx += (e.clientX - last.x) * LOOK_GAIN;
          mouse.dy += (e.clientY - last.y) * LOOK_GAIN;
          mouse.lastMove = performance.now();
          last.x = e.clientX;
          last.y = e.clientY;
        }}
        onPointerUp={(e) => looks.current.delete(e.pointerId)}
        onPointerCancel={(e) => looks.current.delete(e.pointerId)}
      />

      {/* Buttons, bottom right (none in photo mode: it has its own panel). */}
      {!photoMode && (
        <div className="absolute right-4 bottom-4 flex items-end gap-3 short:right-3 short:bottom-3 short:gap-2">
          <div className="flex flex-col items-end gap-3 short:gap-2">
            {mode === 'car' && (
              <>
                <TouchButton icon={RotateCcw} label="Flip" onTap={() => tapKey('KeyR')} small />
                <TouchButton icon={Megaphone} label="Horn" hold="KeyG" small />
              </>
            )}
            {mode !== 'foot' && (
              <TouchButton icon={LogOut} label="Exit" onTap={() => tapKey('KeyF')} small />
            )}
            {mode === 'foot' && actionKey && (
              <TouchButton
                icon={actionKey === 'E' ? DoorOpen : CarFront}
                label={actionLabel ?? ''}
                onTap={() => tapKey(`Key${actionKey}`)}
                wide
                highlight
              />
            )}
          </div>
          <div className="flex flex-col items-center gap-3 short:gap-2">
            {mode === 'heli' ? (
              <>
                <TouchButton icon={ArrowBigUp} label="Up" hold="Space" />
                <TouchButton icon={ArrowBigDown} label="Down" hold="ShiftLeft" />
              </>
            ) : mode === 'car' || mode === 'bike' ? (
              <TouchButton icon={Square} label="Brake" hold="Space" big />
            ) : (
              <>
                <div className="flex gap-3 short:gap-2">
                  <TouchButton icon={HandFist} label="Punch" onTap={() => tapKey('KeyZ')} />
                  <TouchButton icon={Footprints} label="Kick" onTap={() => tapKey('KeyX')} />
                </div>
                <TouchButton icon={ArrowBigUp} label="Jump" hold="Space" big />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function TouchButton({
  icon: IconCmp,
  label,
  hold,
  onTap,
  big,
  small,
  wide,
  highlight,
}: {
  icon: LucideIcon;
  label: string;
  /** Key held down while the button is pressed. */
  hold?: string;
  onTap?: () => void;
  big?: boolean;
  small?: boolean;
  wide?: boolean;
  highlight?: boolean;
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        'flex touch-none flex-col items-center justify-center gap-0.5 rounded-full border border-white/20 bg-zinc-950/55 text-zinc-100 shadow-lg backdrop-blur-md transition-transform select-none active:scale-90 active:border-amber-400 active:bg-amber-400/25 active:text-amber-200',
        big ? 'size-20 short:size-[72px]' : small ? 'size-12' : 'size-16 short:size-14',
        wide && 'h-12 w-auto max-w-[40vw] flex-row gap-2 rounded-full px-4',
        highlight && 'animate-pulse border-amber-400/80 bg-amber-400/20 text-amber-200',
      )}
      onPointerDown={(e) => {
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        if (hold) virtualKey(hold, true);
      }}
      onPointerUp={(e) => {
        e.stopPropagation();
        if (hold) virtualKey(hold, false);
        else onTap?.();
      }}
      onPointerCancel={() => hold && virtualKey(hold, false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      <IconCmp
        className={cn(big ? 'size-7' : small ? 'size-5' : 'size-6', wide && 'size-5 shrink-0')}
      />
      {wide ? (
        <span className="truncate text-sm font-semibold first-letter:uppercase">{label}</span>
      ) : (
        !small && (
          <span className="text-[9px] font-semibold tracking-widest uppercase">{label}</span>
        )
      )}
    </button>
  );
}
