import { AdditiveBlending, CanvasTexture, MeshBasicMaterial, SRGBColorSpace, type Texture } from 'three';

/**
 * Light falling on the ground at night, faked with additive decals: pools under street lamps,
 * spill in front of lit shop windows, headlight beams. Real lights are too expensive in numbers
 * (the scene keeps 6 lamp lights near the player); a soft glow texture laid on the ground reads
 * the same from the street. Drawn after the flat ground layers, never writing depth.
 */

let radial: Texture | null = null;
let linear: Texture | null = null;

/** White disc fading to black at the rim (smooth, a bright centre). */
export function radialGlow(): Texture {
  if (radial) return radial;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.7, 'rgba(255,255,255,0.15)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  radial = new CanvasTexture(c);
  radial.colorSpace = SRGBColorSpace;
  return radial;
}

/** Bright at v = 0, fading out by v = 1, softened at the sides (u = 0 / 1). */
export function linearGlow(): Texture {
  if (linear) return linear;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const g = c.getContext('2d')!;
  const img = g.createImageData(64, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 64; x++) {
      const v = y / 127;
      const u = Math.abs(x / 63 - 0.5) * 2;
      const a = Math.pow(1 - v, 1.6) * (1 - u * u);
      const k = (y * 64 + x) * 4;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = 255 * a;
      img.data[k + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  linear = new CanvasTexture(c);
  linear.colorSpace = SRGBColorSpace;
  // Canvas row 0 is the top: flip so v = 0 (bright) is the start of the beam.
  linear.flipY = false;
  return linear;
}

/** Additive glow material (starts invisible: drive `opacity` with the night). */
export function glowMaterial(map: Texture, color: string): MeshBasicMaterial {
  return new MeshBasicMaterial({
    map,
    color,
    transparent: true,
    opacity: 0,
    blending: AdditiveBlending,
    depthWrite: false,
    toneMapped: true,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    fog: true,
  });
}
