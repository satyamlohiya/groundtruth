import { BlendFunction, Effect } from 'postprocessing';
import { Uniform, Vector3 } from 'three';

/**
 * Cinematic colour grade, applied after tone mapping: exposure-free "look" controls in the spirit of
 * a film LUT. Lift / gamma / gain per channel (shadows, mids, highlights), white-balance warmth,
 * contrast around mid grey, saturation (with a little extra in the mids so skin and paint pop but
 * the sky doesn't go neon), and a soft vignette-free highlight roll-off.
 */
const fragment = /* glsl */ `
uniform vec3 lift;
uniform vec3 gammaV;
uniform vec3 gain;
uniform float contrast;
uniform float saturation;
uniform float warmth;

vec3 lgg(vec3 c) {
  c = clamp(c * gain + lift * (1.0 - c), 0.0, 1.0);
  return pow(c, 1.0 / max(gammaV, vec3(1e-3)));
}

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = inputColor.rgb;
  // White balance: warm pushes red/yellow, pulls blue (and the reverse for cool).
  c *= vec3(1.0 + 0.06 * warmth, 1.0 + 0.015 * warmth, 1.0 - 0.07 * warmth);
  c = lgg(c);
  // Contrast around mid grey in a perceptual-ish space.
  c = (c - 0.5) * contrast + 0.5;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float midBoost = 1.0 - abs(l - 0.5) * 1.2;
  c = mix(vec3(l), c, saturation * (1.0 + 0.12 * midBoost));
  outputColor = vec4(clamp(c, 0.0, 1.0), inputColor.a);
}
`;

export interface GradeParams {
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
  contrast: number;
  saturation: number;
  warmth: number;
}

export class GradeEffect extends Effect {
  constructor(p: GradeParams) {
    super('GradeEffect', fragment, {
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, Uniform>([
        ['lift', new Uniform(new Vector3(...p.lift))],
        ['gammaV', new Uniform(new Vector3(...p.gamma))],
        ['gain', new Uniform(new Vector3(...p.gain))],
        ['contrast', new Uniform(p.contrast)],
        ['saturation', new Uniform(p.saturation)],
        ['warmth', new Uniform(p.warmth)],
      ]),
    });
  }

  set(p: GradeParams) {
    (this.uniforms.get('lift')!.value as Vector3).set(...p.lift);
    (this.uniforms.get('gammaV')!.value as Vector3).set(...p.gamma);
    (this.uniforms.get('gain')!.value as Vector3).set(...p.gain);
    this.uniforms.get('contrast')!.value = p.contrast;
    this.uniforms.get('saturation')!.value = p.saturation;
    this.uniforms.get('warmth')!.value = p.warmth;
  }
}

/** Looks per time of day (tuned against Khronos PBR Neutral tone mapping). */
export const GRADES: Record<'day' | 'dusk' | 'night', GradeParams> = {
  // Bright Californian afternoon: slightly warm, punchy but not crushed, teal-leaning shadows.
  day: { lift: [0.012, 0.014, 0.022], gamma: [1.04, 1.02, 1.0], gain: [1.04, 1.02, 0.99], contrast: 1.05, saturation: 1.12, warmth: 0.25 },
  // Golden hour: strong warmth, lifted amber shadows, softer contrast.
  dusk: { lift: [0.03, 0.015, 0.0], gamma: [1.05, 1.0, 0.94], gain: [1.12, 1.0, 0.86], contrast: 1.08, saturation: 1.15, warmth: 0.9 },
  // Night: cool blue shadows, warm lights stay warm, deeper blacks.
  night: { lift: [0.012, 0.014, 0.024], gamma: [1.02, 1.03, 1.06], gain: [1.08, 1.04, 1.0], contrast: 1.06, saturation: 0.95, warmth: 0.05 },
};

/** Linear exposure before tone mapping (the composer turns the renderer's own exposure off). */
export class ExposureEffect extends Effect {
  constructor(exposure = 1) {
    super(
      'ExposureEffect',
      /* glsl */ `uniform float exposure;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  outputColor = vec4(inputColor.rgb * exposure, inputColor.a);
}`,
      { blendFunction: BlendFunction.NORMAL, uniforms: new Map([['exposure', new Uniform(exposure)]]) },
    );
  }

  set exposure(v: number) {
    this.uniforms.get('exposure')!.value = v;
  }
}

export const EXPOSURE: Record<'day' | 'dusk' | 'night', number> = { day: 1.0, dusk: 1.1, night: 1.9 };
