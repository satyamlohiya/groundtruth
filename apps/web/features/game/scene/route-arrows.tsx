'use client';

import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { DoubleSide, InstancedMesh, Matrix4, MeshBasicMaterial, Object3D, Shape, ShapeGeometry } from 'three';
import type { World } from '@groundtruth/osm';
import { RouteSync } from '../route';
import { runtime } from '../runtime';
import { useGame } from '../store';
import { groundY } from '../terrain';

const SPACING = 6;
const AHEAD = 150;
const MAX = Math.ceil(AHEAD / SPACING) + 2;

/** A flat chevron pointing +x, lying on the ground. */
function chevronGeometry() {
  const s = new Shape();
  s.moveTo(0.9, 0);
  s.lineTo(-0.5, 0.9);
  s.lineTo(-0.5, 0.45);
  s.lineTo(0.25, 0);
  s.lineTo(-0.5, -0.45);
  s.lineTo(-0.5, -0.9);
  s.closePath();
  // Shape is in x/y: lay it flat (y -> -z) so it points along +x on the ground.
  return new ShapeGeometry(s).rotateX(-Math.PI / 2);
}

/** GPS route drawn on the road ahead as glowing chevrons. */
export function RouteArrows({ world }: { world: World }) {
  const mesh = useRef<InstancedMesh>(null);
  const geo = useMemo(() => chevronGeometry(), []);
  const mat = useMemo(
    () => new MeshBasicMaterial({ color: '#f4f4f5', transparent: true, opacity: 0.75, depthWrite: false, side: DoubleSide, toneMapped: false }),
    [],
  );
  const tmp = useMemo(() => new Object3D(), []);
  const hidden = useMemo(() => new Matrix4().makeScale(0, 0, 0), []);

  useFrame((state) => {
    const m = mesh.current;
    if (!m) return;
    const route = useGame.getState().route;
    let n = 0;
    if (route && route.length > 1) {
      // Start from the route point closest to the player, then walk forward placing chevrons.
      let start = 0;
      let best = Infinity;
      for (let i = 0; i < route.length; i++) {
        const d = Math.hypot(route[i]![0] - runtime.focus.x, route[i]![1] - runtime.focus.z);
        if (d < best) {
          best = d;
          start = i;
        }
      }
      const offset = (state.clock.elapsedTime * 4) % SPACING; // gentle flow along the route
      let next = SPACING - offset;
      let walked = 0;
      for (let i = Math.max(1, start); i < route.length && n < MAX && walked < AHEAD; i++) {
        const a = route[i - 1]!;
        const b = route[i]!;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 0.01) continue;
        const yaw = Math.atan2(-(b[1] - a[1]), b[0] - a[0]);
        while (next <= len && n < MAX) {
          const t = next / len;
          const ax = a[0] + (b[0] - a[0]) * t;
          const az = a[1] + (b[1] - a[1]) * t;
          tmp.position.set(ax, groundY(ax, az) + 0.08, az);
          tmp.rotation.set(0, yaw, 0);
          const fade = 1 - (walked + next) / AHEAD;
          tmp.scale.setScalar(0.6 + 0.6 * Math.max(0, fade));
          tmp.updateMatrix();
          m.setMatrixAt(n++, tmp.matrix);
          next += SPACING;
        }
        next -= len;
        walked += len;
      }
    }
    for (let i = n; i < MAX; i++) m.setMatrixAt(i, hidden);
    m.count = MAX;
    m.instanceMatrix.needsUpdate = true;
  });

  return (
    <>
      <RouteSync world={world} />
      <instancedMesh ref={mesh} args={[geo, mat, MAX]} renderOrder={-10} frustumCulled={false} />
    </>
  );
}
