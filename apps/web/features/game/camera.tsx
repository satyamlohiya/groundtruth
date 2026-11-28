'use client';

import { useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { useRapier } from '@react-three/rapier';
import { PerspectiveCamera, Vector3 } from 'three';
import { bodyHeading } from './entities/player';
import { mouse } from './input';
import { photo } from './photo-mode';
import { runtime } from './runtime';
import { interior } from './interiors/state';
import { useGame, type CameraView } from './store';
import { groundY } from './terrain';

const target = new Vector3();
const desired = new Vector3();
const dir = new Vector3();
const flyDir = new Vector3();
const flySide = new Vector3();
const flyLook = new Vector3();
const fwd = new Vector3();

/** Third-person distance multiplier per view. */
const VIEW_DIST: Record<CameraView, number> = {
  normal: 1,
  close: 0.6,
  far: 1.7,
  top: 2.3,
  first: 0,
};

/** Resting pitch the camera eases back to (radians, positive = looking down from above). */
function restPitch(view: CameraView, kind: 'foot' | 'car' | 'heli') {
  if (view === 'top') return 1.1;
  if (view === 'first') return kind === 'foot' ? 0 : 0.06;
  const base = kind === 'foot' ? 0.32 : kind === 'car' ? 0.22 : 0.3;
  return base + (view === 'close' ? -0.08 : view === 'far' ? 0.1 : 0);
}

/** Third-person camera: free orbit on foot, chase cam in cars (mouse can look around). */
export function FollowCamera() {
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const { world, rapier } = useRapier();
  const yaw = useRef(0);
  const pitch = useRef(0.32);
  const dist = useRef(6);
  const init = useRef(false);
  const vel = useRef(new Vector3());
  const lastPos = useRef(new Vector3());

  const flyYaw = useRef(0);
  const flyPitch = useRef(0);
  const wasPhoto = useRef(false);
  /** Mouse-wheel zoom on top of the view's distance. */
  const zoom = useRef(1);
  const lastView = useRef<CameraView | null>(null);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const s = useGame.getState();

    // Photo mode: free-fly camera (WASD move, Q/E down/up, mouse or arrows look, Shift fast).
    if (s.photoMode) {
      if (!wasPhoto.current) {
        wasPhoto.current = true;
        flyYaw.current = yaw.current;
        flyPitch.current = -pitch.current * 0.6;
      }
      if (photo.pose) {
        camera.position.set(...photo.pose.pos);
        camera.lookAt(flyLook.set(...photo.pose.look));
        if (Math.abs(camera.fov - photo.fov) > 0.01) {
          camera.fov = photo.fov;
          camera.updateProjectionMatrix();
        }
        return;
      }
      const k = photo.keys;
      flyYaw.current -=
        mouse.dx * 0.0025 +
        ((k.has('ArrowRight') ? 1 : 0) - (k.has('ArrowLeft') ? 1 : 0)) * dt * 1.4;
      flyPitch.current = Math.max(
        -1.45,
        Math.min(
          1.45,
          flyPitch.current -
            mouse.dy * 0.0025 +
            ((k.has('ArrowUp') ? 1 : 0) - (k.has('ArrowDown') ? 1 : 0)) * dt * 1.2,
        ),
      );
      mouse.dx = 0;
      mouse.dy = 0;
      const cp = Math.cos(flyPitch.current);
      const fwd = flyDir.set(
        Math.cos(flyYaw.current) * cp,
        Math.sin(flyPitch.current),
        -Math.sin(flyYaw.current) * cp,
      );
      const side = flySide.set(Math.sin(flyYaw.current), 0, Math.cos(flyYaw.current));
      const sp = (k.has('ShiftLeft') || k.has('ShiftRight') ? 40 : 10) * dt;
      const f = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
      const r = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
      const u = (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);
      camera.position.addScaledVector(fwd, f * sp).addScaledVector(side, r * sp);
      camera.position.y = Math.max(0.3, camera.position.y + u * sp);
      camera.lookAt(flyLook.copy(camera.position).add(fwd));
      if (Math.abs(camera.fov - photo.fov) > 0.01) {
        camera.fov = photo.fov;
        camera.updateProjectionMatrix();
      }
      return;
    }
    wasPhoto.current = false;
    let heading = yaw.current;
    let speed = 0;
    const heli = s.mode === 'heli' ? runtime.heli : null;
    const bike = s.mode === 'bike' && s.bikeId !== null ? runtime.bikes.get(s.bikeId) : undefined;
    const inCar = (s.mode === 'car' && s.vehicleId !== null) || !!heli || !!bike;
    if (bike) {
      bike.object.getWorldPosition(target);
      target.y += 1.5;
      heading = bike.yaw;
      speed = Math.abs(bike.speed);
    } else if (heli) {
      heli.object.getWorldPosition(target);
      target.y += 1.2;
      heading = heli.yaw;
      speed = Math.hypot(heli.vel.x, heli.vel.z);
    } else if (inCar) {
      const v = runtime.vehicles.get(s.vehicleId!);
      if (!v) return;
      v.object.getWorldPosition(target);
      target.y += 1.5;
      heading = bodyHeading(v.body.rotation());
      const lv = v.body.linvel();
      speed = Math.hypot(lv.x, lv.z);
      // Reversing: look forward still, but don't swing around.
    } else if (runtime.playerObject) {
      runtime.playerObject.getWorldPosition(target);
      target.y += 1.6;
    } else return;

    const view = s.cameraView;
    const first = view === 'first';
    const kind = heli ? 'heli' : inCar ? 'car' : 'foot';
    if (view !== lastView.current) {
      // Switching view: settle on that view's angle and drop any wheel zoom.
      if (lastView.current !== null) pitch.current = restPitch(view, kind);
      lastView.current = view;
      zoom.current = 1;
    }

    // Mouse look (+ wheel zoom).
    if (!s.paused) {
      yaw.current -= mouse.dx * 0.0028;
      pitch.current = first
        ? Math.min(1.2, Math.max(-1.2, pitch.current + mouse.dy * 0.0022))
        : Math.min(1.35, Math.max(-0.15, pitch.current + mouse.dy * 0.0022));
      if (!first)
        zoom.current = Math.min(2.5, Math.max(0.45, zoom.current * Math.exp(mouse.wheel * 0.0012)));
    }
    mouse.dx = 0;
    mouse.dy = 0;
    mouse.wheel = 0;

    if (inCar && performance.now() - mouse.lastMove > 1200) {
      // Swing back behind the car.
      let d = heading - yaw.current;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      yaw.current += d * Math.min(1, dt * (1.5 + speed * 0.12));
      pitch.current += (restPitch(view, kind) - pitch.current) * Math.min(1, dt * 2);
    } else if (
      !inCar &&
      !s.paused &&
      runtime.playerSpeed > 0.5 &&
      performance.now() - mouse.lastMove > 600
    ) {
      // On foot (Vice City style): while walking, the camera drifts round behind the player, so
      // holding A/D turns in a curve. Walking back towards the camera (S) doesn't spin it round.
      let d = runtime.playerFacing - yaw.current;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      const ad = Math.abs(d);
      const weight = ad < 2.1 ? 1 : ad > 2.6 ? 0 : (2.6 - ad) / 0.5;
      const run = Math.min(1.6, runtime.playerSpeed / 3);
      yaw.current += d * weight * Math.min(1, dt * 1.1 * run);
      pitch.current += (restPitch(view, kind) - pitch.current) * Math.min(1, dt * 0.8 * run);
    }
    if (!init.current) {
      yaw.current = inCar ? heading : runtime.startYaw;
      init.current = true;
      lastPos.current.copy(target);
    }
    // Entering / leaving a building: face the new way and jump there (no glide through the city).
    let snap = false;
    if (interior.snapYaw !== null) {
      yaw.current = interior.snapYaw;
      interior.snapYaw = null;
      snap = true;
    }
    runtime.cameraYaw = yaw.current;

    const wantDist =
      (heli ? 15 + speed * 0.1 : bike ? 5.5 + speed * 0.06 : inCar ? 8.5 + speed * 0.06 : 5.5) * VIEW_DIST[view] * zoom.current;
    dist.current += (wantDist - dist.current) * Math.min(1, dt * 3);

    // Direction from target back to the camera.
    dir
      .set(
        -Math.cos(yaw.current) * Math.cos(pitch.current),
        Math.sin(pitch.current),
        Math.sin(yaw.current) * Math.cos(pitch.current),
      )
      .normalize();

    if (first) {
      // Eyes: the head on foot, the bonnet in a car, the nose of the helicopter.
      fwd.set(Math.cos(heading), 0, -Math.sin(heading));
      desired.copy(target);
      if (heli) desired.addScaledVector(fwd, 2.4).y -= 1.4;
      else if (inCar) desired.addScaledVector(fwd, 0.9).y -= 0.3;
      else desired.addScaledVector(dir, -0.25);
      camera.position.copy(desired);
      camera.lookAt(flyLook.copy(desired).addScaledVector(dir, -10));
      dist.current = 0;
    } else {
      // Don't let walls get between camera and target.
      let d = dist.current;
      const ray = new rapier.Ray(
        { x: target.x, y: target.y, z: target.z },
        { x: dir.x, y: dir.y, z: dir.z },
      );
      const hit = world.castRay(
        ray,
        d,
        true,
        rapier.QueryFilterFlags.EXCLUDE_DYNAMIC | rapier.QueryFilterFlags.EXCLUDE_KINEMATIC,
      );
      if (hit) d = Math.max(1.2, hit.timeOfImpact - 0.3);

      desired.copy(target).addScaledVector(dir, d);
      if (!interior.active) desired.y = Math.max(desired.y, groundY(desired.x, desired.z) + 0.4);
      if (snap) camera.position.copy(desired);
      else camera.position.lerp(desired, Math.min(1, dt * (inCar ? 10 : 14)));
      camera.lookAt(target);
    }

    vel.current.subVectors(target, lastPos.current).divideScalar(Math.max(dt, 1e-3));
    lastPos.current.copy(target);
    runtime.focus.copy(target).setY(target.y - 1.5);
    runtime.focusVelocity.copy(vel.current);

    const fov = 62 + Math.min(speed, 40) * 0.35;
    if (Math.abs(camera.fov - fov) > 0.05) {
      camera.fov += (fov - camera.fov) * Math.min(1, dt * 3);
      camera.updateProjectionMatrix();
    }
  });
  return null;
}
