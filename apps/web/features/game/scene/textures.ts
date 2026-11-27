import {
  DataArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Vector3,
  type IUniform,
} from 'three';
import { BASE } from '@/lib/site';
import { trackedPromise } from '../load-progress';

/**
 * Surface textures (tools/textures, `pnpm textures`): real photo-scanned materials from Poly Haven
 * (CC0) where available, otherwise generated with the local Z-Image Turbo model and made
 * tileable. All layers live in two texture arrays so every shader can pick a surface by index;
 * the normal array's alpha holds the scan's roughness (255 where a layer has none).
 */
export const TEX_KEYS = [
  'brick_red',
  'brick_yellow',
  'plaster_white',
  'plaster_warm',
  'concrete',
  'stone_blocks',
  'metal_cladding',
  'roof_terracotta',
  'roof_slate',
  'roof_flat',
  'asphalt',
  'sidewalk',
  'cobbles',
  'grass',
  'dirt',
  'sand',
  'marble',
  'wood',
] as const;
export type TexKey = (typeof TEX_KEYS)[number];
export const TEX = Object.fromEntries(TEX_KEYS.map((k, i) => [k, i])) as Record<TexKey, number>;
const LAYERS = TEX_KEYS.length;

/** Shared by every material that uses the textures; filled in once they've loaded. */
export const texUniforms: {
  uAlbedo: IUniform<DataArrayTexture | null>;
  uNormalTex: IUniform<DataArrayTexture | null>;
  uTexReady: IUniform<number>;
  uTexAvg: IUniform<Vector3[]>;
  uTexMetres: IUniform<number[]>;
  uTexRoughAvg: IUniform<number[]>;
} = {
  uAlbedo: { value: null },
  uNormalTex: { value: null },
  uTexReady: { value: 0 },
  uTexAvg: { value: TEX_KEYS.map(() => new Vector3(0.5, 0.5, 0.5)) },
  uTexMetres: { value: TEX_KEYS.map(() => 4) },
  uTexRoughAvg: { value: TEX_KEYS.map(() => 1) },
};

/** Add the texture uniforms to a shader in onBeforeCompile. */
export function attachTextures(shader: { uniforms: Record<string, IUniform> }) {
  Object.assign(shader.uniforms, texUniforms);
}

/**
 * GLSL helpers (put after `#include <common>` in a fragment shader):
 * - texTint(layer, uvMetres, tint): albedo with the texture's average colour replaced by `tint`,
 *   so one brick photo serves every brick colour.
 * - texBump(layer, uvMetres, N, strength): normal perturbed by the layer's normal map, using a
 *   screen-space tangent frame (no tangents needed). Call where `normal` is defined.
 * - texRough(layer, uvMetres): the scan's roughness relative to its average (1 = average), to
 *   scale a material's roughnessFactor (TEX_BUMP_GLSL does this for the layer in gTexLayer).
 */
export const TEX_GLSL = /* glsl */ `
uniform highp sampler2DArray uAlbedo;
uniform highp sampler2DArray uNormalTex;
uniform float uTexReady;
uniform vec3 uTexAvg[${LAYERS}];
uniform float uTexMetres[${LAYERS}];
uniform float uTexRoughAvg[${LAYERS}];
float gTexLayer = -1.0;
vec2 gTexUV = vec2(0.0);
float gTexBump = 0.0;
vec3 texSample(float layer, vec2 uvm) {
  int i = int(layer + 0.5);
  return texture(uAlbedo, vec3(uvm / uTexMetres[i], layer)).rgb;
}
vec3 texTint(float layer, vec2 uvm, vec3 tint) {
  int i = int(layer + 0.5);
  vec3 avg = max(uTexAvg[i], vec3(0.03));
  vec3 t = texture(uAlbedo, vec3(uvm / uTexMetres[i], layer)).rgb / avg;
  // Anti-tiling: the same texture, ~4.3x larger and turned, modulates the brightness, so a
  // 1-3 m scan doesn't show as a repeating pattern across a whole wall or road.
  vec2 big = mat2(0.8, -0.6, 0.6, 0.8) * uvm / (uTexMetres[i] * 4.3);
  float macro = dot(texture(uAlbedo, vec3(big, layer)).rgb / avg, vec3(0.3333));
  return t * mix(1.0, macro, 0.45) * tint;
}
float texRough(float layer, vec2 uvm) {
  int i = int(layer + 0.5);
  return texture(uNormalTex, vec3(uvm / uTexMetres[i], layer)).a / max(uTexRoughAvg[i], 0.05);
}
vec3 texBump(float layer, vec2 uvm, vec3 N, vec3 viewPos, float strength) {
  int i = int(layer + 0.5);
  vec2 uv = uvm / uTexMetres[i];
  vec3 m = texture(uNormalTex, vec3(uv, layer)).xyz * 2.0 - 1.0;
  m.xy *= strength;
  vec3 dp1 = dFdx(viewPos);
  vec3 dp2 = dFdy(viewPos);
  vec2 duv1 = dFdx(uv);
  vec2 duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, N);
  vec3 dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float inv = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12));
  return normalize(mat3(T * inv, B * inv, N) * normalize(m));
}
`;

/** Apply the bump stored in gTexLayer/gTexUV/gTexBump (inject after <normal_fragment_maps>). */
export const TEX_BUMP_GLSL = /* glsl */ `
if (uTexReady > 0.5 && gTexLayer >= 0.0 && gTexBump > 0.001) {
  // Fade the bump at grazing angles, where a flat normal map sparkles instead of looking rough.
  float facing = abs(dot(normalize(normal), normalize(vViewPosition)));
  normal = texBump(gTexLayer, gTexUV, normal, -vViewPosition, gTexBump * smoothstep(0.08, 0.45, facing));
  // Scanned roughness: grout and worn stone matte, polished spots glossy, around the material's own value.
  roughnessFactor = clamp(roughnessFactor * mix(1.0, texRough(gTexLayer, gTexUV), min(gTexBump, 1.0)), 0.04, 1.0);
}
`;

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

let loading: Promise<void> | null = null;

/** Load all layers once (images from public/textures); materials switch over when ready. */
export function loadSurfaceTextures(): Promise<void> {
  loading ??= (async () => {
    const metaRes = await fetch(`${BASE}/textures/textures.json`);
    if (!metaRes.ok) return;
    const meta = (await metaRes.json()) as { size: number; textures: { key: string; metres: number; source?: string }[] };
    const N = meta.size;
    const albedo = new Uint8Array(N * N * 4 * LAYERS);
    const normal = new Uint8Array(N * N * 4 * LAYERS);
    const canvas = document.createElement('canvas');
    canvas.width = N;
    canvas.height = N;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const load = (src: string) =>
      trackedPromise(
        src,
        new Promise<HTMLImageElement | null>((resolve) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => resolve(null);
          img.src = src;
        }),
      );
    await Promise.all(
      TEX_KEYS.map(async (key, layer) => {
        const m = meta.textures.find((t) => t.key === key);
        const scan = m?.source?.startsWith('polyhaven:');
        const [a, n, r] = await Promise.all([
          load(`${BASE}/textures/${key}.jpg`),
          load(`${BASE}/textures/${key}_n.jpg`),
          scan ? load(`${BASE}/textures/${key}_r.jpg`) : Promise.resolve(null),
        ]);
        if (m) texUniforms.uTexMetres.value[layer] = m.metres;
        return { layer, a, n, r };
      }),
    ).then((list) => {
      for (const { layer, a, n, r } of list) {
        const off = layer * N * N * 4;
        if (a) {
          ctx.drawImage(a, 0, 0, N, N);
          const d = ctx.getImageData(0, 0, N, N).data;
          albedo.set(d, off);
          // Average colour in linear space (what the shader sees after sRGB decoding).
          let r = 0;
          let g = 0;
          let b = 0;
          for (let i = 0; i < d.length; i += 4 * 7) {
            r += srgbToLinear(d[i]! / 255);
            g += srgbToLinear(d[i + 1]! / 255);
            b += srgbToLinear(d[i + 2]! / 255);
          }
          const count = Math.ceil(d.length / (4 * 7));
          texUniforms.uTexAvg.value[layer]!.set(r / count, g / count, b / count);
        } else albedo.fill(128, off, off + N * N * 4);
        if (n) {
          ctx.drawImage(n, 0, 0, N, N);
          normal.set(ctx.getImageData(0, 0, N, N).data, off);
          if (r) {
            // Roughness into the normal map's alpha (unused otherwise).
            ctx.drawImage(r, 0, 0, N, N);
            const d = ctx.getImageData(0, 0, N, N).data;
            let sum = 0;
            for (let i = 0; i < d.length; i += 4) {
              normal[off + i + 3] = d[i]!;
              sum += d[i]!;
            }
            texUniforms.uTexRoughAvg.value[layer] = sum / (d.length / 4) / 255;
          }
        } else {
          for (let i = off; i < off + N * N * 4; i += 4) {
            normal[i] = 128;
            normal[i + 1] = 128;
            normal[i + 2] = 255;
            normal[i + 3] = 255;
          }
        }
      }
    });
    const make = (data: Uint8Array, srgb: boolean) => {
      const t = new DataArrayTexture(data, N, N, LAYERS);
      t.wrapS = t.wrapT = RepeatWrapping;
      t.minFilter = LinearMipmapLinearFilter;
      t.magFilter = LinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = 8;
      t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
      t.needsUpdate = true;
      return t;
    };
    texUniforms.uAlbedo.value = make(albedo, true);
    texUniforms.uNormalTex.value = make(normal, false);
    texUniforms.uTexReady.value = 1;
  })().catch(() => {
    loading = null;
  });
  return loading;
}
