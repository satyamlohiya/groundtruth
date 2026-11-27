'use client';

import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, MapPin, Search } from 'lucide-react';
import { badgeVariants } from '@groundtruth/ui/components/badge';
import { cn } from '@groundtruth/ui/lib/utils';
import { Button } from '@groundtruth/ui/components/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@groundtruth/ui/components/card';
import { Input } from '@groundtruth/ui/components/input';
import { Label } from '@groundtruth/ui/components/label';
import { Slider } from '@groundtruth/ui/components/slider';
import { Map, MapControls, MapGeoJSON, MapMarker, MarkerContent, useMap } from '@groundtruth/ui/components/map';
import { Projection } from '@groundtruth/osm';
import { Icon3D } from '@/components/icon-3d';
import { DESCRIPTION, NAME, TAGLINE } from '@/lib/site';
import { PRESETS } from './presets';

interface Spot {
  lat: number;
  lon: number;
  name: string;
}

interface SearchResult {
  display_name: string;
  lat: string;
  lon: string;
}

/** Map clicks move the spawn point. */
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

export function LocationPicker() {
  const router = useRouter();
  const [spot, setSpot] = useState<Spot>({ ...PRESETS[0]! });
  const [flyNonce, setFlyNonce] = useState(0);
  const [radius, setRadius] = useState(700);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const square = useMemo(() => areaSquare(spot, radius), [spot, radius]);

  const choose = (s: Spot) => {
    setSpot(s);
    setFlyNonce((n) => n + 1);
    setResults([]);
  };

  const search = async (e: { preventDefault(): void }) => {
    e.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    try {
      // Nominatim (OSM's geocoder): fine for occasional interactive searches.
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(query)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      setResults(res.ok ? ((await res.json()) as SearchResult[]) : []);
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const play = () => {
    const params = new URLSearchParams({
      lat: spot.lat.toFixed(6),
      lon: spot.lon.toFixed(6),
      r: String(radius),
      name: spot.name,
    });
    router.push(`/play/?${params}`);
  };

  return (
    <main className="relative h-dvh w-full overflow-hidden">
      <Map center={[spot.lon, spot.lat]} zoom={15} className="absolute inset-0">
        <ClickToPick onPick={(lat, lon) => setSpot({ lat, lon, name: 'Custom spot' })} />
        <FlyTo spot={spot} nonce={flyNonce} />
        <MapGeoJSON
          id="play-area"
          data={square}
          fillPaint={{ 'fill-color': '#a1a1aa', 'fill-opacity': 0.12 }}
          linePaint={{ 'line-color': '#d4d4d8', 'line-width': 1.5, 'line-dasharray': [2, 2] }}
        />
        <MapMarker longitude={spot.lon} latitude={spot.lat}>
          <MarkerContent>
            <div className="flex size-12 -translate-y-4 items-center justify-center rounded-full border border-white/20 bg-zinc-900/85 shadow-xl backdrop-blur">
              <Icon3D name="car" className="size-9" />
            </div>
          </MarkerContent>
        </MapMarker>
        <MapControls position="bottom-right" showZoom showLocate />
      </Map>

      <Card className="absolute top-4 left-4 z-10 w-[min(400px,calc(100vw-2rem))] gap-4 bg-background/90 shadow-2xl backdrop-blur">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-2xl font-extrabold tracking-tight">
            <Icon3D name="steering-wheel" className="size-9" /> {NAME}
          </CardTitle>
          <CardDescription>
            <span className="font-medium text-foreground">{TAGLINE}.</span> {DESCRIPTION}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form onSubmit={search} className="relative">
            <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search a city, street or landmark"
              className="pl-9"
            />
            {searching && <Loader2 className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin" />}
          </form>
          {results.length > 0 && (
            <ul className="-mt-2 flex flex-col overflow-hidden rounded-md border text-sm">
              {results.map((r) => (
                <li key={`${r.lat},${r.lon}`}>
                  <button
                    type="button"
                    className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-accent"
                    onClick={() => choose({ lat: Number(r.lat), lon: Number(r.lon), name: r.display_name.split(',')[0]! })}
                  >
                    <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <span className="line-clamp-2">{r.display_name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={() => choose({ ...p })}
                className={cn(badgeVariants({ variant: p.name === spot.name ? 'default' : 'secondary' }), 'cursor-pointer')}
              >
                {p.name}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <Label>View distance</Label>
              <span className="font-mono text-sm text-muted-foreground">{radius} m</span>
            </div>
            <Slider min={400} max={1200} step={50} value={[radius]} onValueChange={([v]) => setRadius(v ?? 700)} />
            <p className="text-xs text-muted-foreground">
              The map is endless: it keeps loading around you as you drive. Further view distance looks better but
              needs a faster GPU.
            </p>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-md border bg-muted/40 px-3 py-2 text-sm">
            <div className="min-w-0">
              <div className="truncate font-medium">{spot.name}</div>
              <div className="font-mono text-xs text-muted-foreground">
                {spot.lat.toFixed(4)}, {spot.lon.toFixed(4)}
              </div>
            </div>
            <span className="shrink-0 text-xs text-muted-foreground">Click the map to pick a start</span>
          </div>

          <Button size="lg" className="w-full text-base font-semibold" onClick={play}>
            <Icon3D name="steering-wheel" className="size-5" secondary="#52525b" primary="#18181b" /> Drive here
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
