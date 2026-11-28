'use client';

import { useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { ContactShadows } from '@react-three/drei';
import type { Group } from 'three';
import { poseHuman, useHumanInstance, useHumans } from '@/features/game/entities/people';

/**
 * Lobby character: the selected body standing on a lit pad, idling and slowly turning.
 * Drag sideways to spin them round.
 */
function Character({ variant, spin }: { variant: string; spin: React.RefObject<{ yaw: number; vel: number; dragging: boolean }> }) {
  const models = useHumans();
  const human = useHumanInstance(models, variant);
  const turn = useRef<Group>(null);
  useFrame(({ clock }, dt) => {
    const s = spin.current;
    if (!s.dragging) {
      // Momentum from a drag, settling into a slow idle turn.
      s.vel += (0.25 - s.vel) * Math.min(1, dt * 1.5);
      s.yaw += s.vel * dt;
    }
    if (turn.current) turn.current.rotation.y = s.yaw;
    if (human?.anim) {
      // The motion-captured breathing idle.
      human.anim.update(Math.min(dt, 0.1), { speed: 0, grounded: true, vy: 0 });
    } else if (human) {
      const t = clock.elapsedTime;
      poseHuman(human.rig, 0, 0);
      // Breathing: a slight bob of the hips.
      const hips = human.rig.joints.hips?.bone;
      if (hips) hips.position.y = human.rig.hipsRestY * (1 + Math.sin(t * 1.6) * 0.004);
    }
  });
  if (!human) return null;
  return (
    <group ref={turn}>
      <group scale={human.scale} position-y={human.footY}>
        <primitive object={human.body} />
      </group>
    </group>
  );
}

function Pad() {
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position-y={0.002}>
        <ringGeometry args={[0.78, 0.82, 96]} />
        <meshBasicMaterial color="#f5b82e" toneMapped={false} />
      </mesh>
      <mesh rotation-x={-Math.PI / 2} position-y={0.001}>
        <circleGeometry args={[0.78, 96]} />
        <meshStandardMaterial color="#17181b" roughness={0.5} metalness={0.4} transparent opacity={0.7} />
      </mesh>
    </group>
  );
}

export default function CharacterStage({ variant }: { variant: string }) {
  const spin = useRef({ yaw: -0.5, vel: 0.25, dragging: false });
  const last = useRef(0);
  return (
    <Canvas
      className="touch-none"
      dpr={[1, 2]}
      camera={{ position: [0, 1.0, 4.6], fov: 30 }}
      onCreated={({ camera }) => camera.lookAt(0, 0.75, 0)}
      onPointerDown={(e) => {
        spin.current.dragging = true;
        spin.current.vel = 0;
        last.current = e.clientX;
        (e.target as Element).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!spin.current.dragging) return;
        const dx = e.clientX - last.current;
        last.current = e.clientX;
        spin.current.yaw += dx * 0.012;
        spin.current.vel = dx * 0.6;
      }}
      onPointerUp={() => void (spin.current.dragging = false)}
      onPointerCancel={() => void (spin.current.dragging = false)}
    >
      <hemisphereLight args={['#dfe7ff', '#3a2c1a', 0.9]} />
      <directionalLight position={[2.5, 4, 3]} intensity={2.2} />
      {/* Warm rim light from behind, like a lobby spotlight. */}
      <directionalLight position={[-2, 2.5, -3]} intensity={3} color="#ffb347" />
      <directionalLight position={[3, 1.5, -2]} intensity={1.4} color="#7aa7ff" />
      <Character variant={variant} spin={spin} />
      <Pad />
      <ContactShadows position={[0, 0.003, 0]} opacity={0.65} scale={3} blur={2.2} far={2} />
    </Canvas>
  );
}
