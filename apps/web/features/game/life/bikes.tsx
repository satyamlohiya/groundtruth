'use client';

import { useEffect, useMemo, useRef } from 'react';
import { BoxGeometry, Color, CylinderGeometry, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, TorusGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash01, type World } from '@groundtruth/osm';
import { runtime } from '../runtime';
import { groundY } from '../terrain';
import { usePlayerCell, useTerrainVersion } from './use-terrain';

/** Parked bicycles at bike parking and rental docks near the player (two instanced meshes). */

const CELL = 250;
const MAX = 400;

function wheelsGeo() {
  const w = new TorusGeometry(0.33, 0.028, 6, 18);
  return mergeGeometries([w.clone().translate(0.52, 0.35, 0), w.clone().translate(-0.52, 0.35, 0)])!;
}

function frameGeo() {
  const bar = (len: number, x: number, y: number, rot: number) => new CylinderGeometry(0.022, 0.022, len, 5).rotateZ(rot).translate(x, y, 0);
  return mergeGeometries([
    bar(0.62, 0.08, 0.62, Math.PI / 2 + 0.05), // top tube
    bar(0.72, 0.25, 0.5, -0.9), // down tube
    bar(0.62, -0.12, 0.55, 0.25), // seat tube
    bar(0.55, -0.32, 0.36, Math.PI / 2 - 0.35), // chain stay
    bar(0.42, 0.47, 0.6, 0.25), // fork
    new BoxGeometry(0.24, 0.05, 0.1).translate(-0.2, 0.9, 0), // saddle
    new CylinderGeometry(0.018, 0.018, 0.5, 5).rotateX(Math.PI / 2).translate(0.42, 0.92, 0), // bars
  ])!;
}

const WHEELS = new MeshStandardMaterial({ color: '#151515', roughness: 0.8 });
const FRAME = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.4, metalness: 0.5 });
const FRAME_COLORS = ['#1f3a5f', '#b23b2b', '#2d2d2d', '#e5e5e0', '#2f6b4f', '#d9a21b'];
const RENTAL_COLOR = '#1f6fd1';

export function Bikes({ world }: { world: World }) {
  const cell = usePlayerCell(CELL, runtime.focus);
  const tv = useTerrainVersion();
  const geos = useMemo(() => ({ wheels: wheelsGeo(), frame: frameGeo() }), []);
  const wheels = useRef<InstancedMesh>(null);
  const frame = useRef<InstancedMesh>(null);

  const bikes = useMemo(() => {
    const out: { x: number; z: number; yaw: number; color: string }[] = [];
    for (const f of world.features ?? []) {
      if (f.cls !== 'bicycle_parking' && f.cls !== 'bicycle_rental') continue;
      if (Math.abs(Math.floor(f.p[0] / CELL) - cell[0]) > 1 || Math.abs(Math.floor(f.p[1] / CELL) - cell[1]) > 1) continue;
      const seed = hash01(Math.round(f.p[0] * 11 + f.p[1] * 7), 3);
      const rental = f.cls === 'bicycle_rental';
      const n = rental ? 5 : 1 + Math.floor(seed * 3);
      const yaw = seed * Math.PI * 2;
      // Side by side, perpendicular to the bikes' direction.
      const px = -Math.sin(yaw);
      const pz = -Math.cos(yaw);
      for (let i = 0; i < n && out.length < MAX; i++) {
        const o = (i - (n - 1) / 2) * 0.7;
        out.push({ x: f.p[0] + px * o, z: f.p[1] + pz * o, yaw, color: rental ? RENTAL_COLOR : FRAME_COLORS[Math.floor(hash01(i + Math.round(seed * 1000), 5) * FRAME_COLORS.length)]! });
      }
    }
    return out;
  }, [world, cell]);

  useEffect(() => {
    const m = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const one = new Vector3(1, 1, 1);
    bikes.forEach((b, i) => {
      m.compose(new Vector3(b.x, groundY(b.x, b.z), b.z), q.setFromAxisAngle(up, b.yaw), one);
      wheels.current?.setMatrixAt(i, m);
      frame.current?.setMatrixAt(i, m);
      frame.current?.setColorAt(i, new Color(b.color));
    });
    for (const mesh of [wheels.current, frame.current]) {
      if (!mesh) continue;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }, [bikes, tv]);

  if (bikes.length === 0) return null;
  return (
    <>
      <instancedMesh key={`w${bikes.length}`} ref={wheels} args={[geos.wheels, WHEELS, bikes.length]} castShadow />
      <instancedMesh key={`f${bikes.length}`} ref={frame} args={[geos.frame, FRAME, bikes.length]} castShadow />
    </>
  );
}
