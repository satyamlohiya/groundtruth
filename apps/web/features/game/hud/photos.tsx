'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, ImageOff, RefreshCw } from 'lucide-react';
import { Button } from '@groundtruth/ui/components/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@groundtruth/ui/components/sheet';
import { Skeleton } from '@groundtruth/ui/components/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@groundtruth/ui/components/tabs';
import { Projection, type LatLon, type World } from '@groundtruth/osm';
import { Icon3D } from '@/components/icon-3d';
import { useGame } from '../store';

export interface Photo {
  id: string;
  title: string;
  thumb: string;
  page: string;
  credit: string;
  /** Metres from where you are. */
  dist?: number;
}

const strip = (html: string) => html.replace(/<[^>]*>/g, '').trim();

/** Photos taken near a point, from Wikimedia Commons (free, no key; CORS via origin=*). */
export async function commonsPhotos(at: LatLon, signal: AbortSignal): Promise<Photo[]> {
  const url =
    'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*' +
    `&generator=geosearch&ggscoord=${at.lat.toFixed(6)}|${at.lon.toFixed(6)}&ggsradius=400&ggslimit=30&ggsnamespace=6` +
    '&prop=imageinfo|coordinates&iiprop=url|extmetadata&iiurlwidth=480';
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Wikimedia ${res.status}`);
  const j = (await res.json()) as {
    query?: {
      pages?: Record<
        string,
        {
          pageid: number;
          title: string;
          coordinates?: { lat: number; lon: number }[];
          imageinfo?: {
            thumburl?: string;
            descriptionurl?: string;
            extmetadata?: Record<string, { value: string }>;
          }[];
        }
      >;
    };
  };
  const pages = Object.values(j.query?.pages ?? {});
  return pages
    .map((p): Photo | null => {
      const ii = p.imageinfo?.[0];
      if (!ii?.thumburl || !/\.(jpe?g|png|webp)$/i.test(p.title)) return null;
      const meta = ii.extmetadata ?? {};
      const artist = strip(meta.Artist?.value ?? '');
      const licence = strip(meta.LicenseShortName?.value ?? '');
      const c = p.coordinates?.[0];
      return {
        id: String(p.pageid),
        title: strip(
          meta.ObjectName?.value ?? p.title.replace(/^File:/, '').replace(/\.[a-z]+$/i, ''),
        ),
        thumb: ii.thumburl,
        page: ii.descriptionurl ?? `https://commons.wikimedia.org/?curid=${p.pageid}`,
        credit: [artist, licence].filter(Boolean).join(' · ') || 'Wikimedia Commons',
        dist: c ? haversine(at, { lat: c.lat, lon: c.lon }) : undefined,
      };
    })
    .filter((x): x is Photo => x !== null)
    .sort((a, b) => (a.dist ?? 1e9) - (b.dist ?? 1e9));
}

/** Street-level images from Mapillary, only if a (free) client token is configured. */
const MAPILLARY_TOKEN = process.env.NEXT_PUBLIC_MAPILLARY_TOKEN;
async function mapillaryPhotos(at: LatLon, signal: AbortSignal): Promise<Photo[]> {
  if (!MAPILLARY_TOKEN) return [];
  const d = 0.0015;
  const bbox = [at.lon - d, at.lat - d, at.lon + d, at.lat + d].map((n) => n.toFixed(6)).join(',');
  const url = `https://graph.mapillary.com/images?fields=id,thumb_1024_url,captured_at,creator,computed_geometry&bbox=${bbox}&limit=24&access_token=${MAPILLARY_TOKEN}`;
  const res = await fetch(url, { signal });
  if (!res.ok) return [];
  const j = (await res.json()) as {
    data?: {
      id: string;
      thumb_1024_url?: string;
      captured_at?: number;
      creator?: { username?: string };
      computed_geometry?: { coordinates: [number, number] };
    }[];
  };
  return (j.data ?? [])
    .filter((x) => x.thumb_1024_url)
    .map((x) => ({
      id: x.id,
      title: x.captured_at ? new Date(x.captured_at).toLocaleDateString() : 'Street view',
      thumb: x.thumb_1024_url!,
      page: `https://www.mapillary.com/app/?pKey=${x.id}`,
      credit: `${x.creator?.username ?? 'Mapillary'} · CC BY-SA`,
      dist: x.computed_geometry
        ? haversine(at, {
            lon: x.computed_geometry.coordinates[0],
            lat: x.computed_geometry.coordinates[1],
          })
        : undefined,
    }))
    .sort((a, b) => (a.dist ?? 1e9) - (b.dist ?? 1e9));
}

function haversine(a: LatLon, b: LatLon): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Side sheet with real photos of where you are (toggle: the camera button, or I). */
export function NearbyPhotos({ world }: { world: World }) {
  const open = useGame((s) => s.showPhotos);
  const set = useGame((s) => s.set);
  const proj = useMemo(() => new Projection(world.center), [world.center]);
  // Bumped by the refresh button; each fetch is tagged so stale results show as loading.
  const [nonce, setNonce] = useState(0);
  const gen = useRef(0);
  const [result, setResult] = useState<{
    gen: number;
    at: LatLon;
    error?: string;
    commons: Photo[];
    street: Photo[];
  } | null>(null);

  // Look up photos around the player whenever the sheet opens (or refresh is pressed).
  useEffect(() => {
    if (!open) return;
    const h = useGame.getState().hud;
    const at = proj.toLatLon(h.x, h.z);
    const mine = ++gen.current;
    const ctrl = new AbortController();
    Promise.all([commonsPhotos(at, ctrl.signal), mapillaryPhotos(at, ctrl.signal).catch(() => [])])
      .then(([commons, street]) => setResult({ gen: mine, at, commons, street }))
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted)
          setResult({
            gen: mine,
            at,
            error: e instanceof Error ? e.message : String(e),
            commons: [],
            street: [],
          });
      });
    return () => ctrl.abort();
  }, [open, nonce, proj]);

  const loading = !result || result.gen !== gen.current;
  const state = {
    loading,
    error: result?.error,
    commons: result?.commons ?? [],
    street: result?.street ?? [],
  };
  const at = result?.at;
  const refresh = () => setNonce((n) => n + 1);

  const streetViewUrl = at
    ? `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${at.lat.toFixed(6)},${at.lon.toFixed(6)}`
    : '#';
  const street = useGame((s) => s.hud.street);

  return (
    <Sheet open={open} onOpenChange={(o) => set({ showPhotos: o })}>
      <SheetContent
        side="right"
        className="pointer-events-auto flex w-full flex-col gap-0 p-0 sm:max-w-md"
      >
        <SheetHeader className="flex-row items-center gap-3 border-b p-4">
          <Icon3D name="location" className="size-10" />
          <div className="min-w-0">
            <SheetTitle className="truncate">{street || 'Around you'}</SheetTitle>
            <SheetDescription>Real photos taken near this spot</SheetDescription>
          </div>
        </SheetHeader>
        <div className="flex items-center gap-2 border-b p-3">
          <Button asChild variant="outline" size="sm" className="flex-1">
            <a href={streetViewUrl} target="_blank" rel="noreferrer">
              <ExternalLink /> Open in Google Street View
            </a>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={refresh}
            aria-label="Refresh for current position"
          >
            <RefreshCw />
          </Button>
        </div>
        <Tabs defaultValue="photos" className="flex min-h-0 flex-1 flex-col gap-0">
          <TabsList className="mx-3 mt-3 shrink-0 self-start">
            <TabsTrigger value="photos">Photos ({state.commons.length})</TabsTrigger>
            <TabsTrigger value="street">Street level ({state.street.length})</TabsTrigger>
          </TabsList>
          <TabsContent value="photos" className="min-h-0 flex-1 overflow-y-auto p-3">
            <PhotoGrid
              loading={state.loading}
              error={state.error}
              photos={state.commons}
              empty="No photos within 400 m. Try a landmark or a busier street."
            />
          </TabsContent>
          <TabsContent value="street" className="min-h-0 flex-1 overflow-y-auto p-3">
            {MAPILLARY_TOKEN ? (
              <PhotoGrid
                loading={state.loading}
                photos={state.street}
                empty="No street-level images here yet."
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                Street-level images come from Mapillary (free). Add{' '}
                <code className="font-mono">NEXT_PUBLIC_MAPILLARY_TOKEN</code> to{' '}
                <code className="font-mono">apps/web/.env.local</code> to show them here. Meanwhile,
                Google Street View opens with the button above.
              </p>
            )}
          </TabsContent>
        </Tabs>
        <p className="border-t p-3 text-[11px] text-muted-foreground">
          Photos: Wikimedia Commons contributors (licences shown per photo)
          {MAPILLARY_TOKEN ? ' · Mapillary' : ''}.
        </p>
      </SheetContent>
    </Sheet>
  );
}

function PhotoGrid({
  loading,
  error,
  photos,
  empty,
}: {
  loading: boolean;
  error?: string;
  photos: Photo[];
  empty: string;
}) {
  if (loading)
    return (
      <div className="grid grid-cols-2 gap-2">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="aspect-[4/3] w-full" />
        ))}
      </div>
    );
  if (error) return <p className="text-sm text-destructive">Couldn&apos;t load photos: {error}</p>;
  if (photos.length === 0)
    return (
      <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
        <ImageOff className="size-6" /> {empty}
      </div>
    );
  return (
    <div className="grid grid-cols-2 gap-2">
      {photos.map((p) => (
        <a
          key={p.id}
          href={p.page}
          target="_blank"
          rel="noreferrer"
          className="group overflow-hidden rounded-lg border bg-muted/30"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- remote thumbnails, static export */}
          <img
            src={p.thumb}
            alt={p.title}
            loading="lazy"
            className="aspect-[4/3] w-full object-cover transition-transform group-hover:scale-105"
          />
          <div className="p-2">
            <div className="truncate text-xs font-medium">{p.title}</div>
            <div className="truncate text-[10px] text-muted-foreground">
              {p.dist !== undefined ? `${Math.round(p.dist)} m · ` : ''}
              {p.credit}
            </div>
          </div>
        </a>
      ))}
    </div>
  );
}
