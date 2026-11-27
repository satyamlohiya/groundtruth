'use client';

import { PerformanceMonitor } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { useGame } from '../store';

/** Highest render resolution (× CSS pixels) per quality. Above ~1.5 the extra pixels cost a lot. */
const MAX_DPR = { fast: 1.25, high: 1.5 } as const;

/**
 * Render resolution follows the frame rate: down towards 1× when the game drops below ~45 fps,
 * back up when it has room. Gives up after a few changes back and forth (keeps the last value).
 */
export function AdaptiveResolution() {
  const setDpr = useThree((s) => s.setDpr);
  const quality = useGame((s) => s.quality);
  const top = Math.max(1, Math.min(MAX_DPR[quality], typeof window === 'undefined' ? 1 : window.devicePixelRatio));
  return (
    <PerformanceMonitor
      key={quality}
      factor={1}
      bounds={() => [45, 58]}
      flipflops={4}
      onChange={({ factor }) => setDpr(Math.round((1 + (top - 1) * factor) * 20) / 20)}
    />
  );
}
