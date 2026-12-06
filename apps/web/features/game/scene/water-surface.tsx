'use client';

import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import {
  Color,
  DataTexture,
  Frustum,
  HalfFloatType,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  MeshStandardMaterial,
  NoColorSpace,
  PerspectiveCamera,
  Plane,
  RepeatWrapping,
  Sphere,
  TextureLoader,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type BufferGeometry,
  type IUniform,
  type Mesh,
  type Object3D,
  type Texture,
} from 'three';
import { BASE } from '@/lib/site';
import { useGame } from '../store';

/**
 * Rivers, lakes and the sea.
 *
 * - Ripples: a tiling photo-derived water normal map (three.js examples, MIT) sampled at three
 *   scales drifting in different directions, flattened with distance so it doesn't shimmer.
 * - Reflections: the city is rendered a second time from a camera mirrored under the water plane
 *   nearest the player (a planar reflection, lower resolution), then sampled with the ripples
 *   distorting it. Weighted by Fresnel: you see into the water looking down, the mirrored
 *   buildings and sky at grazing angles. Falls back to the sky (IBL) when no water is in view.
 * - Body colour: dark green-teal, with large slow patches so big water isn't a flat colour.
 */

export const waterUniforms: {
  uTime: IUniform<number>;
  uWaterNormal: IUniform<Texture>;
  uReflection: IUniform<Texture | null>;
  uReflectMatrix: IUniform<Matrix4>;
  uReflect: IUniform<number>;
} = {
  uTime: { value: 0 },
  uWaterNormal: { value: flatNormal() },
  uReflection: { value: null },
  uReflectMatrix: { value: new Matrix4() },
  uReflect: { value: 0 },
};

function flatNormal() {
  const t = new DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
}

let normalRequested = false;
function loadWaterNormal() {
  if (normalRequested || typeof window === 'undefined') return;
  normalRequested = true;
  new TextureLoader().load(`${BASE}/textures/water_n.jpg`, (t) => {
    t.wrapS = t.wrapT = RepeatWrapping;
    t.colorSpace = NoColorSpace;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.anisotropy = 8;
    t.needsUpdate = true;
    waterUniforms.uWaterNormal.value = t;
  });
}

const WATER_GLSL = /* glsl */ `
varying vec3 vWorldPos;
uniform float uTime;
uniform sampler2D uWaterNormal;
uniform sampler2D uReflection;
uniform mat4 uReflectMatrix;
uniform float uReflect;
float wHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float wNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(wHash(i), wHash(i + vec2(1, 0)), u.x), mix(wHash(i + vec2(0, 1)), wHash(i + vec2(1, 1)), u.x), u.y);
}
// Normal map texel -> world-space slope (x east, z south).
vec2 wSlope(vec2 uv) { vec3 n = texture2D(uWaterNormal, uv).rgb * 2.0 - 1.0; return vec2(n.x, -n.y) / max(n.z, 0.3); }
vec3 wNormal;
float wDist;
`;

/** Water material: standard PBR (sun highlight + shadows + fog) with the ripples and reflection injected. */
export function createWaterMaterial() {
  loadWaterNormal();
  const m = new MeshStandardMaterial({ color: '#1b3a3f', roughness: 0.04, metalness: 0, depthWrite: false });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, waterUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${WATER_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec2 p = vWorldPos.xz;
  // Slow, large patches (wind over the surface, depth, silt) so wide water isn't one flat colour.
  float patches = wNoise(p * 0.012 + uTime * 0.004) * 0.6 + wNoise(p * 0.045 - uTime * 0.01) * 0.4;
  diffuseColor.rgb *= 0.8 + patches * 0.4;
}`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec2 p = vWorldPos.xz;
  float t = uTime;
  wDist = length(cameraPosition - vWorldPos);
  // Three scales drifting different ways: long swell, mid ripples, fine wind chop.
  vec2 s = wSlope(p / 38.0 + t * vec2(0.010, 0.006)) * 0.55
         + wSlope(p / 13.0 + t * vec2(-0.016, 0.021)) * 0.40
         + wSlope(p / 4.2 + t * vec2(0.034, -0.027)) * 0.18;
  // Flatter with distance (and at grazing angles the fine detail is below a pixel anyway).
  s *= mix(0.32, 0.12, smoothstep(15.0, 320.0, wDist));
  wNormal = normalize(vec3(-s.x, 1.0, -s.y));
  normal = normalize((viewMatrix * vec4(wNormal, 0.0)).xyz);
}`,
      )
      .replace(
        '#include <aomap_fragment>',
        `{
  // Planar reflection replaces the sky-only environment reflection, with a proper water Fresnel.
  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndv = clamp(dot(wNormal, V), 0.0, 1.0);
  float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  if (uReflect > 0.001) {
    vec4 rc = uReflectMatrix * vec4(vWorldPos, 1.0);
    vec2 ruv = rc.xy / rc.w + wNormal.xz * (0.06 / (1.0 + wDist * 0.012));
    vec3 refl = texture2D(uReflection, clamp(ruv, 0.001, 0.999)).rgb;
    // Mirror slightly darker than the scene (the water absorbs some), and fade out at the screen edges.
    float edge = smoothstep(0.0, 0.04, ruv.x) * smoothstep(1.0, 0.96, ruv.x) * smoothstep(0.0, 0.04, ruv.y) * smoothstep(1.0, 0.96, ruv.y);
    reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, refl * fres * 0.92, uReflect * edge);
  }
  // Light that enters the water mostly doesn't come back out: body colour fades as the mirror takes over.
  reflectedLight.indirectDiffuse *= 1.0 - fres;
  reflectedLight.directDiffuse *= 1.0 - fres;
}
#include <aomap_fragment>`,
      );
  };
  m.customProgramCacheKey = () => 'water-v2';
  return m;
}

/** Water meshes in the scene (registered by the city), for the reflection pass. */
const waterMeshes = new Set<Mesh>();

/** Ref callback for a water mesh: adds it to the reflection pass while mounted. */
export function trackWater(mesh: Mesh | null) {
  if (!mesh) return;
  waterMeshes.add(mesh);
  return () => {
    waterMeshes.delete(mesh);
  };
}

/** A few hundred surface points per water geometry, to find the water level near the camera. */
const samples = new WeakMap<BufferGeometry, Float32Array>();
function samplesOf(g: BufferGeometry): Float32Array {
  let s = samples.get(g);
  if (s) return s;
  const pos = g.getAttribute('position');
  const step = Math.max(1, Math.floor(pos.count / 400));
  const out: number[] = [];
  for (let i = 0; i < pos.count; i += step) out.push(pos.getX(i), pos.getY(i), pos.getZ(i));
  s = new Float32Array(out);
  samples.set(g, s);
  return s;
}

/**
 * The reflection only draws what reads in a rippled mirror: buildings, terrain, roads, bridges,
 * sky (anything over REFLECT_RADIUS m across), the lights, and whatever sits under a group with
 * `userData.reflect` (trees, boats). People, cars, props and other clutter were ~80% of its draw
 * calls for almost nothing visible. Objects are sorted into this layer by a scan of the scene
 * every SCAN_EVERY s (new objects show up in the reflection then).
 */
const REFLECT_LAYER = 5;
const REFLECT_RADIUS = 8;
const SCAN_EVERY = 1;
/** Beyond this the water is too small on screen to bother: no reflection pass at all. */
const REFLECT_DISTANCE = 200;

const scanSphere = new Sphere();
function markReflective(o: Object3D, opted = false) {
  const m = o as Mesh & { isLight?: boolean; isSkinnedMesh?: boolean; isInstancedMesh?: boolean };
  const keep = opted || o.userData.reflect === true;
  {
    let on = false;
    if (m.isLight || (keep && m.isMesh)) on = true;
    else if (m.isMesh && !m.isSkinnedMesh && !m.isInstancedMesh && m.geometry) {
      const g = m.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      scanSphere.copy(g.boundingSphere!).applyMatrix4(m.matrixWorld);
      on = scanSphere.radius > REFLECT_RADIUS;
    }
    if (on) o.layers.enable(REFLECT_LAYER);
    else o.layers.disable(REFLECT_LAYER);
  }
  for (const c of o.children) markReflective(c, keep);
}

const BIAS = new Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
const UP = new Vector3(0, 1, 0);

/**
 * Renders the planar reflection each frame water is in view (before the main render), at a
 * fraction of the screen resolution. The mirror plane is the water level nearest the camera.
 */
export function WaterReflection() {
  const fast = useGame((s) => s.quality) === 'fast';
  const scale = fast ? 0.35 : 0.5;
  const rt = useMemo(() => new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: true }), []);
  const tmp = useMemo(
    () => ({
      mirror: new PerspectiveCamera(),
      frustum: new Frustum(),
      m: new Matrix4(),
      rot: new Matrix4(),
      sphere: new Sphere(),
      plane: new Plane(),
      clip: new Vector4(),
      q: new Vector4(),
      planePoint: new Vector3(),
      camPos: new Vector3(),
      view: new Vector3(),
      look: new Vector3(),
      target: new Vector3(),
      bg: new Color(),
      level: NaN,
      scanIn: 0,
    }),
    [],
  );

  useEffect(() => {
    waterUniforms.uReflection.value = rt.texture;
    return () => {
      waterUniforms.uReflection.value = null;
      waterUniforms.uReflect.value = 0;
      rt.dispose();
    };
  }, [rt]);

  useFrame(({ gl, scene, camera, size, viewport }, dt) => {
    waterUniforms.uTime.value += dt;
    const u = waterUniforms.uReflect;
    const cam = camera as PerspectiveCamera;
    cam.updateMatrixWorld();
    tmp.frustum.setFromProjectionMatrix(tmp.m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    tmp.camPos.setFromMatrixPosition(cam.matrixWorld);
    const far = (scene.fog as { far?: number } | null)?.far ?? cam.far;

    // Water in view? And the water level nearest the camera.
    let best = Infinity;
    let level = NaN;
    for (const mesh of waterMeshes) {
      const g = mesh.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      tmp.sphere.copy(g.boundingSphere!).applyMatrix4(mesh.matrixWorld);
      if (!tmp.frustum.intersectsSphere(tmp.sphere)) continue;
      if (tmp.sphere.distanceToPoint(tmp.camPos) > far) continue;
      const s = samplesOf(g);
      for (let i = 0; i < s.length; i += 3) {
        const d = (s[i]! - tmp.camPos.x) ** 2 + (s[i + 2]! - tmp.camPos.z) ** 2;
        if (d < best) {
          best = d;
          level = s[i + 1]!;
        }
      }
    }
    if (!Number.isFinite(level) || tmp.camPos.y < level + 0.05 || best > REFLECT_DISTANCE * REFLECT_DISTANCE) {
      u.value = Math.max(0, u.value - dt * 4);
      return;
    }
    // Ease small level changes (terrain under long rivers), jump on big ones.
    tmp.level = Number.isFinite(tmp.level) && Math.abs(tmp.level - level) < 3 ? tmp.level + (level - tmp.level) * Math.min(1, dt * 3) : level;
    const h = tmp.level;

    const w = Math.max(1, Math.round(size.width * viewport.dpr * scale));
    const hgt = Math.max(1, Math.round(size.height * viewport.dpr * scale));
    if (rt.width !== w || rt.height !== hgt) rt.setSize(w, hgt);

    // Mirror camera (as in three.js Reflector), with an oblique near plane on the water plane.
    const { mirror, planePoint, view, look, target, rot } = tmp;
    planePoint.set(tmp.camPos.x, h, tmp.camPos.z);
    view.subVectors(planePoint, tmp.camPos).reflect(UP).negate().add(planePoint);
    rot.extractRotation(cam.matrixWorld);
    look.set(0, 0, -1).applyMatrix4(rot).add(tmp.camPos);
    target.subVectors(planePoint, look).reflect(UP).negate().add(planePoint);
    mirror.position.copy(view);
    mirror.up.set(0, 1, 0).applyMatrix4(rot).reflect(UP);
    mirror.lookAt(target);
    mirror.near = cam.near;
    mirror.far = cam.far;
    mirror.layers.set(REFLECT_LAYER);
    tmp.scanIn -= dt;
    if (tmp.scanIn <= 0) {
      tmp.scanIn = SCAN_EVERY;
      markReflective(scene);
    }
    mirror.updateMatrixWorld();
    mirror.projectionMatrix.copy(cam.projectionMatrix);
    mirror.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
    waterUniforms.uReflectMatrix.value.copy(BIAS).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);

    tmp.plane.setFromNormalAndCoplanarPoint(UP, planePoint).applyMatrix4(mirror.matrixWorldInverse);
    const { clip, q } = tmp;
    clip.set(tmp.plane.normal.x, tmp.plane.normal.y, tmp.plane.normal.z, tmp.plane.constant);
    const pm = mirror.projectionMatrix.elements;
    q.x = (Math.sign(clip.x) + pm[8]!) / pm[0]!;
    q.y = (Math.sign(clip.y) + pm[9]!) / pm[5]!;
    q.z = -1;
    q.w = (1 + pm[10]!) / pm[14]!;
    clip.multiplyScalar(2 / clip.dot(q));
    pm[2] = clip.x;
    pm[6] = clip.y;
    pm[10] = clip.z + 1;
    pm[14] = clip.w;

    // Render: no water in its own reflection, reuse this frame's shadow map.
    for (const mesh of waterMeshes) mesh.visible = false;
    const prevTarget = gl.getRenderTarget();
    const prevShadow = gl.shadowMap.autoUpdate;
    const prevXr = gl.xr.enabled;
    gl.shadowMap.autoUpdate = false;
    gl.xr.enabled = false;
    gl.setRenderTarget(rt);
    gl.state.buffers.depth.setMask(true);
    if (!gl.autoClear) gl.clear();
    gl.render(scene, mirror);
    gl.setRenderTarget(prevTarget);
    gl.shadowMap.autoUpdate = prevShadow;
    gl.xr.enabled = prevXr;
    for (const mesh of waterMeshes) mesh.visible = true;
    u.value = Math.min(1, u.value + dt * 4);
  });

  return null;
}
