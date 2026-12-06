'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Physics } from '@react-three/rapier';
import { PCFShadowMap } from 'three';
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
import { Motorbike } from './entities/motorbike';
import { Hud } from './hud/hud';
import { LoadingScreen } from './hud/loading-screen';
import { assetProgress, onAssetProgress } from './load-progress';
import { preloadAssets } from './preload';
import { HudSync } from './hud-sync';
import { useInput, useIsTouch } from './input';
import { RotatePrompt } from './hud/rotate-prompt';
import { TouchControls } from './hud/touch-controls';
import { loadWorld } from './load-world';
import { runtime } from './runtime';
import { City } from './scene/city';
import { Environment } from './scene/environment';
import { loadFacades } from './scene/facades';
import { prepareBrands } from './brands';
import { PostEffects } from './scene/post';
import { setupWorld } from './setup';
import { loadManifest, zonesFor } from './scene/landmarks';
import { WorldStreamer } from './streaming';
import { LandmarkStreamer } from './landmarks-stream';
import { useGame } from './store';

function readParams(search: string) {
  const p = new URLSearchParams(search);
  const lat = Number(p.get('lat') ?? 51.5126);
  const lon = Number(p.get('lon') ?? -0.1337);
  // View distance: how far around the player the map is kept loaded.
  const r = Math.min(1200, Math.max(300, Number(p.get('r') ?? 700)));
  const source: 'tiles' | 'osm' = p.get('source') === 'osm' ? 'osm' : 'tiles';
  return { lat, lon, r, name: p.get('name') ?? 'Somewhere', source };
}

export function Game({ search }: { search: string }) {
  // Read once: a different place remounts the game (see play-client.tsx).
  const params = useMemo(() => readParams(search), []); // eslint-disable-line react-hooks/exhaustive-deps
  const status = useGame((s) => s.status);
  const world = useGame((s) => s.world);
  const [spawn, setSpawn] = useState<Vec2 | null>(null);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  useInput(canvas);
  const touch = useIsTouch();
  // Loading screen: stays over the canvas until the first frames have rendered with every model in.
  const [warm, setWarm] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const [gone, setGone] = useState(false);
  const [assets, setAssets] = useState(assetProgress);
  useEffect(() => onAssetProgress(() => setAssets(assetProgress())), []);
  const reveal = () => {
    setLeaving(true);
    setTimeout(() => setGone(true), 800);
  };

  useEffect(() => {
    const ctrl = new AbortController();
    const set = useGame.getState().set;
    // Models and textures load alongside the map; the game only appears once they're all in, so
    // the player, cars and props show up as their real models from the first frame.
    const assetsP = preloadAssets();
    set({
      status: 'loading',
      world: undefined,
      chunks: [],
      detailCells: [],
      streaming: 0,
      mission: null,
      vehicles: [],
      bikes: [],
      bikeId: null,
      mode: 'foot',
      vehicleId: null,
      paused: false,
    });
    const center = { lat: params.lat, lon: params.lon };
    let streamer: WorldStreamer | undefined;
    // Newest composed world while still loading (tiles keep arriving during the asset wait).
    let latest: { w: World; chunks: Chunk[] } | null = null;
    const ready = async (w: World, chunks: Chunk[]) => {
      // Landmark models (manifest is tiny and cached): nothing may spawn inside them.
      const zones = zonesFor(await loadManifest(), w.center);
      if (ctrl.signal.aborted) return;
      const { player, facing, vehicles, heliPad, bike } = setupWorld(w, zones);
      set({ progress: { stage: 'Loading cars, people and textures', loaded: 0, map: 1 } });
      // Photo facade kits for this country, if there are any (falls back to procedural facades),
      // and the chain-store brand index for shop signs (small, cached; generic signs if it fails).
      await Promise.all([assetsP, loadFacades(w.place.countryCode), prepareBrands(w.place.countryCode)]);
      if (ctrl.signal.aborted) return;
      runtime.focus.set(player[0], 0, player[1]);
      runtime.startYaw = facing;
      for (const v of vehicles) useGame.getState().addVehicle(v);
      if (bike) useGame.getState().addBike(bike);
      setSpawn(player);
      set({
        world: latest?.w ?? w,
        chunks: latest?.chunks ?? chunks,
        heliPad,
        status: 'ready',
        progress: { stage: 'Building the city', loaded: 0, map: 1 },
      });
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
        (stage, loaded) => set({ progress: { stage, loaded, map: Math.min(0.95, loaded / 8e6) } }),
        ctrl.signal,
      )
        .then((w) => ready(w, [chunkFromWorld(w)]))
        .catch(fail);
    } else {
      // Vector tiles: endless map, streamed around the player.
      set({ progress: { stage: 'Locating', loaded: 0, map: 0.05 } });
      // First-load tiles: the most seen pending at once is the total, so progress = finished share.
      let mostPending = 0;
      let mapDone = false;
      streamer = new WorldStreamer(
        center,
        params.r,
        (w, chunks) => {
          if (useGame.getState().status === 'ready') set({ world: w, chunks });
          else latest = { w, chunks };
        },
        (st) => {
          if (useGame.getState().status === 'ready') return set({ streaming: st.loading });
          if (mapDone) return;
          mostPending = Math.max(mostPending, st.loading);
          const done = mostPending - st.loading;
          set({
            progress: {
              stage: `Downloading map tiles${st.retries ? ' (tile server is slow, retrying)' : ''}`,
              loaded: 0,
              map: 0.15 + 0.8 * (mostPending ? done / mostPending : 0),
              detail: `${done} / ${mostPending} tiles`,
            },
          });
        },
      );
      runtime.streamer = streamer;
      runtime.landmarks = new LandmarkStreamer(streamer.proj, (cells) =>
        set({ detailCells: cells }),
      );
      streamer
        .start()
        .then((w) => {
          mapDone = true;
          return ready(w, streamer!.loadedChunks());
        })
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
              {!gone && <RevealGate onProgress={setWarm} onDone={reveal} />}
            </Suspense>
          </Canvas>
          {touch && <TouchControls prompt={prompt} />}
          <Hud world={world} prompt={prompt} name={params.name} />
        </>
      )}
      {!gone && (
        <BootScreen
          name={params.name}
          lat={params.lat}
          lon={params.lon}
          assets={assets}
          warm={warm}
          leaving={leaving}
        />
      )}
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
  const bikes = useGame((s) => s.bikes);
  return (
    <>
      <City world={world} chunks={chunks} />
      <Player spawn={spawn} />
      {vehicles.map((v) => (
        <Vehicle key={v.id} spawn={v} />
      ))}
      {heliPad && <Helicopter pad={heliPad} />}
      {bikes.map((b) => (
        <Motorbike key={b.id} spawn={b} />
      ))}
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

/**
 * Mounted inside the scene once everything is in: compiles every shader, lets a few frames render
 * (physics settles the cars, the camera finds the player), then lifts the loading screen.
 */
function RevealGate({ onProgress, onDone }: { onProgress: (f: number) => void; onDone: () => void }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const frames = useRef(-1);
  const FRAMES = 30;
  useEffect(() => {
    let alive = true;
    const start = () => {
      if (alive && frames.current < 0) frames.current = 0;
    };
    // Let React mount the world first; never wait more than 10 s on the compile.
    const id = setTimeout(() => {
      onProgress(0.2);
      void gl.compileAsync(scene, camera).catch(() => {}).finally(start);
    }, 100);
    const cap = setTimeout(start, 10000);
    return () => {
      alive = false;
      clearTimeout(id);
      clearTimeout(cap);
    };
  }, [gl, scene, camera, onProgress]);
  useFrame(() => {
    if (frames.current < 0 || frames.current > FRAMES) return;
    frames.current++;
    onProgress(0.6 + (0.4 * frames.current) / FRAMES);
    if (frames.current === FRAMES) onDone();
  });
  return null;
}

/** Overall progress: map 40 %, models and textures 40 %, building the scene (shaders) the last 20 %. */
function BootScreen({
  name,
  lat,
  lon,
  assets,
  warm,
  leaving,
}: {
  name: string;
  lat: number;
  lon: number;
  assets: ReturnType<typeof assetProgress>;
  warm: number;
  leaving: boolean;
}) {
  const status = useGame((s) => s.status);
  const progress = useGame((s) => s.progress);
  const error = useGame((s) => s.error);
  const map = progress.map ?? 0;
  const building = status === 'ready';
  const total = building ? 0.8 + 0.2 * warm : 0.4 * map + 0.4 * assets.fraction;
  const mb = (assets.bytes / 1e6).toFixed(1);
  const assetDetail = assets.files ? `${mb} MB · ${assets.done} / ${assets.files} files` : undefined;
  const stage = building ? (warm < 0.6 ? 'Compiling shaders' : 'Spawning traffic') : progress.stage;
  const detail = building
    ? undefined
    : map >= 1
      ? assetDetail
      : [progress.detail, progress.loaded > 0 ? `${(progress.loaded / 1e6).toFixed(1)} MB` : null, assetDetail]
          .filter(Boolean)
          .join('  ·  ');
  return (
    <LoadingScreen
      name={name}
      lat={lat}
      lon={lon}
      progress={total}
      stage={stage}
      detail={detail || undefined}
      error={status === 'error' ? error : undefined}
      leaving={leaving}
    />
  );
}
