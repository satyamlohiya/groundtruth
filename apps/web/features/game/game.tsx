'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Canvas, useFrame } from '@react-three/fiber';
import { Physics } from '@react-three/rapier';
import { PCFShadowMap } from 'three';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@groundtruth/ui/components/alert';
import { Progress } from '@groundtruth/ui/components/progress';
import { Spinner } from '@groundtruth/ui/components/spinner';
import { Icon3D } from '@/components/icon-3d';
import { Button } from '@groundtruth/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@groundtruth/ui/components/card';
import { chunkFromWorld, type Chunk, type Vec2, type World } from '@groundtruth/osm';
import { stopFacadeSampler } from './facade-colours';
import { AudioSync } from './audio-sync';
import { AdaptiveResolution } from './scene/adaptive-resolution';
import { FollowCamera } from './camera';
import { StreetLife } from './life/street-life';
import { ShaderWarmup } from './shader-warmup';
import { Interiors } from './interiors/interiors';
import { Police } from './entities/police';
import { PhotoMode } from './photo-mode';
import { RouteArrows } from './scene/route-arrows';
import { Weather } from './scene/weather';
import { MissionBeacon } from './entities/mission';
import { Pedestrians } from './entities/pedestrians';
import { Player } from './entities/player';
import { Traffic } from './entities/traffic';
import { Vehicle } from './entities/vehicle';
import { Helicopter } from './entities/helicopter';
import { Hud } from './hud/hud';
import { HudSync } from './hud-sync';
import { useInput, useIsTouch } from './input';
import { RotatePrompt } from './hud/rotate-prompt';
import { TouchControls } from './hud/touch-controls';
import { loadWorld } from './load-world';
import { runtime } from './runtime';
import { City } from './scene/city';
import { Environment } from './scene/environment';
import { loadSurfaceTextures } from './scene/textures';
import { loadFacades } from './scene/facades';
import { PostEffects } from './scene/post';
import { setupWorld } from './setup';
import { loadManifest, zonesFor } from './scene/landmarks';
import { WorldStreamer } from './streaming';
import { LandmarkStreamer } from './landmarks-stream';
import { useGame } from './store';

function readParams() {
  const p = new URLSearchParams(window.location.search);
  const lat = Number(p.get('lat') ?? 51.5126);
  const lon = Number(p.get('lon') ?? -0.1337);
  // View distance: how far around the player the map is kept loaded.
  const r = Math.min(1200, Math.max(300, Number(p.get('r') ?? 700)));
  const source: 'tiles' | 'osm' = p.get('source') === 'osm' ? 'osm' : 'tiles';
  return { lat, lon, r, name: p.get('name') ?? 'Somewhere', source };
}

export function Game() {
  const params = useMemo(() => readParams(), []);
  const status = useGame((s) => s.status);
  const world = useGame((s) => s.world);
  const [spawn, setSpawn] = useState<Vec2 | null>(null);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  useInput(canvas);
  const touch = useIsTouch();

  useEffect(() => {
    const ctrl = new AbortController();
    const set = useGame.getState().set;
    // Surface textures load alongside the map; materials switch over when they're ready.
    void loadSurfaceTextures();
    set({
      status: 'loading',
      world: undefined,
      chunks: [],
      detailCells: [],
      streaming: 0,
      mission: null,
      vehicles: [],
      mode: 'foot',
      vehicleId: null,
      paused: false,
    });
    const center = { lat: params.lat, lon: params.lon };
    let streamer: WorldStreamer | undefined;
    const ready = async (w: World, chunks: Chunk[]) => {
      // Landmark models (manifest is tiny and cached): nothing may spawn inside them.
      const zones = zonesFor(await loadManifest(), w.center);
      // Photo facade kits for this country, if there are any (falls back to procedural facades).
      void loadFacades(w.place.countryCode);
      if (ctrl.signal.aborted) return;
      const { player, facing, vehicles, heliPad } = setupWorld(w, zones);
      runtime.focus.set(player[0], 0, player[1]);
      runtime.startYaw = facing;
      for (const v of vehicles) useGame.getState().addVehicle(v);
      setSpawn(player);
      set({ world: w, chunks, heliPad, status: 'ready' });
    };
    const fail = (err: unknown) => {
      if (ctrl.signal.aborted) return;
      set({ status: 'error', error: err instanceof Error ? err.message : String(err) });
    };
    if (params.source === 'osm') {
      // Overpass: one fixed area (too slow to stream).
      loadWorld(
        center,
        params.r,
        'osm',
        (stage, loaded) => set({ progress: { stage, loaded } }),
        ctrl.signal,
      )
        .then((w) => ready(w, [chunkFromWorld(w)]))
        .catch(fail);
    } else {
      // Vector tiles: endless map, streamed around the player.
      set({ progress: { stage: 'Downloading map tiles', loaded: 0 } });
      streamer = new WorldStreamer(
        center,
        params.r,
        (w, chunks) => {
          if (useGame.getState().status === 'ready') set({ world: w, chunks });
        },
        (st) =>
          set(
            useGame.getState().status === 'ready'
              ? { streaming: st.loading }
              : {
                  progress: {
                    stage: `Downloading map tiles${st.retries ? ' (tile server is slow, retrying)' : ''}`,
                    loaded: 0,
                  },
                },
          ),
      );
      runtime.streamer = streamer;
      runtime.landmarks = new LandmarkStreamer(streamer.proj, (cells) =>
        set({ detailCells: cells }),
      );
      streamer
        .start()
        .then((w) => ready(w, streamer!.loadedChunks()))
        .catch(fail);
    }
    return () => {
      ctrl.abort();
      streamer?.dispose();
      stopFacadeSampler();
      runtime.landmarks?.dispose();
      runtime.streamer = null;
      runtime.landmarks = null;
    };
  }, [params]);

  return (
    <div className="game-root bg-black">
      {status === 'ready' && world && spawn && (
        <>
          <Canvas
            shadows={{ type: PCFShadowMap }}
            dpr={[1, 1.5]}
            // Far plane just past the fog: nothing beyond it is visible anyway.
            camera={{
              fov: 62,
              near: 0.3,
              far: Math.max(700, world.radius * 1.25),
              position: [spawn[0] - 8, 5, spawn[1]],
            }}
            gl={{ antialias: false, powerPreference: 'high-performance', stencil: false }}
            onCreated={(s) => {
              setCanvas(s.gl.domElement);
              // three.js's error check reads each new shader's info log, which makes the browser wait
              // for the compile synchronously (multi-second freezes when lots of content appears).
              s.gl.debug.checkShaderErrors = false;
            }}
          >
            <AdaptiveResolution />
            <Suspense fallback={null}>
              <Environment radius={world.radius} />
              <StreamTicker />
              <PostEffects />
              <PhysicsWorld>
                <World3D world={world} spawn={spawn} onPrompt={setPrompt} />
              </PhysicsWorld>
            </Suspense>
          </Canvas>
          {touch && <TouchControls prompt={prompt} />}
          <Hud world={world} prompt={prompt} name={params.name} />
        </>
      )}
      {status !== 'ready' && <LoadingScreen name={params.name} />}
      {touch && <RotatePrompt />}
    </div>
  );
}

function PhysicsWorld({ children }: { children: React.ReactNode }) {
  const paused = useGame((s) => s.paused);
  return (
    <Physics timeStep={1 / 60} interpolate paused={paused}>
      {children}
    </Physics>
  );
}

/** Tells the streamer where the player is, twice a second. */
function StreamTicker() {
  const last = useRef(0);
  useFrame(() => {
    const now = performance.now();
    if (now - last.current < 500) return;
    last.current = now;
    runtime.streamer?.update(runtime.focus.x, runtime.focus.z);
    if (useGame.getState().status === 'ready')
      runtime.landmarks?.update(runtime.focus.x, runtime.focus.z);
  });
  return null;
}

function World3D({
  world,
  spawn,
  onPrompt,
}: {
  world: World;
  spawn: Vec2;
  onPrompt: (p: string | null) => void;
}) {
  const vehicles = useGame((s) => s.vehicles);
  const chunks = useGame((s) => s.chunks);
  const heliPad = useGame((s) => s.heliPad);
  return (
    <>
      <City world={world} chunks={chunks} />
      <Player spawn={spawn} />
      {vehicles.map((v) => (
        <Vehicle key={v.id} spawn={v} />
      ))}
      {heliPad && <Helicopter pad={heliPad} />}
      <Traffic world={world} />
      <StreetLife world={world} />
      <Pedestrians world={world} />
      <MissionBeacon world={world} />
      <Police world={world} />
      <RouteArrows world={world} />
      <Weather />
      <AudioSync />
      <PhotoMode />
      <Interiors world={world} />
      <ShaderWarmup />
      <FollowCamera />
      <HudSync world={world} onPrompt={onPrompt} />
    </>
  );
}

function LoadingScreen({ name }: { name: string }) {
  const status = useGame((s) => s.status);
  const progress = useGame((s) => s.progress);
  const error = useGame((s) => s.error);
  return (
    <div className="dark flex h-full w-full items-center justify-center bg-[radial-gradient(ellipse_at_top,#27272a,#09090b)] p-4 text-foreground">
      <Card className="w-full max-w-md">
        <CardHeader className="flex-row items-center gap-3">
          <Icon3D name={status === 'error' ? 'traffic-light' : 'landmark'} className="size-12" />
          <div className="flex flex-col gap-1">
            <CardTitle>
              {status === 'error' ? 'Could not load this place' : `Building ${name}`}
            </CardTitle>
            <CardDescription>Real streets and buildings from OpenStreetMap</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {status === 'error' ? (
            <>
              <Alert variant="destructive">
                <AlertTriangle />
                <AlertTitle>Map data didn&apos;t arrive</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
              <div className="flex gap-2">
                <Button onClick={() => window.location.reload()}>Try again</Button>
                <Button variant="outline" asChild>
                  <Link href="/">Pick another place</Link>
                </Button>
              </div>
            </>
          ) : (
            <>
              <Progress />
              <div className="flex items-center justify-between text-sm text-muted-foreground">
                <span className="flex items-center gap-2">
                  <Spinner className="size-3.5" /> {progress.stage}
                </span>
                {progress.loaded > 0 && (
                  <span className="font-mono">{(progress.loaded / 1e6).toFixed(1)} MB</span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Usually a few seconds. The map keeps loading around you as you drive, and famous
                buildings get their real domes and colours a little later.
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
