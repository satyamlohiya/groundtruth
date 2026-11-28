'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { BufferAttribute, BufferGeometry, Matrix4, Quaternion, Vector3, type InstancedMesh } from 'three';
import { glowMaterial, linearGlow } from './glow';
import { sharedUniforms } from './materials';
import { groundY } from '../terrain';

/**
 * Street lamps mirrored in a wet road: on rain-soaked asphalt each light smears into a long streak
 * running from below the lamp toward the viewer (the classic night-rain look). Faked with additive
 * decals re-aimed at the camera every frame, for the lamps near it; only drawn when wet at night.
 */

const MAX = 64;
const RANGE = 140;
const LENGTH = 16;
const WIDTH = 1.5;

const mx = new Matrix4();
const q = new Quaternion();
const up = new Vector3(0, 1, 0);
const pos = new Vector3();
const scl = new Vector3();

/** Unit strip on the ground: local +x is the length (v = 0 bright at the lamp), z the width. */
function stripGeometry(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, -0.5, 0, 0, 0.5, 1, 0, 0.5, 1, 0, -0.5]), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.computeVertexNormals();
  return g;
}

export function LampReflections({ heads }: { heads: Vector3[] }) {
  const ref = useRef<InstancedMesh>(null);
  const { geo, mat } = useMemo(() => ({ geo: stripGeometry(), mat: glowMaterial(linearGlow(), '#ffc489') }), []);
  useEffect(
    () => () => {
      geo.dispose();
      mat.dispose();
    },
    [geo, mat],
  );
  const near = useRef<number[]>([]);
  const lastPick = useRef(Infinity);

  useFrame(({ camera }, dt) => {
    const mesh = ref.current;
    if (!mesh) return;
    const k = sharedUniforms.uNight.value * sharedUniforms.uWet.value;
    mesh.visible = k > 0.02;
    if (!mesh.visible) return;
    mat.opacity = k * 0.55;
    const cx = camera.position.x;
    const cz = camera.position.z;
    // Re-pick the nearest lamps a few times a second.
    lastPick.current += dt;
    if (lastPick.current > 0.4) {
      lastPick.current = 0;
      near.current = heads
        .map((h, i) => ({ i, d: (h.x - cx) ** 2 + (h.z - cz) ** 2 }))
        .filter((x) => x.d < RANGE * RANGE)
        .sort((a, b) => a.d - b.d)
        .slice(0, MAX)
        .map((x) => x.i);
    }
    let n = 0;
    for (const i of near.current) {
      const h = heads[i]!;
      const dx = cx - h.x;
      const dz = cz - h.z;
      const d = Math.hypot(dx, dz);
      if (d < 1.5) continue;
      // Longer streaks seen from further away (grazing angle), never past the viewer.
      const len = Math.min(d - 1, LENGTH * (0.6 + Math.min(d, 60) / 100));
      q.setFromAxisAngle(up, Math.atan2(-dz, dx));
      pos.set(h.x, groundY(h.x, h.z) + 0.1, h.z);
      mesh.setMatrixAt(n++, mx.compose(pos, q, scl.set(len, 1, WIDTH)));
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
  });

  return <instancedMesh ref={ref} args={[geo, mat, MAX]} renderOrder={-1} frustumCulled={false} visible={false} />;
}
