'use client';

import { useEffect, useMemo, useState } from 'react';
import { Box3, Matrix4, Quaternion, Vector3, type Bone, type Object3D } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { BASE } from '@/lib/site';
import { trackedGltf } from '../load-progress';
import { HUMAN_HEIGHT, HumanAnimator, prepareHumanClips } from './human-anim';

/**
 * Realistic people: Mixamo characters converted by tools/models (Blender) into
 * public/models/people/*.glb, with motion-captured clips (idle, walk, run, jumps, punches, kicks)
 * driven by `HumanAnimator` (human-anim.ts). `poseHuman` is the procedural fallback for a model
 * without clips.
 */
// ch07 / ch22 / ch31 left out until they're reconverted with working animation clips.
export const HUMAN_VARIANTS = ['remy', 'ch21', 'ch42'] as const;
export type HumanVariant = (typeof HUMAN_VARIANTS)[number];

const HEIGHT = HUMAN_HEIGHT;

let cache: Promise<Record<string, GLTF>> | null = null;
/** Set once loading finished, so components mounted later render the real model on their first frame. */
let loaded: Record<string, GLTF> | null = null;
/** Load every variant once (shared geometry/materials; each person is a skeleton clone). */
export function loadHumans(): Promise<Record<string, GLTF>> {
  cache ??= (async () => {
    const loader = new GLTFLoader();
    const out: Record<string, GLTF> = {};
    await Promise.all(
      HUMAN_VARIANTS.map(async (v) => {
        try {
          const gltf = await trackedGltf(loader, `${BASE}/models/people/${v}.glb`);
          // Clean up and measure the clips once, before any clone is made.
          prepareHumanClips(gltf);
          out[v] = gltf;
        } catch {
          // Missing model: that variant just isn't used.
        }
      }),
    );
    loaded = Object.keys(out).length ? out : null;
    return out;
  })();
  return cache;
}

/** The loaded models, or null while loading (callers show the simple person meanwhile). */
export function useHumans(): Record<string, GLTF> | null {
  const [models, setModels] = useState<Record<string, GLTF> | null>(() => loaded);
  useEffect(() => {
    let alive = true;
    loadHumans().then((m) => alive && setModels(Object.keys(m).length ? m : null));
    return () => {
      alive = false;
    };
  }, []);
  return models;
}

/* ------------------------------------------------------------------ */
/* Procedural rig                                                       */
/* ------------------------------------------------------------------ */

type Joint = 'hips' | 'spine' | 'thighL' | 'thighR' | 'kneeL' | 'kneeR' | 'armL' | 'armR' | 'elbowL' | 'elbowR' | 'head';
const BONE_NAMES: Record<Joint, string> = {
  hips: 'Hips',
  spine: 'Spine1',
  thighL: 'LeftUpLeg',
  thighR: 'RightUpLeg',
  kneeL: 'LeftLeg',
  kneeR: 'RightLeg',
  armL: 'LeftArm',
  armR: 'RightArm',
  elbowL: 'LeftForeArm',
  elbowR: 'RightForeArm',
  head: 'Head',
};

interface RigJoint {
  bone: Bone;
  rest: Quaternion;
  /** Parent's rest orientation in character space, and its inverse. */
  p: Quaternion;
  pInv: Quaternion;
}

export interface HumanRig {
  joints: Partial<Record<Joint, RigJoint>>;
  hipsRestY: number;
}

/** Find the Mixamo bones and remember their rest pose relative to the character root. */
function buildRig(root: Object3D): HumanRig {
  root.updateMatrixWorld(true);
  const rootInv = new Matrix4().copy(root.matrixWorld).invert();
  const joints: HumanRig['joints'] = {};
  const m = new Matrix4();
  const s = new Vector3();
  const t = new Vector3();
  root.traverse((o) => {
    if (!(o as Bone).isBone) return;
    for (const [joint, name] of Object.entries(BONE_NAMES) as [Joint, string][]) {
      // Names arrive as "mixamorig:LeftArm" / "mixamorigLeftArm" depending on sanitising.
      if (!o.name.endsWith(name) || joints[joint]) continue;
      if (name === 'LeftLeg' && o.name.endsWith('UpLeg')) continue;
      const p = new Quaternion();
      if (o.parent) m.multiplyMatrices(rootInv, o.parent.matrixWorld).decompose(t, p, s);
      joints[joint] = { bone: o as Bone, rest: o.quaternion.clone(), p, pInv: p.clone().invert() };
    }
  });
  return { joints, hipsRestY: joints.hips?.bone.position.y ?? 0 };
}

const qa = new Quaternion();
const qb = new Quaternion();
const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);

/** Rotate a joint by `d` expressed in character space (model faces +Z, left = +X, up = +Y). */
function setJoint(j: RigJoint | undefined, d: Quaternion) {
  if (!j) return;
  // local' = P^-1 · D · P · rest
  j.bone.quaternion.copy(j.pInv).multiply(d).multiply(j.p).multiply(j.rest);
}

/**
 * Walk / run cycle. `phase` in radians, `amount` 0..1 (0 = standing), `run` 0..1 blends to a run.
 * Arms come down from the T-pose (Mixamo bind pose) to the sides.
 */
export function poseHuman(rig: HumanRig, phase: number, amount: number, run = 0) {
  const J = rig.joints;
  const s = Math.sin(phase);
  const c = Math.cos(phase);
  const stride = (0.45 + 0.25 * run) * amount;
  // Legs: thigh swings forward/back (about the lateral X axis); knee bends on the back swing.
  setJoint(J.thighL, qa.setFromAxisAngle(X, -s * stride));
  setJoint(J.thighR, qa.setFromAxisAngle(X, s * stride));
  setJoint(J.kneeL, qa.setFromAxisAngle(X, Math.max(0, c) * (0.6 + 0.6 * run) * amount + 0.04));
  setJoint(J.kneeR, qa.setFromAxisAngle(X, Math.max(0, -c) * (0.6 + 0.6 * run) * amount + 0.04));
  // Arms: down to the sides (T-pose -> ~72°), then swing opposite to the legs, elbows slightly bent.
  const swing = (0.35 + 0.35 * run) * amount;
  qb.setFromAxisAngle(Z, -1.4);
  setJoint(J.armL, qa.setFromAxisAngle(X, s * swing).multiply(qb));
  qb.setFromAxisAngle(Z, 1.4);
  setJoint(J.armR, qa.setFromAxisAngle(X, -s * swing).multiply(qb));
  // Elbows bend forwards (towards +z, the way the character faces).
  setJoint(J.elbowL, qa.setFromAxisAngle(Y, -(0.25 + 0.6 * run * amount)));
  setJoint(J.elbowR, qa.setFromAxisAngle(Y, 0.25 + 0.6 * run * amount));
  // Body: slight counter-twist and lean when running, a little bob.
  setJoint(J.spine, qa.setFromAxisAngle(Y, s * 0.08 * amount).multiply(qb.setFromAxisAngle(X, 0.12 * run * amount)));
  // Bob relative to hip height (Mixamo rigs are often in centimetres).
  if (J.hips) J.hips.bone.position.y = rig.hipsRestY * (1 + Math.abs(c) * 0.018 * amount * (1 + run));
}

/**
 * Sitting astride a motorbike: thighs forward and spread a little, knees bent down to the pegs,
 * arms reaching forward to the bars, leaning into the ride. `lean` (radians) tilts the upper body
 * a touch more into turns.
 */
export function poseRider(rig: HumanRig, crouch = 0.25) {
  const J = rig.joints;
  setJoint(J.thighL, qa.setFromAxisAngle(X, -1.35).multiply(qb.setFromAxisAngle(Z, 0.18)));
  setJoint(J.thighR, qa.setFromAxisAngle(X, -1.35).multiply(qb.setFromAxisAngle(Z, -0.18)));
  setJoint(J.kneeL, qa.setFromAxisAngle(X, 1.5));
  setJoint(J.kneeR, qa.setFromAxisAngle(X, 1.5));
  // Arms down from the T-pose, then forward to the handlebars.
  qb.setFromAxisAngle(Z, -1.25);
  setJoint(J.armL, qa.setFromAxisAngle(X, -1.05).multiply(qb));
  qb.setFromAxisAngle(Z, 1.25);
  setJoint(J.armR, qa.setFromAxisAngle(X, -1.05).multiply(qb));
  setJoint(J.elbowL, qa.setFromAxisAngle(Y, -0.35));
  setJoint(J.elbowR, qa.setFromAxisAngle(Y, 0.35));
  setJoint(J.spine, qa.setFromAxisAngle(X, crouch));
  if (J.hips) J.hips.bone.position.y = rig.hipsRestY;
}

/**
 * A cloned, height-normalised character with its rig and (when the model has clips) its animator.
 * Mixamo bodies face +z: the caller turns them to the game's +x.
 */
export function useHumanInstance(models: Record<string, GLTF> | null, variant: string) {
  return useMemo(() => {
    if (!models) return null;
    const gltf = models[variant] ?? Object.values(models)[0];
    if (!gltf) return null;
    const body = cloneSkinned(gltf.scene);
    const rig = buildRig(body);
    const box = new Box3().setFromObject(body);
    const h = box.max.y - box.min.y || 1;
    const scale = HEIGHT / h;
    body.traverse((o) => {
      o.castShadow = true;
      o.frustumCulled = false;
    });
    const clips = prepareHumanClips(gltf);
    const anim = clips ? new HumanAnimator(body, clips) : null;
    // Reachable from the scene graph (debugging from the console).
    body.userData.anim = anim;
    return { body, rig, anim, scale, footY: -box.min.y * scale };
  }, [models, variant]);
}
