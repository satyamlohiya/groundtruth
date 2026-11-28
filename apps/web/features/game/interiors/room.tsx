'use client';

import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { CuboidCollider, RigidBody } from '@react-three/rapier';
import { CanvasTexture, SRGBColorSpace } from 'three';
import { hash01 } from '@groundtruth/osm';
import { animatePerson, Person, type PersonParts } from '../entities/models';

/** Room kinds; every named place maps to one. */
export type RoomKind = 'cafe' | 'restaurant' | 'bar' | 'shop' | 'grocery' | 'bank' | 'pharmacy' | 'hotel';

export function roomKindFor(cls: string): RoomKind {
  if (['cafe', 'bakery', 'ice_cream'].includes(cls)) return 'cafe';
  if (['restaurant', 'fast_food'].includes(cls)) return 'restaurant';
  if (['bar', 'beer', 'pub', 'nightclub'].includes(cls)) return 'bar';
  if (['grocery', 'supermarket', 'convenience', 'deli', 'butcher', 'alcohol_shop'].includes(cls)) return 'grocery';
  if (cls === 'bank') return 'bank';
  if (['pharmacy', 'chemist', 'dentist', 'doctors', 'hospital', 'optician'].includes(cls)) return 'pharmacy';
  if (cls === 'lodging') return 'hotel';
  return 'shop';
}

interface Box {
  p: [number, number, number];
  s: [number, number, number];
  c: string;
  /** Solid for the player. */
  solid?: boolean;
  glow?: number;
  rough?: number;
  metal?: number;
  glass?: boolean;
}

interface Cyl {
  p: [number, number, number];
  r: number;
  h: number;
  c: string;
  glow?: number;
}

interface Staff {
  p: [number, number, number];
  /** Rotation about y (Person faces +x). */
  ry: number;
}

export interface RoomSpec {
  w: number;
  d: number;
  h: number;
  floor: string;
  wall: string;
  boxes: Box[];
  cyls: Cyl[];
  staff: Staff[];
}

const H = 3.8;
const FACE_DOOR = Math.PI / 2; // Person faces +x; +π/2 turns it to face -z (the door).

/** Furniture for a room kind. The door is at x = 0 in the front wall (z = 0); the room runs to +z. */
export function layoutRoom(kind: RoomKind, seed: number): RoomSpec {
  const r = (i: number) => hash01(Math.floor(seed * 1e6) + i * 31, 5);
  const pick = <T,>(xs: T[], i: number) => xs[Math.floor(r(i) * xs.length)]!;
  const boxes: Box[] = [];
  const cyls: Cyl[] = [];
  const staff: Staff[] = [];
  let w = 10;
  let d = 8;
  let floor = '#6b4a32';
  let wall = pick(['#e8dccb', '#d9cbb5', '#cfd8d6', '#efe9df', '#b9c4c9'], 1);

  const counter = (x: number, z: number, len: number, depth = 0.7, c = '#3b2a20', along: 'x' | 'z' = 'x') => {
    boxes.push({ p: [x, 0.5, z], s: along === 'x' ? [len, 1, depth] : [depth, 1, len], c, solid: true, rough: 0.5 });
    boxes.push({ p: [x, 1.03, z], s: along === 'x' ? [len + 0.05, 0.06, depth + 0.08] : [depth + 0.08, 0.06, len + 0.05], c: '#d8d2c8', rough: 0.3 });
  };
  const table = (x: number, z: number, round: boolean, cloth = false) => {
    if (round) {
      cyls.push({ p: [x, 0.74, z], r: 0.42, h: 0.04, c: cloth ? '#f4f1ea' : '#2b2b2b' });
      cyls.push({ p: [x, 0.37, z], r: 0.05, h: 0.72, c: '#333' });
    } else {
      boxes.push({ p: [x, 0.74, z], s: [1.1, 0.05, 0.8], c: cloth ? '#f4f1ea' : '#5a3b28' });
      boxes.push({ p: [x, 0.36, z], s: [0.08, 0.72, 0.08], c: '#333' });
    }
    for (const [dx, dz] of [
      [0.75, 0],
      [-0.75, 0],
    ] as const) {
      boxes.push({ p: [x + dx, 0.45, z + dz], s: [0.42, 0.06, 0.42], c: '#4a3426' });
      boxes.push({ p: [x + dx * 1.22, 0.8, z + dz], s: [0.06, 0.7, 0.42], c: '#4a3426' });
    }
  };
  const shelfWall = (x: number, z: number, len: number, along: 'x' | 'z', seedBase: number, white = false) => {
    const depth = 0.45;
    boxes.push({ p: [x, 1.1, z], s: along === 'x' ? [len, 2.2, depth] : [depth, 2.2, len], c: white ? '#f2f2f2' : '#6d5a48', solid: true });
    // Products: rows of coloured boxes.
    for (let row = 0; row < 4; row++) {
      for (let i = 0; i < Math.floor(len / 0.35); i++) {
        const off = -len / 2 + 0.2 + i * 0.35;
        const c = pick(['#c0392b', '#2980b9', '#f1c40f', '#27ae60', '#8e44ad', '#e67e22', '#ecf0f1', '#16a085'], seedBase + row * 40 + i);
        const y = 0.35 + row * 0.5;
        const hgt = 0.18 + r(seedBase + row * 41 + i) * 0.18;
        const pos: [number, number, number] = along === 'x' ? [x + off, y + hgt / 2, z - Math.sign(z - 4) * 0.12] : [x - Math.sign(x) * 0.12, y + hgt / 2, z + off];
        boxes.push({ p: pos, s: [0.26, hgt, 0.22], c });
      }
    }
  };

  switch (kind) {
    case 'cafe': {
      floor = pick(['#7a5638', '#5e4632', '#c9b79c'], 2);
      counter(-2.5, 6.4, 4.5);
      boxes.push({ p: [-3.6, 1.32, 6.5], s: [0.6, 0.55, 0.45], c: '#9aa3ab', metal: 0.8, rough: 0.3 }); // coffee machine
      boxes.push({ p: [-1.2, 1.25, 6.3], s: [1.3, 0.4, 0.5], c: '#cfe3ef', glass: true }); // pastry display
      for (const [x, z] of [
        [2.2, 2.2],
        [3.8, 4.6],
        [1.0, 4.4],
        [3.6, 2.0],
      ] as const)
        table(x, z, true);
      staff.push({ p: [-2.5, 0, 7.3], ry: FACE_DOOR });
      break;
    }
    case 'restaurant': {
      w = 12;
      d = 9;
      floor = pick(['#4a3426', '#7d2e2e', '#2f2a26'], 2);
      counter(-3.5, 7.6, 4);
      for (const [x, z] of [
        [-3, 2.4],
        [0, 2.4],
        [3, 2.4],
        [-1.5, 4.8],
        [1.5, 4.8],
        [4, 5.2],
      ] as const)
        table(x, z, false, true);
      for (const x of [-5.2, 5.2]) {
        cyls.push({ p: [x, 0.35, 1.2], r: 0.28, h: 0.7, c: '#6b4a2b' });
        cyls.push({ p: [x, 1.05, 1.2], r: 0.4, h: 0.7, c: '#2e6b34' });
      }
      staff.push({ p: [-3.5, 0, 8.4], ry: FACE_DOOR }, { p: [2.2, 0, 3.6], ry: 0.4 });
      break;
    }
    case 'bar': {
      floor = '#3a2a1e';
      wall = pick(['#3b2f2a', '#2d3a32', '#4a2c2a'], 1);
      counter(0, 6.2, 7, 0.8, '#5a3b22');
      // Back shelf with bottles.
      boxes.push({ p: [0, 1.7, 7.75], s: [7, 1.6, 0.35], c: '#2b1d14', solid: true });
      for (let i = 0; i < 26; i++)
        cyls.push({ p: [-3.2 + i * 0.25, 1.3 + (i % 2) * 0.55, 7.6], r: 0.05, h: 0.3, c: pick(['#2e7d32', '#8d6e63', '#c0ca33', '#b71c1c', '#eceff1'], 60 + i), glow: 0.15 });
      for (let i = 0; i < 6; i++) cyls.push({ p: [-2.8 + i * 1.1, 0.4, 5.3], r: 0.18, h: 0.8, c: '#222' });
      // Booths along the side.
      for (const z of [1.6, 3.6]) {
        boxes.push({ p: [-4.4, 0.5, z], s: [0.9, 1, 1.6], c: '#6b1f1f', solid: true });
        table(-3.2, z, false);
      }
      staff.push({ p: [1, 0, 7.1], ry: FACE_DOOR });
      break;
    }
    case 'grocery': {
      w = 14;
      d = 12;
      floor = '#d9d6cf';
      wall = '#f1f1ee';
      for (const x of [-4, -1, 2, 5]) shelfWall(x, 6, 6, 'z', Math.round(x * 13));
      // Fridges along the back.
      boxes.push({ p: [0, 1.1, 11.6], s: [12, 2.2, 0.7], c: '#e8eef2', solid: true, glow: 0.35 });
      counter(-5, 1.6, 2.2, 0.7, '#9aa3ab', 'z');
      staff.push({ p: [-5.8, 0, 1.6], ry: 0 });
      break;
    }
    case 'bank': {
      floor = '#d7d2c8';
      wall = '#e6e1d6';
      counter(0, 5.5, 8, 0.8, '#3a3f45');
      for (let i = -3; i <= 3; i += 2) boxes.push({ p: [i, 1.75, 5.5], s: [1.8, 1.4, 0.04], c: '#cfe3ef', glass: true });
      for (const [x, z] of [
        [-2, 2],
        [-2, 3.5],
        [2, 2],
        [2, 3.5],
      ] as const)
        cyls.push({ p: [x, 0.5, z], r: 0.05, h: 1, c: '#b8a26a' });
      boxes.push({ p: [4, 0.45, 1.6], s: [1.8, 0.5, 0.8], c: '#2c3e50' });
      staff.push({ p: [-1, 0, 6.4], ry: FACE_DOOR }, { p: [2, 0, 6.4], ry: FACE_DOOR });
      break;
    }
    case 'pharmacy': {
      floor = '#eceae6';
      wall = '#f6f6f4';
      shelfWall(-4.6, 4, 6, 'z', 7, true);
      shelfWall(4.6, 4, 6, 'z', 9, true);
      counter(0, 6.4, 4, 0.7, '#f2f2f2');
      boxes.push({ p: [0, 2.8, 7.95], s: [0.9, 0.3, 0.05], c: '#1f7a3f', glow: 1.2 });
      boxes.push({ p: [0, 2.8, 7.95], s: [0.3, 0.9, 0.05], c: '#1f7a3f', glow: 1.2 });
      staff.push({ p: [0, 0, 7.2], ry: FACE_DOOR });
      break;
    }
    case 'hotel': {
      w = 12;
      d = 10;
      floor = '#8b6b4a';
      wall = '#eadfcb';
      counter(0, 8, 5, 0.9, '#5a3b22');
      boxes.push({ p: [-3.5, 0.4, 3], s: [2.4, 0.8, 0.9], c: '#6d4c41' });
      boxes.push({ p: [-3.5, 0.02, 3.8], s: [3.5, 0.03, 2.4], c: '#7b1f2a' });
      for (const x of [-5.2, 5.2]) {
        cyls.push({ p: [x, 0.35, 8.8], r: 0.3, h: 0.7, c: '#6b4a2b' });
        cyls.push({ p: [x, 1.2, 8.8], r: 0.45, h: 0.9, c: '#2e6b34' });
      }
      staff.push({ p: [0, 0, 8.9], ry: FACE_DOOR });
      break;
    }
    default: {
      floor = pick(['#cfc8bd', '#7a6a58', '#e2ddd4'], 2);
      shelfWall(-4.6, 4, 6, 'z', 11);
      shelfWall(0, 7.6, 7, 'x', 21);
      // Clothes rails: bar + hanging colours.
      for (const x of [-1.6, 1.8]) {
        boxes.push({ p: [x, 1.5, 3.5], s: [0.04, 0.04, 2.4], c: '#9aa3ab', metal: 0.8 });
        for (let i = 0; i < 9; i++)
          boxes.push({ p: [x, 1.05, 2.5 + i * 0.25], s: [0.5, 0.85, 0.04], c: pick(['#2c3e50', '#c0392b', '#ecf0f1', '#16a085', '#8e44ad', '#f39c12', '#7f8c8d'], 80 + i + x * 10) });
      }
      counter(3.8, 1.8, 2.4, 0.7, '#2b2b2b', 'z');
      staff.push({ p: [4.6, 0, 1.8], ry: Math.PI });
    }
  }
  return { w, d, h: H, floor, wall, boxes, cyls, staff };
}

function signTexture(name: string, kind: RoomKind) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 192;
  const ctx = c.getContext('2d')!;
  const dark = ['bar', 'restaurant', 'hotel'].includes(kind);
  ctx.fillStyle = dark ? '#1b1410' : '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = dark ? '#e8c76a' : '#1b1b1b';
  ctx.font = `600 96px ${['bar', 'restaurant', 'cafe', 'hotel'].includes(kind) ? 'Georgia, serif' : 'Helvetica, Arial, sans-serif'}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, c.width / 2, c.height / 2 + 4, c.width - 80);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

function StaffMember({ s, seed }: { s: Staff; seed: string }) {
  const parts = useMemo<PersonParts>(() => ({ root: null, legL: null, legR: null, armL: null, armR: null }), []);
  // Standing idle (motion capture once the rigged model has loaded).
  useFrame((_, dt) => animatePerson(parts, Math.min(dt, 0.1), { speed: 0, grounded: true, vy: 0 }, 0));
  return (
    <group position={s.p} rotation-y={s.ry}>
      <Person parts={parts} shirt={seed} pants="#222831" skin="#c8a07c" />
    </group>
  );
}

/** One generated interior at `origin` (world position of the door's floor point). */
export function Room({ spec, kind, name, origin }: { spec: RoomSpec; kind: RoomKind; name: string; origin: [number, number, number] }) {
  const sign = useMemo(() => signTexture(name, kind), [name, kind]);
  useEffect(() => () => sign.dispose(), [sign]);
  const { w, d, h } = spec;
  const t = 0.2;
  const doorW = 1.6;
  const doorH = 2.5;
  const sideW = (w - doorW) / 2;
  return (
    <group position={origin}>
      {/* Shell */}
      <mesh position={[0, -0.05, d / 2]} receiveShadow>
        <boxGeometry args={[w, 0.1, d]} />
        <meshStandardMaterial color={spec.floor} roughness={0.6} />
      </mesh>
      <mesh position={[0, h + 0.05, d / 2]}>
        <boxGeometry args={[w, 0.1, d]} />
        <meshStandardMaterial color="#f4f2ee" roughness={0.9} emissive="#fff6e0" emissiveIntensity={0.08} />
      </mesh>
      {[
        { p: [0, h / 2, d + t / 2], s: [w, h, t] },
        { p: [-w / 2 - t / 2, h / 2, d / 2], s: [t, h, d] },
        { p: [w / 2 + t / 2, h / 2, d / 2], s: [t, h, d] },
        { p: [-(doorW / 2 + sideW / 2), h / 2, -t / 2], s: [sideW, h, t] },
        { p: [doorW / 2 + sideW / 2, h / 2, -t / 2], s: [sideW, h, t] },
        { p: [0, (doorH + h) / 2, -t / 2], s: [doorW, h - doorH, t] },
      ].map((wl, i) => (
        <mesh key={i} position={wl.p as [number, number, number]} receiveShadow>
          <boxGeometry args={wl.s as [number, number, number]} />
          <meshStandardMaterial color={spec.wall} roughness={0.9} emissive={spec.wall} emissiveIntensity={0.12} />
        </mesh>
      ))}
      {/* Shop window panes either side of the door, bright like daylight outside. */}
      {[-1, 1].map((side) => (
        <mesh key={side} position={[side * (doorW / 2 + sideW / 2), 1.7, 0.01]}>
          <planeGeometry args={[sideW - 0.6, 2]} />
          <meshStandardMaterial color="#cfe0ea" emissive="#dfeef7" emissiveIntensity={0.8} roughness={0.1} />
        </mesh>
      ))}
      {/* The doorway itself: bright street light. */}
      <mesh position={[0, doorH / 2, -t - 0.02]}>
        <planeGeometry args={[doorW, doorH]} />
        <meshBasicMaterial color="#e9f1f5" />
      </mesh>
      {/* Ceiling light panels */}
      {[-w / 4, w / 4].map((x) =>
        [d / 3, (2 * d) / 3].map((z) => (
          <mesh key={`${x},${z}`} position={[x, h - 0.02, z]} rotation-x={Math.PI / 2}>
            <planeGeometry args={[1.2, 0.5]} />
            <meshBasicMaterial color="#fff4dc" />
          </mesh>
        )),
      )}
      {/* Name on the back wall */}
      <mesh position={[0, h - 0.7, d - 0.01]} rotation-y={Math.PI}>
        <planeGeometry args={[Math.min(w - 1, 5), 0.94]} />
        <meshStandardMaterial map={sign} emissiveMap={sign} emissive="#ffffff" emissiveIntensity={0.35} />
      </mesh>
      {/* Furniture */}
      {spec.boxes.map((b, i) => (
        <mesh key={`b${i}`} position={b.p} castShadow receiveShadow>
          <boxGeometry args={b.s} />
          <meshStandardMaterial
            color={b.c}
            roughness={b.glass ? 0.05 : (b.rough ?? 0.7)}
            metalness={b.metal ?? 0}
            transparent={b.glass}
            opacity={b.glass ? 0.35 : 1}
            emissive={b.glow ? b.c : '#000000'}
            emissiveIntensity={b.glow ?? 0}
          />
        </mesh>
      ))}
      {spec.cyls.map((c, i) => (
        <mesh key={`c${i}`} position={c.p} castShadow>
          <cylinderGeometry args={[c.r, c.r, c.h, 16]} />
          <meshStandardMaterial color={c.c} roughness={0.6} emissive={c.glow ? c.c : '#000000'} emissiveIntensity={c.glow ?? 0} />
        </mesh>
      ))}
      {spec.staff.map((s, i) => (
        <StaffMember key={i} s={s} seed={['#2c3e50', '#7b1f2a', '#1b4d3e', '#f4f1ea'][i % 4]!} />
      ))}
      {/* Physics: floor (+ a porch outside the door), walls, solid furniture. */}
      <RigidBody type="fixed" colliders={false}>
        <CuboidCollider args={[w / 2, 0.1, d / 2 + 1.5]} position={[0, -0.1, d / 2 - 1.5]} />
        <CuboidCollider args={[w / 2, h / 2, t / 2]} position={[0, h / 2, d + t / 2]} />
        {/* Doorway: a sensor, so the player walks through but the camera's wall check stops here. */}
        <CuboidCollider args={[doorW / 2, doorH / 2, t / 2]} position={[0, doorH / 2, -t / 2]} sensor />
        <CuboidCollider args={[t / 2, h / 2, d / 2]} position={[-w / 2 - t / 2, h / 2, d / 2]} />
        <CuboidCollider args={[t / 2, h / 2, d / 2]} position={[w / 2 + t / 2, h / 2, d / 2]} />
        <CuboidCollider args={[sideW / 2, h / 2, t / 2]} position={[-(doorW / 2 + sideW / 2), h / 2, -t / 2]} />
        <CuboidCollider args={[sideW / 2, h / 2, t / 2]} position={[doorW / 2 + sideW / 2, h / 2, -t / 2]} />
        <CuboidCollider args={[w / 2, 0.1, d / 2]} position={[0, h + 0.1, d / 2]} />
        {spec.boxes
          .filter((b) => b.solid)
          .map((b, i) => (
            <CuboidCollider key={i} args={[b.s[0] / 2, b.s[1] / 2, b.s[2] / 2]} position={b.p} />
          ))}
      </RigidBody>
    </group>
  );
}
