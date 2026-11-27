'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { hash01, type World } from '@groundtruth/osm';
import { onKeyPress } from '../input';
import { runtime } from '../runtime';
import { useGame } from '../store';
import { groundY } from '../terrain';
import { indexEntrances, nearestEntrance } from './entrances';
import { layoutRoom, Room, roomKindFor } from './room';
import { INTERIOR_Y, interior, useInterior, type Entrance } from './state';

/** Facing into the room (+z): game yaw for forward (0, 1). */
const YAW_IN = -Math.PI / 2;
/** Spawn just inside the door. */
const SPAWN_Z = 1.4;

function roomOrigin(e: Entrance): [number, number, number] {
  return [e.p[0], INTERIOR_Y, e.p[1]];
}

/** Player position relative to the current room's door (x across, z into the room). */
function localPos(e: Entrance) {
  const t = runtime.focus;
  const o = roomOrigin(e);
  return { x: t.x - o[0], z: t.z - o[2], y: t.y - o[1] };
}

function enter(e: Entrance) {
  const o = roomOrigin(e);
  interior.active = true;
  useInterior.getState().set(e);
  interior.teleport?.(o[0], o[1] + 1.0, o[2] + SPAWN_Z, YAW_IN);
  interior.snapYaw = YAW_IN;
}

function leave() {
  const e = useInterior.getState().inside;
  if (!e) return;
  // Back on the pavement in front of the door, facing the street.
  const x = e.p[0] + e.n[0] * 0.6;
  const z = e.p[1] + e.n[1] * 0.6;
  const yaw = Math.atan2(-e.n[1], e.n[0]);
  interior.teleport?.(x, groundY(x, z) + 1.2, z, yaw);
  interior.snapYaw = yaw;
  interior.active = false;
  useInterior.getState().set(null);
}

/** Enter-able places: E at a shop/café/... door, E (or walking out) to leave. */
export function Interiors({ world }: { world: World }) {
  const chunks = useGame((s) => s.chunks);
  const inside = useInterior((s) => s.inside);
  void world;

  useEffect(() => {
    indexEntrances(chunks);
  }, [chunks]);

  useEffect(
    () =>
      onKeyPress((code) => {
        if (code !== 'KeyE') return;
        const s = useGame.getState();
        if (s.paused || s.status !== 'ready' || s.mode !== 'foot' || s.photoMode) return;
        const e = useInterior.getState().inside;
        if (e) {
          const l = localPos(e);
          if (Math.hypot(l.x, l.z) < 3) leave();
          return;
        }
        const near = nearestEntrance(runtime.focus.x, runtime.focus.z);
        if (near) enter(near);
      }),
    [],
  );

  // Walking out through the door also leaves.
  const last = useRef(0);
  useFrame(() => {
    const e = useInterior.getState().inside;
    if (!e) return;
    const now = performance.now();
    if (now - last.current < 150) return;
    last.current = now;
    const l = localPos(e);
    if (l.z < -0.6 && Math.abs(l.x) < 1.2) leave();
    // Fell out somehow: put them back outside.
    if (l.y < -20) leave();
  });

  const spec = useMemo(() => {
    if (!inside) return null;
    const kind = roomKindFor(inside.cls);
    return { kind, spec: layoutRoom(kind, hash01(Math.round(inside.p[0] * 10 + inside.p[1] * 7), 3)) };
  }, [inside]);

  if (!inside || !spec) return null;
  return <Room spec={spec.spec} kind={spec.kind} name={inside.name} origin={roomOrigin(inside)} />;
}

/** Prompt text for the HUD (null when nothing to do). */
export function interiorPrompt(): string | null {
  const s = useGame.getState();
  if (s.mode !== 'foot') return null;
  const e = useInterior.getState().inside;
  if (e) {
    const l = localPos(e);
    return Math.hypot(l.x, l.z) < 3 ? 'Press E to leave' : null;
  }
  const near = nearestEntrance(runtime.focus.x, runtime.focus.z);
  return near ? `Press E to enter ${near.name}` : null;
}
