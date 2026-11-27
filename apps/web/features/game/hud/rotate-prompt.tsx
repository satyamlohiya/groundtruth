'use client';

import { useState, useSyncExternalStore } from 'react';
import { Maximize, Smartphone } from 'lucide-react';
import { Button } from '@groundtruth/ui/components/button';

const PORTRAIT = '(orientation: portrait)';

function usePortrait() {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(PORTRAIT);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(PORTRAIT).matches,
    () => false,
  );
}

/** Fullscreen + lock to landscape where the browser allows it (Android Chrome; iOS ignores both). */
export async function goLandscape() {
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    }
    const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    await o.lock?.('landscape');
  } catch {
    // Not supported (iPhone Safari): the player rotates the phone by hand.
  }
}

/** Phones held upright: ask to turn sideways (the game is laid out for landscape). */
export function RotatePrompt() {
  const portrait = usePortrait();
  const [dismissed, setDismissed] = useState(false);
  if (!portrait || dismissed) return null;
  const canLock = typeof document !== 'undefined' && !!document.documentElement.requestFullscreen;
  return (
    <div className="dark absolute inset-0 z-50 flex flex-col items-center justify-center gap-5 bg-zinc-950/90 p-6 text-center text-zinc-100 backdrop-blur-md">
      <Smartphone
        className="size-16"
        style={{ animation: 'gt-rotate 2.4s ease-in-out infinite alternate' }}
      />
      <style>{`@keyframes gt-rotate { 0%, 30% { transform: rotate(0deg) } 70%, 100% { transform: rotate(-90deg) } }`}</style>
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-bold">Turn your phone sideways</h2>
        <p className="max-w-xs text-sm text-zinc-400">
          The city plays best in landscape: joystick on the left, look and buttons on the right.
        </p>
      </div>
      <div className="flex flex-col items-center gap-2">
        {canLock && (
          <Button onClick={() => void goLandscape()}>
            <Maximize /> Full screen landscape
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="text-zinc-400"
          onClick={() => setDismissed(true)}
        >
          Play upright anyway
        </Button>
      </div>
    </div>
  );
}
