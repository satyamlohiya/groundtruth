import type { CSSProperties } from 'react';
import { cn } from '@groundtruth/ui/lib/utils';
import { BASE } from '@/lib/site';

/** 3D icons copied from BetaIcons (public/icons). Game-specific ones were generated with the local model. */
export type Icon3DName =
  | 'car'
  | 'taxi'
  | 'map'
  | 'world-map'
  | 'compass'
  | 'wallet'
  | 'coins'
  | 'package'
  | 'location'
  | 'settings'
  | 'keyboard'
  | 'sun'
  | 'moon'
  | 'flag'
  | 'clock'
  | 'walking-person'
  | 'speedometer'
  | 'sunset'
  | 'landmark'
  | 'traffic-light'
  | 'steering-wheel'
  | 'rain'
  | 'fog'
  | 'camera'
  | 'helicopter';

/**
 * A recolourable 3D icon. The SVG's root group (`#i`) is drawn with <use>, so the
 * --icon-primary / --icon-secondary variables (grey by default, see ui globals.css) pass through.
 */
export function Icon3D({
  name,
  className,
  primary,
  secondary,
  title,
}: {
  name: Icon3DName;
  className?: string;
  primary?: string;
  secondary?: string;
  title?: string;
}) {
  const style = {
    ...(primary ? { '--icon-primary': primary } : {}),
    ...(secondary ? { '--icon-secondary': secondary } : {}),
  } as CSSProperties;
  return (
    <svg viewBox="0 0 100 100" className={cn('size-6 shrink-0', className)} style={style} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true}>
      {title && <title>{title}</title>}
      <use href={`${BASE}/icons/${name}.svg#i`} />
    </svg>
  );
}
