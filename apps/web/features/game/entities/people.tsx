'use client';

import { useEffect, useMemo, useState } from 'react';
import { Box3, Matrix4, Quaternion, Vector3, type Bone, type Object3D } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { BASE } from '@/lib/site';
import { trackedGltf } from '../load-progress';

/**
 * Realistic people: Mixamo characters converted by tools/models (Blender) into
 * public/models/people/*.glb. They have no animation clips, so walking is driven procedurally
 * on the skeleton (see `poseHuman`).
 */
export const HUMAN_VARIANTS = ['remy', 'ch07', 'ch21', 'ch22', 'ch31', 'ch42'] as const;
export type HumanVariant = (typeof HUMAN_VARIANTS)[number];

const HEIGHT = 1.76;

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
          out[v] = await trackedGltf(loader, `${BASE}/models/people/${v}.glb`);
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

/** A cloned, height-normalised character facing +x (the game's forward), with its rig. */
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
    return { body, rig, scale, footY: -box.min.y * scale };
  }, [models, variant]);
}
