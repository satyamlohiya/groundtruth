import { PRESETS } from './presets';

export interface Spot {
  lat: number;
  lon: number;
  name: string;
}

const KEY = 'groundtruth-lobby';

/** The last place and view distance picked in the lobby (browser storage; defaults if unavailable). */
export function loadPick(): { spot: Spot; radius: number } {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { spot?: Spot; radius?: number } | null;
    if (v?.spot && Number.isFinite(v.spot.lat) && Number.isFinite(v.spot.lon)) return { spot: v.spot, radius: v.radius ?? 700 };
  } catch {
    // Storage blocked: start from the default.
  }
  return { spot: { ...PRESETS[0]! }, radius: 700 };
}

export function savePick(spot: Spot, radius: number) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ spot, radius }));
  } catch {
    // Not saved: fine.
  }
}

/** In-game shots used as lobby backdrops (public/lobby), with where they were taken. */
const BACKDROPS = [
  { file: 'london-cleveland-street', lat: 51.52, lon: -0.14 },
  { file: 'westminster', lat: 51.5007, lon: -0.1246 },
  { file: 'nyc-west-4th-street', lat: 40.733, lon: -74.0 },
  { file: 'times-square', lat: 40.758, lon: -73.9855 },
  { file: 'paris-saint-germain', lat: 48.854, lon: 2.333 },
  { file: 'shibuya', lat: 35.6595, lon: 139.7005 },
  { file: 'hong-kong', lat: 22.283, lon: 114.1588 },
  { file: 'colosseum', lat: 41.8902, lon: 12.4922 },
];

/** A shot of the chosen city if there is one (within ~40 km), else a fixed pick by place. */
export function backdropFor(spot: Spot): string {
  let best = BACKDROPS[0]!;
  let bestD = Infinity;
  for (const b of BACKDROPS) {
    const d = Math.hypot(b.lat - spot.lat, (b.lon - spot.lon) * Math.cos((spot.lat * Math.PI) / 180));
    if (d < bestD) {
      bestD = d;
      best = b;
    }
  }
  if (bestD > 0.4) best = BACKDROPS[Math.abs(Math.round(spot.lat * 7 + spot.lon * 3)) % BACKDROPS.length]!;
  return best.file;
}
