'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  BatteryFull,
  ChevronLeft,
  Download,
  Heart,
  Images,
  MapPin,
  MessageCircle,
  Send,
  Signal,
  Trash2,
  Wifi,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@groundtruth/ui/lib/utils';
import { Projection, type LatLon, type World } from '@groundtruth/osm';
import { BASE } from '@/lib/site';
import { useGame, type TimeOfDay } from '../store';
import { characterInfo } from '../characters';
import { everyFrame, likesNow, snapPhoto, usePhone, type PhonePhoto } from '../phone/gallery';
import { commonsPhotos, type Photo } from './photos';

type App = 'home' | 'camera' | 'gallery' | 'feed' | 'about';

/** Clock on the phone: follows the game's time of day, then ticks along in real minutes. */
const BASE_MINUTES: Record<TimeOfDay, number> = {
  day: 13 * 60 + 5,
  dusk: 19 * 60 + 40,
  night: 23 * 60 + 10,
};

function useClock() {
  const time = useGame((s) => s.time);
  const [since, setSince] = useState({ time, at: Date.now() });
  const [now, setNow] = useState(Date.now());
  if (since.time !== time) setSince({ time, at: Date.now() });
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  const m = (BASE_MINUTES[time] + Math.floor((now - since.at) / 60000)) % (24 * 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** Home screen wallpaper: screenshots from the game itself (public/lobby), by time of day. */
const WALLPAPER: Record<TimeOfDay, string> = {
  day: `${BASE}/lobby/paris-saint-germain.jpg`,
  dusk: `${BASE}/lobby/westminster.jpg`,
  night: `${BASE}/lobby/shibuya.jpg`,
};

/**
 * How the phone sits on screen:
 * - 'framed': a portrait phone in the corner (desktop, tablets).
 * - 'full': fills the screen (phones held upright).
 * - 'wide': turned sideways and filling most of the screen (phones held landscape).
 * Inside, apps switch to a side-by-side layout when the screen is wide (@lg container query).
 */
type Fit = 'framed' | 'full' | 'wide';
const FULL = '(max-width: 640px) and (orientation: portrait)';
const WIDE = '(max-height: 520px) and (orientation: landscape)';
function useFit(): Fit {
  return useSyncExternalStore(
    (cb) => {
      const a = window.matchMedia(FULL);
      const b = window.matchMedia(WIDE);
      a.addEventListener('change', cb);
      b.addEventListener('change', cb);
      return () => {
        a.removeEventListener('change', cb);
        b.removeEventListener('change', cb);
      };
    },
    () =>
      window.matchMedia(FULL).matches
        ? 'full'
        : window.matchMedia(WIDE).matches
          ? 'wide'
          : 'framed',
    () => 'framed',
  );
}

const ago = (t: number, now: number) => {
  const s = Math.max(0, (now - t) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

/** The in-game phone (T): camera, gallery, a little photo feed, maps and info. */
export function Phone({ world, name }: { world: World; name: string }) {
  const open = useGame((s) => s.showPhone && !s.photoMode);
  const set = useGame((s) => s.set);
  const fit = useFit();
  const [app, setApp] = useState<App>('home');
  const [viewing, setViewing] = useState<string | null>(null);
  const load = usePhone((s) => s.load);
  const time = useGame((s) => s.time);
  const clock = useClock();

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!open) return null;

  const close = () => set({ showPhone: false });
  const home = () => {
    setApp('home');
    setViewing(null);
  };
  const openPhoto = (id: string) => {
    setViewing(id);
    setApp('gallery');
  };

  const framed = fit === 'framed';
  return (
    <div
      className={cn(
        'pointer-events-auto z-30 animate-in duration-300 fade-in-0 slide-in-from-bottom-12',
        fit === 'full' && 'fixed inset-0',
        fit === 'wide' && 'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2',
        framed && 'absolute right-6 bottom-6',
      )}
      // Keep the wheel on the phone (not the camera zoom behind it).
      onWheel={(e) => e.stopPropagation()}
    >
      <div
        className={cn(
          'relative bg-zinc-900',
          fit === 'full' && 'size-full',
          fit === 'wide' &&
            'h-[calc(100dvh-16px)] w-[min(calc(100vw-16px),calc((100dvh-16px)*19/9))] rounded-[1.9rem] border-4 border-zinc-700 p-1 shadow-[0_20px_60px_rgba(0,0,0,0.6)]',
          framed &&
            'h-[min(640px,88dvh)] w-[calc(min(640px,88dvh)*9/19)] rounded-[2.6rem] border-[5px] border-zinc-700 p-[5px] shadow-[0_30px_80px_rgba(0,0,0,0.6),inset_0_0_0_1px_rgba(255,255,255,0.08)]',
        )}
      >
        {framed && (
          <>
            {/* Side buttons */}
            <div className="absolute top-28 -left-[8px] h-10 w-[4px] rounded-l bg-zinc-600" />
            <div className="absolute top-40 -left-[8px] h-14 w-[4px] rounded-l bg-zinc-600" />
            <button
              type="button"
              aria-label="Lock phone"
              onClick={close}
              className="absolute top-32 -right-[8px] h-16 w-[4px] rounded-r bg-zinc-600 hover:bg-zinc-400"
            />
          </>
        )}
        <div
          className={cn(
            '@container relative flex size-full flex-col overflow-hidden bg-zinc-950 text-white',
            fit === 'full'
              ? 'pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
              : fit === 'wide'
                ? 'rounded-[1.5rem]'
                : 'rounded-[2.1rem]',
            app === 'camera' && 'bg-black',
          )}
        >
          {app === 'home' && (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element -- static export, local file */}
              <img
                src={WALLPAPER[time]}
                alt=""
                className="absolute inset-0 size-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-b from-black/50 via-black/10 to-black/60" />
            </>
          )}
          {/* Status bar */}
          <div className="relative z-20 flex h-9 shrink-0 items-center justify-between px-6 text-[12px] font-semibold @lg:h-7 @lg:px-8">
            <span className="tabular-nums">{clock}</span>
            {fit !== 'full' && (
              <div className="absolute top-2 left-1/2 h-[22px] w-[84px] -translate-x-1/2 rounded-full bg-black @lg:top-1.5 @lg:h-[18px]" />
            )}
            <span className="flex items-center gap-1">
              <Signal className="size-3.5" />
              <Wifi className="size-3.5" />
              <BatteryFull className="size-4" />
            </span>
          </div>

          <div className="relative min-h-0 flex-1">
            {app === 'home' && (
              <HomeScreen
                clock={clock}
                place={world.place.names.slice(-2).reverse().join(', ') || name}
                onOpen={(a) => {
                  if (a === 'maps') set({ showPhone: false, showMap: true });
                  else if (a === 'nearby') set({ showPhone: false, showPhotos: true });
                  else setApp(a);
                }}
              />
            )}
            {app === 'camera' && <CameraApp world={world} name={name} onOpenPhoto={openPhoto} />}
            {app === 'gallery' && (
              <GalleryApp
                viewing={viewing}
                setViewing={setViewing}
                onPosted={() => setApp('feed')}
              />
            )}
            {app === 'feed' && <FeedApp world={world} onOpenPhoto={openPhoto} />}
            {app === 'about' && <AboutApp world={world} name={name} />}
          </div>

          {/* Home indicator (+ a close button where there's no frame to hold one) */}
          <div className="relative z-20 flex h-7 shrink-0 items-center justify-center @lg:h-5">
            <button
              type="button"
              aria-label={app === 'home' ? 'Put the phone away' : 'Home'}
              onClick={app === 'home' ? close : home}
              className="group flex h-full w-40 items-center justify-center"
            >
              <span className="h-[5px] w-32 rounded-full bg-white/70 transition group-hover:bg-white" />
            </button>
            {!framed && (
              <button
                type="button"
                onClick={close}
                aria-label="Close phone"
                className="absolute right-3 flex size-6 items-center justify-center rounded-full bg-white/15 text-white"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
      {framed && (
        <button
          type="button"
          onClick={close}
          aria-label="Close phone"
          className="absolute -top-3 -left-3 flex size-7 items-center justify-center rounded-full border border-white/15 bg-zinc-900 text-zinc-300 shadow hover:text-white"
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}

// --- Home ---

type Launch = Exclude<App, 'home'> | 'maps' | 'nearby';

/** App icons: rendered by tools/brand/phone-icons.ts; About is the game's own icon. */
const APPS: { id: Launch; label: string; icon: string }[] = [
  { id: 'camera', label: 'Camera', icon: `${BASE}/phone/camera.png` },
  { id: 'gallery', label: 'Gallery', icon: `${BASE}/phone/gallery.png` },
  { id: 'feed', label: 'Feed', icon: `${BASE}/phone/feed.png` },
  { id: 'maps', label: 'Maps', icon: `${BASE}/phone/maps.png` },
  { id: 'nearby', label: 'Nearby', icon: `${BASE}/phone/nearby.png` },
  { id: 'about', label: 'About', icon: `${BASE}/icon-192.png` },
];

function HomeScreen({
  clock,
  place,
  onOpen,
}: {
  clock: string;
  place: string;
  onOpen: (a: Launch) => void;
}) {
  const date = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const street = useGame((s) => s.hud.street);
  return (
    <div className="relative flex size-full flex-col px-5 pt-4 pb-3 @lg:flex-row @lg:items-center @lg:gap-6 @lg:px-8 @lg:py-2">
      <div className="flex flex-col @lg:w-[42%] @lg:shrink-0">
        <div className="text-center drop-shadow-[0_2px_8px_rgba(0,0,0,0.5)] @lg:text-left">
          <div className="text-[13px] font-medium text-white/85">{date}</div>
          <div className="text-6xl leading-tight font-semibold tracking-tight tabular-nums @lg:text-5xl">
            {clock}
          </div>
        </div>
        <div className="mt-3 rounded-2xl bg-black/35 px-3 py-2 backdrop-blur-md @lg:mt-2">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-white/70 uppercase">
            <MapPin className="size-3" /> You are here
          </div>
          <div className="truncate text-sm font-semibold">{street || place}</div>
          <div className="truncate text-xs text-white/70">{place}</div>
        </div>
      </div>
      <div className="mt-auto grid grid-cols-3 gap-x-3 gap-y-4 pb-2 @lg:mt-0 @lg:flex-1 @lg:gap-y-3 @lg:pb-0">
        {APPS.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => onOpen(a.id)}
            className="group flex flex-col items-center gap-1"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- static export, local file */}
            <img
              src={a.icon}
              alt=""
              draggable={false}
              className="size-14 rounded-[1.1rem] object-cover shadow-lg ring-1 ring-white/15 transition group-hover:scale-105 group-active:scale-95 @lg:size-12 @lg:rounded-[0.95rem]"
            />
            <span className="text-[11px] font-medium drop-shadow">{a.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function AppHeader({
  title,
  left,
  right,
}: {
  title: ReactNode;
  left?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-white/10 px-3">
      <div className="flex w-8 justify-start">{left}</div>
      <div className="min-w-0 flex-1 truncate text-center text-[15px] font-semibold">{title}</div>
      <div className="flex w-8 justify-end">{right}</div>
    </div>
  );
}

// --- Camera ---

function useWhereAmI(world: World, name: string) {
  const street = useGame((s) => s.hud.street);
  return {
    street: street || name,
    place: world.place.names.slice(-2).reverse().join(', ') || name,
  };
}

function CameraApp({
  world,
  name,
  onOpenPhoto,
}: {
  world: World;
  name: string;
  onOpenPhoto: (id: string) => void;
}) {
  const preview = useRef<HTMLCanvasElement>(null);
  const add = usePhone((s) => s.add);
  const last = usePhone((s) => s.photos[0]);
  const where = useWhereAmI(world, name);
  const [flash, setFlash] = useState(0);
  const [busy, setBusy] = useState(false);

  // Live viewfinder: copy the game view into the phone, ~20 times a second.
  useEffect(() => {
    let lastDraw = 0;
    return everyFrame((src) => {
      const now = performance.now();
      const c = preview.current;
      if (!c || now - lastDraw < 50) return;
      lastDraw = now;
      // Fit the box (full width when upright; full height when the phone is sideways).
      const box = c.parentElement?.parentElement;
      const maxW = box?.clientWidth ?? c.clientWidth;
      const maxH = box?.clientHeight ?? maxW;
      let w = maxW;
      let h = Math.round((w * src.height) / src.width);
      if (h > maxH) {
        h = maxH;
        w = Math.round((h * src.width) / src.height);
      }
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      c.getContext('2d')?.drawImage(src, 0, 0, w, h);
    });
  }, []);

  const shoot = async () => {
    if (busy) return;
    setBusy(true);
    setFlash((f) => f + 1);
    const blob = await snapPhoto();
    if (blob) await add(blob, where);
    setBusy(false);
  };

  return (
    <div className="flex size-full flex-col bg-black @lg:flex-row">
      <div className="flex h-11 shrink-0 items-center justify-center text-[11px] font-semibold tracking-[0.2em] text-amber-300 uppercase @lg:hidden">
        Photo
      </div>
      <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center">
        <div className="relative">
          <canvas ref={preview} className="block" />
          {/* Rule-of-thirds grid */}
          <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
            {Array.from({ length: 9 }, (_, i) => (
              <div key={i} className="border-[0.5px] border-white/20" />
            ))}
          </div>
          {flash > 0 && (
            <div
              key={flash}
              className="pointer-events-none absolute inset-0 animate-out bg-white duration-300 fade-out-0 fill-mode-forwards"
            />
          )}
        </div>
        <div className="absolute bottom-3 left-0 w-full truncate px-4 text-center text-[11px] text-white/70">
          <MapPin className="mr-1 inline size-3" />
          {where.street}
        </div>
      </div>
      <div className="flex h-28 shrink-0 items-center justify-between px-8 @lg:h-auto @lg:w-24 @lg:flex-col-reverse @lg:py-4 @lg:px-0">
        <button
          type="button"
          aria-label="Open last photo"
          disabled={!last}
          onClick={() => last && onOpenPhoto(last.id)}
          className="size-11 overflow-hidden rounded-lg border border-white/30 bg-zinc-800"
        >
          {last && (
            // eslint-disable-next-line @next/next/no-img-element -- local object URL
            <img src={last.url} alt="" className="size-full object-cover" />
          )}
        </button>
        <button
          type="button"
          aria-label="Take photo"
          onClick={() => void shoot()}
          className="flex size-[68px] items-center justify-center rounded-full border-4 border-white transition active:scale-90"
        >
          <span
            className={cn(
              'size-[54px] rounded-full bg-white transition',
              busy && 'scale-90 bg-white/70',
            )}
          />
        </button>
        <div className="size-11" />
      </div>
    </div>
  );
}

// --- Gallery ---

function GalleryApp({
  viewing,
  setViewing,
  onPosted,
}: {
  viewing: string | null;
  setViewing: (id: string | null) => void;
  onPosted: () => void;
}) {
  const photos = usePhone((s) => s.photos);
  const p = viewing ? photos.find((x) => x.id === viewing) : undefined;
  if (p) return <PhotoView photo={p} onBack={() => setViewing(null)} onPosted={onPosted} />;
  return (
    <div className="flex size-full flex-col">
      <AppHeader
        title="Gallery"
        right={<span className="text-xs text-white/50">{photos.length}</span>}
      />
      {photos.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center text-sm text-white/60">
          <Images className="size-8" />
          No photos yet. Open the Camera and take one.
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-3 gap-0.5 overflow-y-auto @lg:grid-cols-5">
          {photos.map((x) => (
            <button
              key={x.id}
              type="button"
              onClick={() => setViewing(x.id)}
              className="aspect-square overflow-hidden"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- local object URL */}
              <img
                src={x.url}
                alt={x.street}
                className="size-full object-cover transition hover:opacity-80"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function PhotoView({
  photo,
  onBack,
  onPosted,
}: {
  photo: PhonePhoto;
  onBack: () => void;
  onPosted: () => void;
}) {
  const remove = usePhone((s) => s.remove);
  const post = usePhone((s) => s.post);
  const posted = usePhone((s) => s.posts.some((x) => x.photoId === photo.id));
  const [composing, setComposing] = useState(false);
  const [caption, setCaption] = useState(`📍 ${photo.street}`);

  const download = () => {
    const a = document.createElement('a');
    a.href = photo.url;
    a.download = `groundtruth-${new Date(photo.takenAt).toISOString().replace(/[:.]/g, '-')}.jpg`;
    a.click();
  };

  return (
    <div className="flex size-full flex-col bg-black">
      <AppHeader
        title={
          <span className="text-[13px]">
            {new Date(photo.takenAt).toLocaleString(undefined, {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </span>
        }
        left={
          <button type="button" aria-label="Back" onClick={onBack}>
            <ChevronLeft className="size-5" />
          </button>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col @lg:flex-row">
        <div className="flex min-h-0 flex-1 flex-col justify-center @lg:min-w-0">
          {/* eslint-disable-next-line @next/next/no-img-element -- local object URL */}
          <img
            src={photo.url}
            alt={photo.street}
            className="max-h-full w-full min-h-0 object-contain"
          />
          <div className="px-4 pt-3 text-xs text-white/70 @lg:hidden">
            <div className="truncate font-semibold text-white">{photo.street}</div>
            <div className="truncate">{photo.place}</div>
          </div>
        </div>
        <div className="flex shrink-0 flex-col @lg:w-60 @lg:justify-between @lg:border-l @lg:border-white/10">
          <div className="hidden px-4 pt-3 text-xs text-white/70 @lg:block">
            <div className="truncate font-semibold text-white">{photo.street}</div>
            <div className="truncate">{photo.place}</div>
          </div>
          {composing ? (
            <form
              className="flex shrink-0 flex-col gap-2 border-t border-white/10 p-3 @lg:border-t-0"
              onSubmit={(e) => {
                e.preventDefault();
                post(photo.id, caption.trim());
                onPosted();
              }}
            >
              <textarea
                autoFocus
                value={caption}
                onChange={(e) => setCaption(e.target.value.slice(0, 200))}
                rows={2}
                placeholder="Write a caption…"
                className="resize-none rounded-lg bg-zinc-900 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-amber-400"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setComposing(false)}
                  className="flex-1 rounded-lg bg-zinc-800 py-2 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 rounded-lg bg-gradient-to-r from-amber-400 to-rose-500 py-2 text-sm font-semibold"
                >
                  Share
                </button>
              </div>
            </form>
          ) : (
            <div className="flex h-16 shrink-0 items-center justify-around border-t border-white/10 @lg:border-t-0">
              <IconAction
                icon={Send}
                label={posted ? 'Posted' : 'Post'}
                onClick={() => setComposing(true)}
                disabled={posted}
              />
              <IconAction icon={Download} label="Save" onClick={download} />
              <IconAction
                icon={Trash2}
                label="Delete"
                onClick={() => {
                  void remove(photo.id);
                  onBack();
                }}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function IconAction({
  icon: I,
  label,
  onClick,
  disabled,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex flex-col items-center gap-0.5 text-[10px] text-white/80 hover:text-white disabled:opacity-40"
    >
      <I className="size-5" />
      {label}
    </button>
  );
}

// --- Feed ---

/** Stable pseudo-random number from a string (likes on nearby posts). */
const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

function FeedApp({ world, onOpenPhoto }: { world: World; onOpenPhoto: (id: string) => void }) {
  const [tab, setTab] = useState<'you' | 'nearby'>('you');
  const posts = usePhone((s) => s.posts);
  const photos = usePhone((s) => s.photos);
  const character = useGame((s) => s.character);
  const handle = characterInfo(character).name.toLowerCase();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 3000);
    return () => clearInterval(t);
  }, []);

  const mine = posts
    .map((p) => ({ post: p, photo: photos.find((x) => x.id === p.photoId) }))
    .filter((x): x is { post: typeof x.post; photo: PhonePhoto } => !!x.photo);
  const totalLikes = mine.reduce((n, x) => n + likesNow(x.post, now), 0);

  return (
    <div className="flex size-full flex-col @lg:flex-row">
      <div className="flex shrink-0 flex-col @lg:w-64 @lg:border-r @lg:border-white/10">
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/10 px-4">
          <span className="bg-gradient-to-r from-amber-300 via-rose-400 to-fuchsia-400 bg-clip-text text-xl font-black tracking-tight text-transparent italic">
            feed
          </span>
          <MessageCircle className="size-5 text-white/70" />
        </div>
        <div className="flex shrink-0 items-center gap-3 px-4 py-3">
          <Avatar name={handle} className="size-12 text-lg" />
          <div className="grid flex-1 grid-cols-3 text-center text-[11px] text-white/60">
            <Stat value={mine.length} label="posts" />
            <Stat value={12 + Math.floor(totalLikes / 4)} label="followers" />
            <Stat value={totalLikes} label="likes" />
          </div>
        </div>
        <div className="grid shrink-0 grid-cols-2 border-b border-white/10 text-xs font-semibold">
          {(['you', 'nearby'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={cn(
                'py-2',
                tab === t ? 'border-b-2 border-white text-white' : 'text-white/50',
              )}
            >
              {t === 'you' ? `@${handle}` : 'Around you'}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain @lg:[&>*]:mx-auto @lg:[&>*]:max-w-sm">
        {tab === 'you' ? (
          mine.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-8 py-12 text-center text-sm text-white/60">
              <Heart className="size-8" />
              Nothing posted yet. Take a photo, open it in the Gallery and tap Post.
            </div>
          ) : (
            mine.map(({ post, photo }) => (
              <PostCard
                key={post.photoId}
                user={handle}
                location={photo.street}
                image={photo.url}
                caption={post.caption}
                likes={likesNow(post, now)}
                when={ago(post.postedAt, now)}
                onImage={() => onOpenPhoto(photo.id)}
              />
            ))
          )
        ) : (
          <NearbyFeed world={world} />
        )}
      </div>
    </div>
  );
}

function NearbyFeed({ world }: { world: World }) {
  const proj = useMemo(() => new Projection(world.center), [world.center]);
  const liked = usePhone((s) => s.liked);
  const toggleLike = usePhone((s) => s.toggleLike);
  const [state, setState] = useState<{ at?: LatLon; photos?: Photo[]; error?: string }>({});

  useEffect(() => {
    const h = useGame.getState().hud;
    const at = proj.toLatLon(h.x, h.z);
    const ctrl = new AbortController();
    commonsPhotos(at, ctrl.signal)
      .then((photos) => setState({ at, photos }))
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted)
          setState({ at, error: e instanceof Error ? e.message : String(e) });
      });
    return () => ctrl.abort();
  }, [proj]);

  if (state.error)
    return <p className="p-4 text-sm text-rose-400">Couldn&apos;t load the feed: {state.error}</p>;
  if (!state.photos)
    return (
      <div className="flex flex-col gap-4 p-4">
        {[0, 1].map((i) => (
          <div key={i} className="aspect-square w-full animate-pulse rounded-lg bg-white/10" />
        ))}
      </div>
    );
  if (state.photos.length === 0)
    return (
      <p className="px-8 py-12 text-center text-sm text-white/60">
        Nobody has posted from around here yet.
      </p>
    );
  return (
    <>
      {state.photos.map((p) => {
        const author = p.credit.split(' · ')[0] || 'Wikimedia Commons';
        const isLiked = liked.includes(p.id);
        return (
          <PostCard
            key={p.id}
            user={author.toLowerCase().replace(/\s+/g, '_').slice(0, 24)}
            location={p.dist !== undefined ? `${p.title} · ${Math.round(p.dist)} m` : p.title}
            image={p.thumb}
            caption={p.title}
            likes={(hash(p.id) % 900) + 15 + (isLiked ? 1 : 0)}
            liked={isLiked}
            onLike={() => toggleLike(p.id)}
            credit={{ text: p.credit, href: p.page }}
          />
        );
      })}
      <p className="px-4 py-3 text-[10px] text-white/40">
        Real photos from Wikimedia Commons contributors (licences per post).
      </p>
    </>
  );
}

function PostCard({
  user,
  location,
  image,
  caption,
  likes,
  when,
  liked,
  onLike,
  onImage,
  credit,
}: {
  user: string;
  location: string;
  image: string;
  caption: string;
  likes: number;
  when?: string;
  liked?: boolean;
  onLike?: () => void;
  onImage?: () => void;
  credit?: { text: string; href: string };
}) {
  return (
    <article className="border-b border-white/10 pb-3">
      <div className="flex items-center gap-2 px-3 py-2">
        <Avatar name={user} className="size-8 text-xs" />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-[13px] font-semibold">{user}</div>
          <div className="truncate text-[11px] text-white/60">{location}</div>
        </div>
        {when && <span className="text-[11px] text-white/40">{when}</span>}
      </div>
      <button type="button" onClick={onImage} onDoubleClick={onLike} className="block w-full">
        {/* eslint-disable-next-line @next/next/no-img-element -- local / remote thumbnails */}
        <img
          src={image}
          alt={caption}
          loading="lazy"
          className="aspect-square w-full object-cover"
        />
      </button>
      <div className="flex items-center gap-3 px-3 pt-2">
        <button type="button" aria-label="Like" onClick={onLike} disabled={!onLike}>
          <Heart className={cn('size-5', liked && 'fill-rose-500 text-rose-500')} />
        </button>
        <MessageCircle className="size-5" />
        <Send className="size-5" />
      </div>
      <div className="px-3 pt-1 text-[12px] font-semibold tabular-nums">
        {likes.toLocaleString()} likes
      </div>
      {caption && (
        <div className="px-3 text-[12px] text-white/85">
          <span className="font-semibold">{user}</span> {caption}
        </div>
      )}
      {credit && (
        <a
          href={credit.href}
          target="_blank"
          rel="noreferrer"
          className="block truncate px-3 pt-0.5 text-[10px] text-white/40 hover:text-white/70"
        >
          {credit.text}
        </a>
      )}
    </article>
  );
}

function Avatar({ name, className }: { name: string; className?: string }) {
  const hue = hash(name) % 360;
  return (
    <span
      className={cn('flex shrink-0 items-center justify-center rounded-full p-[2px]', className)}
      style={{ background: 'linear-gradient(45deg,#fbbf24,#f43f5e,#c026d3)' }}
    >
      <span
        className="flex size-full items-center justify-center rounded-full border-2 border-zinc-950 font-bold uppercase"
        style={{ background: `hsl(${hue} 45% 35%)` }}
      >
        {name.charAt(0)}
      </span>
    </span>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div>
      <div className="text-[15px] font-semibold text-white tabular-nums">
        {value.toLocaleString()}
      </div>
      {label}
    </div>
  );
}

// --- About ---

function AboutApp({ world, name }: { world: World; name: string }) {
  const proj = useMemo(() => new Projection(world.center), [world.center]);
  const hud = useGame((s) => s.hud);
  const cash = useGame((s) => s.cash);
  const deliveries = useGame((s) => s.deliveries);
  const photoCount = usePhone((s) => s.photos.length);
  const at = proj.toLatLon(hud.x, hud.z);
  const place = world.place.names.slice().reverse().join(', ') || name;
  const osm = `https://www.openstreetmap.org/?mlat=${at.lat.toFixed(5)}&mlon=${at.lon.toFixed(5)}#map=18/${at.lat.toFixed(5)}/${at.lon.toFixed(5)}`;

  const rows: [string, ReactNode][] = [
    ['Street', hud.street || '—'],
    ['Place', place],
    ['Coordinates', `${at.lat.toFixed(5)}, ${at.lon.toFixed(5)}`],
    ['Traffic drives on', `the ${world.place.drivingSide}`],
    ['Cash', `$${cash.toLocaleString()}`],
    ['Deliveries', deliveries],
    ['Photos taken', photoCount],
  ];

  return (
    <div className="flex size-full flex-col">
      <AppHeader title="About" />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 @lg:[&>*]:mx-auto @lg:[&>*]:max-w-md">
        <div className="flex flex-col items-center gap-1 pb-4 text-center">
          <div className="flex size-16 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-300 to-amber-600 text-3xl font-black text-zinc-950 italic shadow-lg">
            G
          </div>
          <div className="mt-1 text-lg font-bold">Groundtruth</div>
          <p className="text-xs text-white/60">
            Drive any real city in your browser, built live from OpenStreetMap.
          </p>
        </div>
        <dl className="divide-y divide-white/10 rounded-xl bg-white/5 text-[13px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3 px-3 py-2">
              <dt className="shrink-0 text-white/60">{k}</dt>
              <dd className="min-w-0 truncate text-right">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-3 flex flex-col overflow-hidden rounded-xl bg-white/5 text-[13px]">
          <a
            href={osm}
            target="_blank"
            rel="noreferrer"
            className="px-3 py-2 text-sky-400 hover:bg-white/5"
          >
            View this spot on OpenStreetMap
          </a>
          <a
            href="https://github.com/satyamlohiya/groundtruth"
            target="_blank"
            rel="noreferrer"
            className="border-t border-white/10 px-3 py-2 text-sky-400 hover:bg-white/5"
          >
            Source code on GitHub
          </a>
        </div>
        <p className="mt-4 text-[10px] leading-relaxed text-white/40">
          Map data © OpenStreetMap contributors · OpenFreeMap · © OpenMapTiles · © CARTO. Feed
          photos from Wikimedia Commons contributors.
        </p>
      </div>
    </div>
  );
}
