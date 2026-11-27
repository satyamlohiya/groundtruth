import earcut from 'earcut';
import { BufferAttribute, BufferGeometry, Color, MeshStandardMaterial, type IUniform } from 'three';
import { hash01, type Area, type World } from '@groundtruth/osm';
import { attachTextures, TEX, TEX_BUMP_GLSL, TEX_GLSL } from './textures';

/** Realistic, muted surface colours. Urban landuse is paving, not green. */
export const AREA_COLOURS: Record<Area['kind'], string> = {
  residential: '#8f8b84',
  commercial: '#959089',
  industrial: '#86837d',
  cemetery: '#5f7748',
  grass: '#62803f',
  park: '#5b7c3a',
  forest: '#41602e',
  sand: '#cdb98b',
  pitch: '#4f8a3c',
  parking: '#5c5e61',
  plaza: '#b3aa9c',
  water: '#2f5f7c',
};

/** Surface pattern ids for the ground shader. */
const PATTERN: Record<Area['kind'], number> = {
  residential: 1,
  commercial: 1,
  industrial: 1,
  plaza: 2,
  parking: 3,
  cemetery: 4,
  grass: 4,
  park: 4,
  pitch: 5,
  forest: 6,
  sand: 7,
  water: 0,
};

/** Flat polygons with vertex colours + a `pattern` attribute; water separately. */
export function buildAreas(areas: Area[]): { land: BufferGeometry; water: BufferGeometry } {
  const land: number[] = [];
  const landCol: number[] = [];
  const landPat: number[] = [];
  const water: number[] = [];
  const c = new Color();
  for (const a of areas) {
    const flat: number[] = [];
    const holes: number[] = [];
    for (const p of a.outer) flat.push(p[0], p[1]);
    for (const h of a.holes) {
      holes.push(flat.length / 2);
      for (const p of h) flat.push(p[0], p[1]);
    }
    const tris = earcut(flat, holes);
    c.set(AREA_COLOURS[a.kind]);
    const jitter = 0.95 + hash01(a.id, 5) * 0.08;
    const isWater = a.kind === 'water';
    for (let t = 0; t < tris.length; t += 3) {
      let i0 = tris[t]!;
      let i1 = tris[t + 1]!;
      const i2 = tris[t + 2]!;
      const ax = flat[i1 * 2]! - flat[i0 * 2]!;
      const az = flat[i1 * 2 + 1]! - flat[i0 * 2 + 1]!;
      const bx = flat[i2 * 2]! - flat[i0 * 2]!;
      const bz = flat[i2 * 2 + 1]! - flat[i0 * 2 + 1]!;
      if (az * bx - ax * bz < 0) [i0, i1] = [i1, i0];
      for (const i of [i0, i1, i2]) {
        (isWater ? water : land).push(flat[i * 2]!, 0, flat[i * 2 + 1]!);
        if (!isWater) {
          landCol.push(c.r * jitter, c.g * jitter, c.b * jitter);
          landPat.push(PATTERN[a.kind]);
        }
      }
    }
  }
  const mk = (p: number[]) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(p), 3));
    const normals = new Float32Array(p.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    g.setAttribute('normal', new BufferAttribute(normals, 3));
    return g;
  };
  const landGeo = mk(land);
  landGeo.setAttribute('color', new BufferAttribute(new Float32Array(landCol), 3));
  landGeo.setAttribute('pattern', new BufferAttribute(new Float32Array(landPat), 1));
  return { land: landGeo, water: mk(water) };
}

/** Is this a built-up area (paved ground by default) or open country (grass)? */
export function isUrban(world: World): boolean {
  const x = world.extent;
  const density = world.buildings.length / Math.max(1, (x.maxX - x.minX) * (x.maxZ - x.minZ));
  return density > 0.0012;
}

const NOISE = /* glsl */ `
varying vec3 vWorldPos;
float gHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float gNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(gHash(i), gHash(i + vec2(1, 0)), u.x), mix(gHash(i + vec2(0, 1)), gHash(i + vec2(1, 1)), u.x), u.y);
}
float gFbm(vec2 p) { float v = 0.0; float a = 0.5; for (int i = 0; i < 4; i++) { v += a * gNoise(p); p *= 2.03; a *= 0.5; } return v; }
`;

const WORLD_POS_VERTEX = (shader: { vertexShader: string }) => {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;')
    .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
};

/**
 * Ground + land-area material: vertex colour modulated by world-space noise and a per-surface
 * pattern (paving joints, parking bays, mown grass stripes, forest floor, sand ripples).
 * `defaultPattern` is used when the geometry has no `pattern` attribute (the base ground plane).
 */
export function createGroundMaterial(defaultPattern: number, baseColor?: string) {
  const m = new MeshStandardMaterial({
    vertexColors: !baseColor,
    color: baseColor ?? '#ffffff',
    roughness: 0.95,
    depthWrite: false,
  });
  m.onBeforeCompile = (shader) => {
    attachTextures(shader);
    WORLD_POS_VERTEX(shader);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\n${baseColor ? '' : 'attribute float pattern;'}\nvarying float vPattern;`,
      )
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvPattern = ${baseColor ? defaultPattern.toFixed(1) : 'pattern'};`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}\n${TEX_GLSL}\nvarying float vPattern;`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec2 p = vWorldPos.xz;
  float big = gFbm(p * 0.035);
  float fine = gNoise(p * 3.1);
  float pat = floor(vPattern + 0.5);
  float shade = 0.9 + big * 0.2;
  vec3 c = diffuseColor.rgb;
  float aa = fwidth(p.x) + fwidth(p.y);
  if (pat == 1.0 || pat == 2.0) {
    // Paving slabs (bigger slabs for urban blocks, small setts for plazas) with stains.
    float s = pat == 2.0 ? 0.9 : 1.8;
    vec2 g = abs(fract(p / s) - 0.5);
    float joint = (1.0 - smoothstep(0.46, 0.49, max(g.x, g.y))) ;
    joint = mix(1.0, joint, 1.0 - smoothstep(0.05, 0.25, aa));
    c *= (0.86 + 0.14 * joint) * (0.94 + fine * 0.08) * shade;
    c *= 1.0 - smoothstep(0.62, 0.8, gFbm(p * 0.12)) * 0.15;
  } else if (pat == 3.0) {
    // Asphalt car park with faded bay lines.
    float bay = 1.0 - smoothstep(0.03, 0.06, abs(fract(p.x / 2.6) - 0.5) - 0.44);
    float rowEdge = step(0.35, abs(fract(p.y / 11.0) - 0.5));
    c = mix(c * (0.9 + fine * 0.12) * shade, vec3(0.78), bay * rowEdge * 0.55 * (1.0 - smoothstep(0.05, 0.3, aa)));
  } else if (pat == 4.0 || pat == 5.0) {
    // Grass: patchy colour, dry spots, faint mowing stripes on pitches.
    float patches = gFbm(p * 0.08);
    c *= 0.82 + patches * 0.3 + fine * 0.06;
    c = mix(c, c * vec3(1.25, 1.12, 0.7), smoothstep(0.62, 0.85, gFbm(p * 0.05 + 7.0)) * 0.6);
    if (pat == 5.0) c *= 0.93 + 0.07 * step(0.5, fract(p.x / 5.0));
  } else if (pat == 6.0) {
    c *= 0.75 + gFbm(p * 0.25) * 0.4;
  } else if (pat == 7.0) {
    c *= 0.92 + sin(p.x * 1.7 + gNoise(p * 0.5) * 3.0) * 0.03 + fine * 0.05;
  } else {
    c *= shade * (0.94 + fine * 0.06);
  }
  if (uTexReady > 0.5 && pat > 0.5) {
    // Photo textures for the ground, tinted by the area colour; detail fades into the noise far away.
    float layer = pat < 1.5 ? ${TEX.sidewalk}.0 : pat < 2.5 ? ${TEX.cobbles}.0 : pat < 3.5 ? ${TEX.asphalt}.0
      : pat < 5.5 ? ${TEX.grass}.0 : pat < 6.5 ? ${TEX.dirt}.0 : ${TEX.sand}.0;
    gTexLayer = layer;
    gTexUV = p;
    gTexBump = 0.8;
    vec3 t = texTint(layer, p, c);
    c = pat > 5.5 && pat < 6.5 ? mix(t, texTint(${TEX.grass}.0, p * 0.7, c * 1.2), 0.35 * gFbm(p * 0.1)) : t;
  }
  diffuseColor.rgb = c;
}`,
      )
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${TEX_BUMP_GLSL}`);
  };
  m.customProgramCacheKey = () => `ground-tex-${defaultPattern}-${baseColor ?? 'vc'}`;
  return m;
}

export const waterUniforms: { uTime: IUniform<number> } = { uTime: { value: 0 } };

/** Water: dark, glossy, with moving ripples that pick up the environment reflections. */
export function createWaterMaterial() {
  const m = new MeshStandardMaterial({ color: '#244e66', roughness: 0.06, metalness: 0.15, depthWrite: false });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = waterUniforms.uTime;
    WORLD_POS_VERTEX(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${NOISE}\nuniform float uTime;`)
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec2 p = vWorldPos.xz;
  float e = 0.8;
  float h0 = gNoise(p * 0.12 + vec2(uTime * 0.12, uTime * 0.07)) + 0.5 * gNoise(p * 0.4 - vec2(uTime * 0.2, -uTime * 0.12));
  float hx = gNoise((p + vec2(e, 0.0)) * 0.12 + vec2(uTime * 0.12, uTime * 0.07)) + 0.5 * gNoise((p + vec2(e, 0.0)) * 0.4 - vec2(uTime * 0.2, -uTime * 0.12));
  float hz = gNoise((p + vec2(0.0, e)) * 0.12 + vec2(uTime * 0.12, uTime * 0.07)) + 0.5 * gNoise((p + vec2(0.0, e)) * 0.4 - vec2(uTime * 0.2, -uTime * 0.12));
  vec3 wn = normalize(vec3(-(hx - h0) * 0.35, 1.0, -(hz - h0) * 0.35));
  normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>\ndiffuseColor.rgb *= 0.85 + gFbm(vWorldPos.xz * 0.02) * 0.3;`,
      );
  };
  m.customProgramCacheKey = () => 'water-v1';
  return m;
}
