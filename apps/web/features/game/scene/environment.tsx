'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Environment as EnvMap, Lightformer, Sky } from '@react-three/drei';
import { Color, Fog, type DirectionalLight, type HemisphereLight, type Object3D } from 'three';
import { runtime } from '../runtime';
import { useGame, type TimeOfDay } from '../store';
import { sharedUniforms } from './materials';
import { weatherMix } from './weather';

const tmpC = new Color();

const SETTINGS: Record<
  TimeOfDay,
  { sun: [number, number, number]; sunColor: string; sunI: number; hemiSky: string; hemiGround: string; hemiI: number; fog: string; night: number; env: number; envSky: string; envHorizon: string }
> = {
  day: { sun: [120, 160, 60], sunColor: '#fff4e0', sunI: 1.9, hemiSky: '#cfe3ff', hemiGround: '#7d7462', hemiI: 0.35, fog: '#c9d8e6', night: 0, env: 0.55, envSky: '#bcd4f0', envHorizon: '#e9eef2' },
  dusk: { sun: [200, 28, -60], sunColor: '#ffb070', sunI: 1.6, hemiSky: '#f0b48a', hemiGround: '#4a3c3a', hemiI: 0.7, fog: '#d79c7a', night: 0.55, env: 0.55, envSky: '#8a7fa8', envHorizon: '#f2a873' },
  night: { sun: [-80, 120, 40], sunColor: '#8fa6ff', sunI: 0.25, hemiSky: '#1d2747', hemiGround: '#0b0b10', hemiI: 0.35, fog: '#0b1020', night: 1, env: 0.12, envSky: '#1a2240', envHorizon: '#3a3550' },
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

  useFrame(({ camera }, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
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
    fog.color.set(cfg.fog);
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
    if (hemi.current) hemi.current.intensity = cfg.hemiI * (1 + overcast * 0.6);
    scene.environmentIntensity = cfg.env * (1 - overcast * 0.35);

    skyRef.current?.position.copy(camera.position);
    const l = sun.current;
    if (!l) return;
    l.intensity = cfg.sunI * Math.max(0.15, dim);
    // Snap to a grid so shadows don't swim as you move.
    const fx = Math.round(runtime.focus.x / 4) * 4;
    const fz = Math.round(runtime.focus.z / 4) * 4;
    l.position.set(fx + cfg.sun[0], cfg.sun[1], fz + cfg.sun[2]);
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
      <hemisphereLight ref={hemi} color={cfg.hemiSky} groundColor={cfg.hemiGround} intensity={cfg.hemiI} />
      <directionalLight ref={sun} color={cfg.sunColor} intensity={cfg.sunI} castShadow={shadows} />
    </>
  );
}
