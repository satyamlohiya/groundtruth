'use client';

import { useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { Bloom, EffectComposer, N8AO, Noise, SMAA, ToneMapping, Vignette } from '@react-three/postprocessing';
import { BlendFunction, ToneMappingMode } from 'postprocessing';
import { useGame } from '../store';
import { EXPOSURE, ExposureEffect, GRADES, GradeEffect } from './grade';

/**
 * Screen-space ambient occlusion (grounds buildings/cars), bloom for lights, then the film look:
 * exposure -> neutral filmic tone mapping (highlight roll-off instead of clipping, colours kept) -> colour grade per
 * time of day -> a touch of grain and vignette. SMAA last.
 */
export function PostEffects() {
  const effects = useGame((s) => s.effects);
  const time = useGame((s) => s.time);
  const fast = useGame((s) => s.quality) === 'fast';
  const exposure = useMemo(() => new ExposureEffect(EXPOSURE[time]), []); // eslint-disable-line react-hooks/exhaustive-deps
  const grade = useMemo(() => new GradeEffect(GRADES[time]), []); // eslint-disable-line react-hooks/exhaustive-deps
  // Ease the look between times of day with the lights (~3 s), instead of a hard cut.
  const live = useMemo(() => ({ exposure: EXPOSURE[time], grade: structuredClone(GRADES[time]) }), []); // eslint-disable-line react-hooks/exhaustive-deps
  useFrame((_, dt) => {
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 1.2);
    const g = GRADES[time];
    const l = live.grade;
    live.exposure += (EXPOSURE[time] - live.exposure) * k;
    for (const key of ['lift', 'gamma', 'gain'] as const) for (let i = 0; i < 3; i++) l[key][i]! += (g[key][i]! - l[key][i]!) * k;
    l.contrast += (g.contrast - l.contrast) * k;
    l.saturation += (g.saturation - l.saturation) * k;
    l.warmth += (g.warmth - l.warmth) * k;
    exposure.exposure = live.exposure;
    grade.set(l);
  });
  if (!effects) return null;
  const look = (
    <>
      <primitive object={exposure} />
      <ToneMapping mode={ToneMappingMode.NEUTRAL} />
      <primitive object={grade} />
      <Noise premultiply blendFunction={BlendFunction.SOFT_LIGHT} opacity={0.08} />
      <Vignette offset={0.3} darkness={0.42} />
    </>
  );
  if (fast) {
    // No ambient occlusion (it renders the whole scene a second time); bloom only for night lights.
    return (
      <EffectComposer multisampling={0} enableNormalPass={false}>
        {time === 'night' ? <Bloom mipmapBlur luminanceThreshold={0.85} luminanceSmoothing={0.2} intensity={1.2} /> : <></>}
        {look}
        <SMAA />
      </EffectComposer>
    );
  }
  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      <N8AO aoRadius={3} distanceFalloff={1.5} intensity={time === 'night' ? 1.5 : 2.6} quality="performance" halfRes />
      <Bloom
        mipmapBlur
        luminanceThreshold={time === 'day' ? 1.2 : 0.85}
        luminanceSmoothing={0.25}
        intensity={time === 'day' ? 0.3 : 1.2}
      />
      {look}
      <SMAA />
    </EffectComposer>
  );
}
