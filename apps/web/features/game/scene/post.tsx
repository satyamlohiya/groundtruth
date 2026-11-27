'use client';

import { Bloom, EffectComposer, N8AO, SMAA, Vignette } from '@react-three/postprocessing';
import { useGame } from '../store';

/** Screen-space ambient occlusion (grounds buildings/cars), bloom for lights, SMAA. */
export function PostEffects() {
  const effects = useGame((s) => s.effects);
  const time = useGame((s) => s.time);
  const fast = useGame((s) => s.quality) === 'fast';
  if (!effects) return null;
  if (fast) {
    // No ambient occlusion (it renders the whole scene a second time); bloom only for night lights.
    return (
      <EffectComposer multisampling={0} enableNormalPass={false}>
        {time === 'night' ? <Bloom mipmapBlur luminanceThreshold={0.75} luminanceSmoothing={0.2} intensity={1.1} /> : <></>}
        <SMAA />
        <Vignette offset={0.25} darkness={0.45} />
      </EffectComposer>
    );
  }
  return (
    <EffectComposer multisampling={0} enableNormalPass={false}>
      <N8AO aoRadius={3} distanceFalloff={1.5} intensity={time === 'night' ? 1.5 : 2.6} quality="performance" halfRes />
      <Bloom
        mipmapBlur
        luminanceThreshold={time === 'day' ? 1.1 : 0.75}
        luminanceSmoothing={0.2}
        intensity={time === 'day' ? 0.25 : 1.1}
      />
      <SMAA />
      <Vignette offset={0.25} darkness={0.45} />
    </EffectComposer>
  );
}
