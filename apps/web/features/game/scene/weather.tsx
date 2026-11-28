'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { BufferAttribute, BufferGeometry, LineBasicMaterial, ShaderMaterial, type LineSegments, type Mesh } from 'three';
import { groundY } from '../terrain';
import { onKeyPress } from '../input';
import { useGame } from '../store';

/** Eased weather amounts (0..1), shared with the environment and the audio. */
export const weatherMix = { rain: 0, fog: 0 };

const WEATHERS = ['clear', 'rain', 'fog'] as const;
const DROPS = 4000;
const BOX = { x: 70, y: 36, z: 70 };
const STREAK = 0.7;
const SPLASHES = 500;
const SPLASH_AREA = 26; // m square around the camera

/**
 * Raindrop impacts: small rings expanding and fading on the ground around the camera. One static
 * mesh of quads; the shader moves every quad to a new random spot each cycle (no CPU work per frame).
 */
function splashMesh() {
  const g = new BufferGeometry();
  const pos = new Float32Array(SPLASHES * 4 * 3);
  const seed = new Float32Array(SPLASHES * 4);
  const corners = [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5];
  const index: number[] = [];
  for (let i = 0; i < SPLASHES; i++) {
    const s = Math.random();
    for (let c = 0; c < 4; c++) {
      pos[(i * 4 + c) * 3] = corners[c * 2]!;
      pos[(i * 4 + c) * 3 + 2] = corners[c * 2 + 1]!;
      seed[i * 4 + c] = s;
    }
    const b = i * 4;
    index.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new BufferAttribute(seed, 1));
  g.setIndex(index);
  const m = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: { value: 0 }, uCam: { value: [0, 0, 0] }, uRain: { value: 0 } },
    vertexShader: `
attribute float aSeed;
uniform float uTime;
uniform vec3 uCam;
varying vec2 vLocal;
varying float vAge;
float h1(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  float t = uTime * (1.6 + aSeed * 0.8) + aSeed * 17.0;
  float cyc = floor(t);
  vAge = fract(t);
  vec2 r = vec2(h1(vec2(cyc, aSeed * 91.0)), h1(vec2(aSeed * 53.0, cyc + 7.0)));
  vec2 xz = uCam.xz + (r - 0.5) * ${SPLASH_AREA.toFixed(1)};
  float size = 0.05 + vAge * 0.26;
  vLocal = position.xz * 2.0;
  vec3 wp = vec3(xz.x + position.x * size, uCam.y + 0.05, xz.y + position.z * size);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`,
    fragmentShader: `
uniform float uRain;
varying vec2 vLocal;
varying float vAge;
void main() {
  float r = length(vLocal);
  float ring = smoothstep(0.22, 0.0, abs(r - 0.78)) * step(r, 1.0);
  float a = ring * (1.0 - vAge) * (1.0 - vAge) * uRain * 0.28;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vec3(0.82, 0.86, 0.9), a);
}`,
  });
  return { g, m };
}

/** Rain streaks recycled in a box around the camera; B cycles clear → rain → fog. */
export function Weather() {
  const lines = useRef<LineSegments>(null);
  const { geometry, material, seeds } = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(DROPS * 6), 3));
    const m = new LineBasicMaterial({ color: '#c8d0da', transparent: true, opacity: 0, depthWrite: false, fog: true });
    const seeds = new Float32Array(DROPS * 3);
    for (let i = 0; i < DROPS; i++) {
      seeds[i * 3] = Math.random() * BOX.x;
      seeds[i * 3 + 1] = Math.random() * BOX.y;
      seeds[i * 3 + 2] = Math.random() * BOX.z;
    }
    return { geometry: g, material: m, seeds };
  }, []);
  const splash = useMemo(() => splashMesh(), []);
  const splashRef = useRef<Mesh>(null);

  useEffect(
    () =>
      onKeyPress((code) => {
        if (code !== 'KeyB') return;
        const s = useGame.getState();
        if (s.paused || s.photoMode) return;
        s.set({ weather: WEATHERS[(WEATHERS.indexOf(s.weather) + 1) % WEATHERS.length]! });
      }),
    [],
  );

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
      splash.g.dispose();
      splash.m.dispose();
    },
    [geometry, material, splash],
  );

  const fall = useRef(0);
  useFrame(({ camera, clock }, rawDt) => {
    const mesh = lines.current;
    if (!mesh) return;
    const rain = weatherMix.rain;
    mesh.visible = rain > 0.02;
    if (splashRef.current) splashRef.current.visible = mesh.visible;
    if (!mesh.visible) return;
    const u = splash.m.uniforms;
    u.uTime!.value = clock.elapsedTime;
    u.uRain!.value = rain;
    u.uCam!.value = [camera.position.x, groundY(camera.position.x, camera.position.z), camera.position.z];
    material.opacity = 0.35 * rain;
    fall.current = (fall.current + Math.min(rawDt, 0.05) * 22) % BOX.y;
    const pos = geometry.getAttribute('position') as BufferAttribute;
    const arr = pos.array as Float32Array;
    const cx = camera.position.x - BOX.x / 2;
    const cy = camera.position.y - BOX.y / 2;
    const cz = camera.position.z - BOX.z / 2;
    // Drops sit on a fixed grid in world space (wrapped into the box), so moving the camera doesn't drag them.
    for (let i = 0; i < DROPS; i++) {
      const x = cx + ((((seeds[i * 3]! - cx) % BOX.x) + BOX.x) % BOX.x);
      const z = cz + ((((seeds[i * 3 + 2]! - cz) % BOX.z) + BOX.z) % BOX.z);
      const y = cy + ((((seeds[i * 3 + 1]! - fall.current - cy) % BOX.y) + BOX.y) % BOX.y);
      const o = i * 6;
      arr[o] = x;
      arr[o + 1] = y;
      arr[o + 2] = z;
      arr[o + 3] = x + 0.08;
      arr[o + 4] = y + STREAK;
      arr[o + 5] = z + 0.04;
    }
    pos.needsUpdate = true;
  });

  return (
    <>
      <lineSegments ref={lines} geometry={geometry} material={material} frustumCulled={false} renderOrder={5} />
      <mesh ref={splashRef} geometry={splash.g} material={splash.m} frustumCulled={false} renderOrder={1} visible={false} />
    </>
  );
}
