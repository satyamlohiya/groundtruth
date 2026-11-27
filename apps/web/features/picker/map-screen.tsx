'use client';

import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { ArrowLeft, Check, ChevronDown, ChevronUp, Loader2, MapPin, Search, X } from 'lucide-react';
import { cn } from '@groundtruth/ui/lib/utils';
import { Button } from '@groundtruth/ui/components/button';
import { Slider } from '@groundtruth/ui/components/slider';
import { Map, MapControls, MapGeoJSON, MapMarker, MarkerContent, useMap } from '@groundtruth/ui/components/map';
import { Projection } from '@groundtruth/osm';
import { Icon3D } from '@/components/icon-3d';
import { PRESETS } from './presets';
import type { Spot } from './spot';

interface SearchResult {
  display_name: string;
  lat: string;
  lon: string;
}

/** Map taps move the spawn point. */
function ClickToPick({ onPick }: { onPick: (lat: number, lon: number) => void }) {
  const { map } = useMap();
  const pick = useEffectEvent(onPick);
  useEffect(() => {
    if (!map) return;
    const handler = (e: { lngLat: { lat: number; lng: number } }) => pick(e.lngLat.lat, e.lngLat.lng);
    map.on('click', handler);
    map.getCanvas().style.cursor = 'crosshair';
    return () => {
      map.off('click', handler);
    };
  }, [map]);
  return null;
}

/** Fly the map when the spot changes from outside the map (presets, search). */
function FlyTo({ spot, nonce }: { spot: Spot; nonce: number }) {
  const { map } = useMap();
  useEffect(() => {
    if (!map || nonce === 0) return;
    map.flyTo({ center: [spot.lon, spot.lat], zoom: 15, duration: 1600 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, nonce]);
  return null;
}

function areaSquare(spot: Spot, radius: number) {
  const b = new Projection({ lat: spot.lat, lon: spot.lon }).bounds(radius);
  return {
    type: 'Feature' as const,
    properties: {},
    geometry: {
      type: 'Polygon' as const,
      coordinates: [
        [
          [b.west, b.south],
          [b.east, b.south],
          [b.east, b.north],
          [b.west, b.north],
          [b.west, b.south],
        ],
      ],
    },
  };
}

/**
 * Full-screen map to choose where to play: search bar on top, the map in the middle (nothing
 * covering it), and a small sheet at the bottom with the pick and the confirm button.
 */
export function MapScreen({
  initial,
  radius: initialRadius,
  onDone,
  onCancel,
}: {
  initial: Spot;
  radius: number;
  onDone: (spot: Spot, radius: number) => void;
  onCancel: () => void;
}) {
  const [spot, setSpot] = useState<Spot>(initial);
  const [flyNonce, setFlyNonce] = useState(0);
  const [radius, setRadius] = useState(initialRadius);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const square = useMemo(() => areaSquare(spot, radius), [spot, radius]);

  const choose = (s: Spot) => {
    setSpot(s);
    setFlyNonce((n) => n + 1);
    setResults(null);
  };

  const search = async (e?: { preventDefault(): void }) => {
    e?.preventDefault();
    if (!query.trim()) return;
    // Hide the phone keyboard so the results are visible.
    (document.activeElement as HTMLElement | null)?.blur();
    setSearching(true);
    try {
      // Nominatim (OSM's geocoder): fine for occasional interactive searches (not search-as-you-type).
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(query)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      setResults(res.ok ? ((await res.json()) as SearchResult[]) : []);
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  return (
    <main className="dark relative h-dvh w-full overflow-hidden bg-zinc-950 text-zinc-100">
      <Map center={[spot.lon, spot.lat]} zoom={15} className="absolute inset-0">
        <ClickToPick onPick={(lat, lon) => setSpot({ lat, lon, name: 'Custom spot' })} />
        <FlyTo spot={spot} nonce={flyNonce} />
        <MapGeoJSON
          id="play-area"
          data={square}
          fillPaint={{ 'fill-color': '#f5b82e', 'fill-opacity': 0.08 }}
          linePaint={{ 'line-color': '#f5b82e', 'line-width': 1.5, 'line-dasharray': [2, 2] }}
        />
        <MapMarker longitude={spot.lon} latitude={spot.lat}>
          <MarkerContent>
            <div className="flex size-11 -translate-y-4 items-center justify-center rounded-full border-2 border-amber-400 bg-zinc-900/90 shadow-xl">
              <Icon3D name="car" className="size-8" />
            </div>
          </MarkerContent>
        </MapMarker>
        <MapControls position="bottom-right" className="bottom-28 sm:bottom-32" showZoom showLocate />
      </Map>

      {/* Top: back + search, presets under it. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col gap-2 bg-gradient-to-b from-zinc-950/80 to-transparent p-3 pb-6 sm:p-4">
        <div className="pointer-events-auto flex w-full max-w-xl items-center gap-2">
          <Button size="icon" variant="ghost" className="size-10 shrink-0 rounded-full border border-white/10 bg-zinc-900/90 shadow-lg" onClick={onCancel} aria-label="Back">
            <ArrowLeft />
          </Button>
          <form onSubmit={search} className="relative flex min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-3 size-4 text-zinc-400" />
            <input
              type="search"
              enterKeyHint="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search a city, street or landmark"
              className="h-10 w-full rounded-full border border-white/10 bg-zinc-900/90 pr-24 pl-9 text-sm shadow-lg outline-none placeholder:text-zinc-500 focus:border-amber-400/70 [&::-webkit-search-cancel-button]:hidden"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear"
                className="absolute right-[4.6rem] rounded-full p-1 text-zinc-400 hover:text-zinc-100"
                onClick={() => {
                  setQuery('');
                  setResults(null);
                }}
              >
                <X className="size-4" />
              </button>
            )}
            {/* A real button: phone keyboards don't always show an Enter / Go key. */}
            <button
              type="submit"
              disabled={!query.trim() || searching}
              className="absolute right-1 flex h-8 items-center gap-1 rounded-full bg-amber-400 px-3 text-xs font-bold text-zinc-950 uppercase disabled:opacity-50"
            >
              {searching ? <Loader2 className="size-3.5 animate-spin" /> : <Search className="size-3.5" />}
              Go
            </button>
          </form>
        </div>
        {results && (
          <ul className="pointer-events-auto max-h-[45dvh] w-full max-w-xl overflow-y-auto rounded-xl border border-white/10 bg-zinc-900/95 text-sm shadow-2xl backdrop-blur">
            {results.length === 0 && <li className="px-4 py-3 text-zinc-400">Nothing found. Try a city or street name.</li>}
            {results.map((r) => (
              <li key={`${r.lat},${r.lon}`}>
                <button
                  type="button"
                  className="flex w-full items-start gap-2 px-4 py-2.5 text-left hover:bg-white/5"
                  onClick={() => choose({ lat: Number(r.lat), lon: Number(r.lon), name: r.display_name.split(',')[0]! })}
                >
                  <MapPin className="mt-0.5 size-4 shrink-0 text-amber-400" />
                  <span className="line-clamp-2">{r.display_name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="pointer-events-auto -mx-3 flex gap-1.5 overflow-x-auto px-3 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
          {PRESETS.map((p) => (
            <button
              key={p.name}
              type="button"
              onClick={() => choose({ ...p })}
              className={cn(
                'shrink-0 rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap shadow backdrop-blur',
                p.name === spot.name ? 'border-amber-400 bg-amber-400 text-zinc-950' : 'border-white/10 bg-zinc-900/85 text-zinc-200',
              )}
            >
              {p.name}
            </button>
          ))}
        </div>
      </div>

      {/* Bottom sheet: the pick and confirm; settings fold away so the map stays visible. */}
      <div className="absolute inset-x-0 bottom-0 z-10 flex justify-center p-3 sm:p-4">
        <div className="w-full max-w-xl rounded-2xl border border-white/10 bg-zinc-900/92 p-3 shadow-2xl backdrop-blur">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{spot.name}</div>
              <div className="truncate text-xs text-zinc-400">
                <span className="hidden sm:inline">{spot.lat.toFixed(4)}, {spot.lon.toFixed(4)} · </span>Tap the map to move the start
              </div>
            </div>
            <Button size="icon" variant="ghost" onClick={() => setExpanded((v) => !v)} aria-label="View distance">
              {expanded ? <ChevronDown /> : <ChevronUp />}
            </Button>
            <Button className="bg-amber-400 font-bold text-zinc-950 hover:bg-amber-300" onClick={() => onDone(spot, radius)}>
              <Check /> Select
            </Button>
          </div>
          {expanded && (
            <div className="mt-3 flex flex-col gap-2 border-t border-white/10 pt-3">
              <div className="flex items-center justify-between text-sm">
                <span>View distance</span>
                <span className="font-mono text-zinc-400">{radius} m</span>
              </div>
              <Slider min={400} max={1200} step={50} value={[radius]} onValueChange={([v]) => setRadius(v ?? 700)} />
              <p className="text-xs text-zinc-400">
                The map keeps loading around you as you drive. Further looks better but needs a faster GPU.
              </p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
