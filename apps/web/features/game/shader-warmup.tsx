'use client';

import { useEffect } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { DoubleSide, Skeleton, WebGLRenderTarget, type BufferGeometry, type Camera, type Material, type Object3D, type Scene, type WebGLRenderer } from 'three';

/**
 * Shader compilation without freezes.
 *
 * Linking a shader program blocks the main thread the first time it's drawn (30–300 ms each on
 * macOS, and a city with car, people and prop models needs a few hundred: a 10 s+ freeze on load,
 * more stalls as new models stream in). With KHR_parallel_shader_compile the GPU process can link in
 * the background instead, as long as nothing draws with a program before it's ready.
 *
 * So the renderer is wrapped: a scene object whose shader variant hasn't been compiled yet is skipped
 * (not drawn) for that frame and queued; the queue is compiled at the start of the next frame (which
 * only starts the link), and the object appears once its program reports ready, a few frames later.
 * Only lit / basic mesh materials in the main scene are gated; post-processing, sky and other
 * custom shaders compile as before (they're few and small).
 */

type Program = { isReady(): boolean };
type Props = { get(m: Material): { currentProgram?: Program } };
type Item = { object: Object3D; material: Material; key: string };

const MAX_PER_FRAME = 48;

function gated(m: Material) {
  const t = m as Material & { isMeshStandardMaterial?: boolean; isMeshLambertMaterial?: boolean; isMeshBasicMaterial?: boolean; isMeshPhongMaterial?: boolean };
  return !!(t.isMeshStandardMaterial || t.isMeshLambertMaterial || t.isMeshBasicMaterial || t.isMeshPhongMaterial);
}

/** What makes three pick a different program for the same material (besides scene-wide state). */
function variantKey(object: Object3D, geometry: BufferGeometry, material: Material) {
  const o = object as Object3D & { isInstancedMesh?: boolean; instanceColor?: unknown; isSkinnedMesh?: boolean; isBatchedMesh?: boolean };
  const m = material as Material & { normalMap?: unknown; vertexColors?: boolean };
  const a = geometry.attributes;
  // (Not material.version: transparent double-sided materials bump it on every draw.)
  return [
    o.isInstancedMesh ? 1 : 0,
    o.instanceColor ? 1 : 0,
    o.isSkinnedMesh ? 1 : 0,
    o.isBatchedMesh ? 1 : 0,
    o.receiveShadow ? 1 : 0,
    a.tangent && m.normalMap ? 1 : 0,
    m.vertexColors && a.color?.itemSize === 4 ? 1 : 0,
    geometry.morphAttributes.position ? 1 : 0,
  ].join('');
}

let installed: WebGLRenderer | null = null;
const programs = new WeakMap<Material, Map<string, Program | 'queued'>>();
let queue: Item[] = [];
let target: WebGLRenderTarget | null = null;

function install(gl: WebGLRenderer, mainScene: Scene) {
  if (installed === gl) return;
  if (!gl.extensions.get('KHR_parallel_shader_compile')) return; // nothing to gain: links block anyway
  installed = gl;
  const orig = gl.renderBufferDirect.bind(gl);
  gl.renderBufferDirect = (camera, scene, geometry, material, object, group) => {
    if (scene !== mainScene || !gated(material)) return orig(camera, scene, geometry, material, object, group);
    let byKey = programs.get(material);
    if (!byKey) programs.set(material, (byKey = new Map()));
    const key = variantKey(object, geometry, material);
    const p = byKey.get(key);
    if (p === undefined) {
      byKey.set(key, 'queued');
      queue.push({ object, material, key });
      return;
    }
    if (p === 'queued' || !p.isReady()) return;
    orig(camera, scene, geometry, material, object, group);
  };
}

/** Start linking the queued variants (non-blocking), as the main render would set them up. */
function flush(gl: WebGLRenderer, scene: Scene, camera: Camera) {
  if (installed !== gl || !queue.length) return;
  const batch = queue.slice(0, MAX_PER_FRAME);
  queue = queue.slice(MAX_PER_FRAME);
  // The scene is drawn into post-processing buffers (linear colour), not the canvas: compile for a
  // render target, or the programs differ from the ones actually used and get linked again.
  target ??= new WebGLRenderTarget(1, 1);
  const prev = gl.getRenderTarget();
  gl.setRenderTarget(target);
  const props = (gl as unknown as { properties: Props }).properties;
  // One compile() call per round (each walks the scene for its lights): a round holds each material
  // and each object at most once, so every item's program can be read back afterwards.
  let rest = batch;
  while (rest.length) {
    const mats = new Set<Material>();
    const objs = new Set<Object3D>();
    const round: Item[] = [];
    const later: Item[] = [];
    for (const it of rest) {
      if (mats.has(it.material) || objs.has(it.object)) later.push(it);
      else {
        mats.add(it.material);
        objs.add(it.object);
        round.push(it);
      }
    }
    rest = later;
    // Each object compiles with just the queued material (one entry of a multi-material mesh).
    const saved = round.map((it) => (it.object as Object3D & { material: Material | Material[] }).material);
    round.forEach((it) => ((it.object as Object3D & { material: Material }).material = it.material));
    const fake = { traverse: (cb: (o: Object3D) => void) => round.forEach((it) => cb(it.object)), traverseVisible: () => {} } as unknown as Object3D;
    try {
      gl.compile(fake, camera, scene);
    } catch {
      // A failed compile: let the normal render path deal with it (and report it).
    }
    round.forEach((it, i) => {
      (it.object as Object3D & { material: Material | Material[] }).material = saved[i]!;
      programs.get(it.material)?.set(it.key, props.get(it.material).currentProgram ?? { isReady: () => true });
    });
  }
  gl.setRenderTarget(prev);
}

/**
 * Skinned characters: three updates a skeleton (bone matrices + a bone texture upload) once per
 * render() call, and a frame here makes several (shadows, reflection, the main pass...): ~350
 * texture uploads a frame for the crowd. Once per animation frame is enough (animation runs in
 * useFrame, before any of them).
 */
let animFrame = 0;
let skeletonPatched = false;
function patchSkeleton() {
  if (skeletonPatched) return;
  skeletonPatched = true;
  const update = Skeleton.prototype.update;
  Skeleton.prototype.update = function (this: Skeleton & { gtFrame?: number }) {
    if (this.gtFrame === animFrame) return;
    this.gtFrame = animFrame;
    update.call(this);
  };
}

/**
 * Transparent double-sided materials (car glass, lamp covers, shelter roofs...) are drawn twice per
 * pass by default (back faces, then front faces), and three flags them changed on each of those
 * draws, re-deriving their shader every time. One pass looks the same for thin glass: switch them
 * over as they appear.
 */
const singled = new WeakSet<Material>();
function singlePassGlass(scene: Scene) {
  scene.traverse((o) => {
    const mats = (o as Object3D & { material?: Material | Material[] }).material;
    if (!mats) return;
    for (const m of Array.isArray(mats) ? mats : [mats]) {
      if (singled.has(m)) continue;
      singled.add(m);
      if (m.transparent && m.side === DoubleSide) m.forceSinglePass = true;
    }
  });
}

export function ShaderWarmup() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => install(gl, scene), [gl, scene]);
  useEffect(patchSkeleton, []);
  useEffect(() => {
    const id = setInterval(() => singlePassGlass(scene), 2000);
    return () => clearInterval(id);
  }, [scene]);
  useFrame(({ camera }) => {
    animFrame++;
    flush(gl, scene, camera);
  });
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') Object.assign(window as object, { __shaderQueue: () => queue.length });
  }, []);
  return null;
}
