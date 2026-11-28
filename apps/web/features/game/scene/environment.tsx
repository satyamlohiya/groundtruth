'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Environment as EnvMap, Lightformer, Sky } from '@react-three/drei';
import { Color, Fog, ShaderChunk, Vector3, type DirectionalLight, type HemisphereLight, type Mesh, type Object3D, type ShaderMaterial } from 'three';
import { runtime } from '../runtime';
import { useGame, type TimeOfDay } from '../store';
import { sharedUniforms } from './materials';
import { weatherMix } from './weather';

const tmpC = new Color();
const tmpV = new Vector3();
/** Seconds for one slow sweep of the sun (day and dusk): shadows turn while you play. */
const SUN_DRIFT_PERIOD = 600;
const SUN_DRIFT = 0.7; // radians either way (~40 degrees)

// Aerial perspective: on top of the linear fade that hides tiles streaming in at the edge, a soft
// exponential haze that builds with distance, so the skyline recedes into the air instead of
// staying razor sharp up to the fog wall. Patched once into three's shared fog chunk (every
// material, our onBeforeCompile ones included).
if (!ShaderChunk.fog_fragment.includes('aerial haze')) {
  ShaderChunk.fog_fragment = ShaderChunk.fog_fragment.replace(
    'float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );',
    `float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
		// aerial haze
		float hazeD = vFogDepth / ( fogFar * 0.5 );
		fogFactor = max( fogFactor, 0.42 * ( 1.0 - exp( - hazeD * hazeD ) ) );`,
  );
}

const SETTINGS: Record<
  TimeOfDay,
  { sun: [number, number, number]; sunColor: string; sunI: number; hemiSky: string; hemiGround: string; hemiI: number; fog: string; night: number; env: number; envSky: string; envHorizon: string }
> = {
  // Afternoon sun ~35 degrees up (long, readable shadows), strong against a cooler, dimmer sky fill.
  day: { sun: [150, 115, 95], sunColor: '#fff0d8', sunI: 2.8, hemiSky: '#c4dbff', hemiGround: '#8a7f6c', hemiI: 0.55, fog: '#c4d6e8', night: 0, env: 0.62, envSky: '#a9c8f0', envHorizon: '#e4ebf2' },
  dusk: { sun: [200, 28, -60], sunColor: '#ffa860', sunI: 2.6, hemiSky: '#f0b48a', hemiGround: '#4a3c3a', hemiI: 0.7, fog: '#d79c7a', night: 0.55, env: 0.55, envSky: '#8a7fa8', envHorizon: '#f2a873' },
  night: { sun: [-80, 120, 40], sunColor: '#aab4cc', sunI: 0.3, hemiSky: '#2c3240', hemiGround: '#1a1714', hemiI: 0.5, fog: '#0b1020', night: 1, env: 0.12, envSky: '#1a2240', envHorizon: '#3a3550' },
};

/** Sun (shadow camera follows the player), sky, fog and time of day. */
export function Environment({ radius }: { radius: number }) {
  const time = useGame((s) => s.time);
  const shadows = useGame((s) => s.shadows);
  const fast = useGame((s) => s.quality) === 'fast';
  const sun = useRef<DirectionalLight>(null);
  const skyRef = useRef<Object3D | null>(null);
  const hemi = useRef<HemisphereLight>(null);
  const scene = useThree((s) => s.scene);
  const cfg = SETTINGS[time];
  // What the lights show right now, eased towards the time of day's settings (no jumps on switching).
  const live = useMemo(
    () => ({
      sun: new Vector3(...SETTINGS[time].sun),
      sunColor: new Color(SETTINGS[time].sunColor),
      sunI: SETTINGS[time].sunI,
      hemiSky: new Color(SETTINGS[time].hemiSky),
      hemiGround: new Color(SETTINGS[time].hemiGround),
      hemiI: SETTINGS[time].hemiI,
      fog: new Color(SETTINGS[time].fog),
    }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    sharedUniforms.uNight.value = cfg.night;
  }, [cfg]);

  // Fog, sky and light blend between time of day and weather every frame (eased over ~2 s).
  const fog = useMemo(() => new Fog('#c9d8e6', 300, 900), []);
  const bg = useMemo(() => new Color(), []);
  useEffect(() => {
    scene.fog = fog;
    return () => {
      scene.fog = null;
      scene.background = null;
    };
  }, [scene, fog]);

  useEffect(() => {
    const l = sun.current;
    if (!l) return;
    // Fast: a smaller shadow map over a smaller area (same sharpness near the player, less to draw).
    const size = fast ? 1024 : 2048;
    const reach = fast ? 60 : 90;
    if (l.shadow.mapSize.x !== size) {
      l.shadow.mapSize.set(size, size);
      l.shadow.map?.dispose();
      l.shadow.map = null;
    }
    const c = l.shadow.camera;
    c.left = -reach;
    c.right = reach;
    c.top = reach;
    c.bottom = -reach;
    c.near = 1;
    c.far = 600;
    c.updateProjectionMatrix();
    l.shadow.bias = -0.0004;
    l.shadow.normalBias = 0.6;
  }, [fast]);

  useFrame(({ camera, clock }, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    // Ease the lights towards this time of day (~3 s), and let the sun drift slowly across the sky.
    const ease = 1 - Math.exp(-dt * 1.2);
    const drift = time === 'night' ? 0 : Math.sin((clock.elapsedTime / SUN_DRIFT_PERIOD) * Math.PI * 2) * SUN_DRIFT;
    tmpV.set(...cfg.sun).applyAxisAngle(new Vector3(0, 1, 0), drift);
    live.sun.lerp(tmpV, ease);
    live.sunColor.lerp(tmpC.set(cfg.sunColor), ease);
    live.sunI += (cfg.sunI - live.sunI) * ease;
    live.hemiSky.lerp(tmpC.set(cfg.hemiSky), ease);
    live.hemiGround.lerp(tmpC.set(cfg.hemiGround), ease);
    live.hemiI += (cfg.hemiI - live.hemiI) * ease;
    live.fog.lerp(tmpC.set(cfg.fog), ease);
    const weather = useGame.getState().weather;
    const k = 1 - Math.exp(-dt * 2);
    weatherMix.rain += ((weather === 'rain' ? 1 : 0) - weatherMix.rain) * k;
    weatherMix.fog += ((weather === 'fog' ? 1 : 0) - weatherMix.fog) * k;
    // Roads get wet quickly and dry slowly.
    const wetTarget = weather === 'rain' ? 1 : 0;
    sharedUniforms.uWet.value += (wetTarget - sharedUniforms.uWet.value) * (wetTarget > sharedUniforms.uWet.value ? k : k * 0.15);
    const { rain, fog: fogMix } = weatherMix;
    const overcast = Math.min(1, rain + fogMix);

    // Fog ends a bit inside the view distance so tiles streaming in at the edge are hidden.
    const far = Math.min(1100, Math.max(380, radius * 0.95));
    fog.color.copy(live.fog);
    tmpC.set(time === 'night' ? '#10141c' : '#8d949c');
    fog.color.lerp(tmpC, rain * 0.8);
    tmpC.set(time === 'night' ? '#1a1d22' : '#b9bdc2');
    fog.color.lerp(tmpC, fogMix * 0.9);
    fog.near = far * 0.35 * (1 - rain * 0.7) * (1 - fogMix) + 30 * fogMix;
    fog.far = far * (1 - rain * 0.45) * (1 - fogMix) + 180 * fogMix;
    if (time === 'night' || overcast > 0.5) scene.background = bg.copy(fog.color);
    else scene.background = null;
    if (skyRef.current) skyRef.current.visible = overcast < 0.5;

    const dim = 1 - rain * 0.65 - fogMix * 0.55;
    if (hemi.current) {
      hemi.current.intensity = live.hemiI * (1 + overcast * 0.6);
      hemi.current.color.copy(live.hemiSky);
      hemi.current.groundColor.copy(live.hemiGround);
    }
    scene.environmentIntensity = cfg.env * (1 - overcast * 0.35);

    skyRef.current?.position.copy(camera.position);
    // The sky's sun follows the light's.
    const skyMat = (skyRef.current as Mesh | null)?.material as ShaderMaterial | undefined;
    skyMat?.uniforms?.sunPosition?.value.copy(live.sun);
    const l = sun.current;
    if (!l) return;
    l.intensity = live.sunI * Math.max(0.15, dim);
    l.color.copy(live.sunColor);
    // Snap to a grid so shadows don't swim as you move.
    const fx = Math.round(runtime.focus.x / 4) * 4;
    const fz = Math.round(runtime.focus.z / 4) * 4;
    l.position.set(fx + live.sun.x, live.sun.y, fz + live.sun.z);
    l.target.position.set(fx, 0, fz);
    l.target.updateMatrixWorld();
  });

  return (
    <>
      {time !== 'night' && (
        <Sky
          // Flat ground layers don't write depth, so the sky must be drawn before them. It follows the
          // camera (see useFrame) and stays inside the far plane.
          ref={(sky) => {
            skyRef.current = sky;
            if (sky) sky.renderOrder = -100;
          }}
          distance={450}
          sunPosition={cfg.sun}
          turbidity={time === 'dusk' ? 9 : 4}
          rayleigh={time === 'dusk' ? 3 : 1.2}
          mieCoefficient={0.004}
        />
      )}
      {/* Image-based lighting from simple light panels (no HDR download): reflections on paint, glass, water. */}
      <EnvMap frames={1} resolution={128}>
        <color attach="background" args={[cfg.envSky]} />
        <Lightformer form="rect" intensity={cfg.env * 1.6} color={cfg.envSky} position={[0, 30, 0]} rotation-x={Math.PI / 2} scale={[200, 200, 1]} />
        <Lightformer form="rect" intensity={cfg.env * 1.2} color={cfg.envHorizon} position={[0, 4, -60]} scale={[200, 12, 1]} />
        <Lightformer form="rect" intensity={cfg.env * 1.2} color={cfg.envHorizon} position={[0, 4, 60]} rotation-y={Math.PI} scale={[200, 12, 1]} />
        <Lightformer form="rect" intensity={cfg.env * 0.8} color={cfg.envHorizon} position={[60, 4, 0]} rotation-y={-Math.PI / 2} scale={[200, 12, 1]} />
        <Lightformer form="rect" intensity={cfg.env * 0.8} color={cfg.envHorizon} position={[-60, 4, 0]} rotation-y={Math.PI / 2} scale={[200, 12, 1]} />
        <Lightformer form="rect" intensity={0.15} color="#3a3a3a" position={[0, -10, 0]} rotation-x={-Math.PI / 2} scale={[200, 200, 1]} />
      </EnvMap>
      {/* Colours and intensities are driven every frame (eased), see useFrame. */}
      <hemisphereLight ref={hemi} />
      <directionalLight ref={sun} castShadow={shadows} />
    </>
  );
}
