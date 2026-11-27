import {
  DataArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  SRGBColorSpace,
  Vector2,
  Vector4,
  type IUniform,
} from 'three';
import { BASE } from '@/lib/site';
import { trackedPromise } from '../load-progress';

/**
 * Facade kits: front-on facade photos generated with the local image model (tools/facades), cut
 * into bands (ground floor, one repeatable middle floor, top: cornice / mansard) and shopfronts.
 * Buildings in a region that has kits wear them instead of the procedural windows
 * (see createBuildingMaterial). Alpha = glass mask (lit windows at night, reflections).
 */

const MAX_LAYERS = 48;
const MAX_KITS = 12;

interface FacadeMeta {
  size: number;
  layers: { key: string; w: number; h: number }[];
  kits: { region: string; ground: string; mid: string; top: string }[];
  shops: { region: string; key: string }[];
}

export const facadeUniforms: {
  uFacTex: IUniform<DataArrayTexture | null>;
  uFacReady: IUniform<number>;
  /** Size in metres (w, h) of each layer. */
  uFacSize: IUniform<Vector2[]>;
  /** Per kit: ground, middle, top layer. */
  uFacKits: IUniform<Vector4[]>;
  uFacKitCount: IUniform<number>;
  /** First shopfront layer, count. */
  uFacShops: IUniform<Vector2>;
} = {
  uFacTex: { value: null },
  uFacReady: { value: 0 },
  uFacSize: { value: Array.from({ length: MAX_LAYERS }, () => new Vector2(4, 4)) },
  uFacKits: { value: Array.from({ length: MAX_KITS }, () => new Vector4()) },
  uFacKitCount: { value: 0 },
  uFacShops: { value: new Vector2(0, 0) },
};

export function attachFacades(shader: { uniforms: Record<string, IUniform> }) {
  Object.assign(shader.uniforms, facadeUniforms);
}

export const FACADE_GLSL = /* glsl */ `
uniform highp sampler2DArray uFacTex;
uniform float uFacReady;
uniform vec2 uFacSize[${MAX_LAYERS}];
uniform vec4 uFacKits[${MAX_KITS}];
uniform float uFacKitCount;
uniform vec2 uFacShops;
// Sample a band: uvc is continuous (u / width, y / height) so mip selection doesn't break at the
// wrap; v counts down from the top of the band (image rows start at the top).
vec4 facSample(float layer, vec2 uvc) {
  vec2 uv = vec2(fract(uvc.x), 1.0 - fract(uvc.y));
  return textureGrad(uFacTex, vec3(uv, layer), dFdx(uvc), -dFdy(uvc));
}
`;

let loading: Promise<boolean> | null = null;
let loadedFor: string | null = null;

/** Load the kits for a country (ISO code). Resolves false if there are none for it. */
export function loadFacades(country: string | undefined): Promise<boolean> {
  const region = (country ?? '').toUpperCase();
  if (loading && loadedFor === region) return loading;
  loadedFor = region;
  loading = (async () => {
    const res = await fetch(`${BASE}/textures/facades/facades.json`);
    if (!res.ok) return false;
    const meta = (await res.json()) as FacadeMeta;
    const kits = meta.kits.filter((k) => k.region === region).slice(0, MAX_KITS);
    if (kits.length === 0) {
      facadeUniforms.uFacReady.value = 0;
      return false;
    }
    const shops = meta.shops.filter((s) => s.region === region);
    // Only the layers this region uses, in a compact array.
    const keys = [...new Set([...kits.flatMap((k) => [k.ground, k.mid, k.top]), ...shops.map((s) => s.key)])].slice(0, MAX_LAYERS);
    const index = new Map(keys.map((k, i) => [k, i]));
    const N = meta.size;
    const data = new Uint8Array(N * N * 4 * keys.length);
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
    const images = await Promise.all(
      keys.map((k) => Promise.all([load(`${BASE}/textures/facades/${k}.jpg`), load(`${BASE}/textures/facades/${k}_m.jpg`)])),
    );
    images.forEach(([albedo, mask], layer) => {
      const off = layer * N * N * 4;
      if (!albedo) return;
      ctx.drawImage(albedo, 0, 0, N, N);
      data.set(ctx.getImageData(0, 0, N, N).data, off);
      if (mask) {
        ctx.drawImage(mask, 0, 0, N, N);
        const m = ctx.getImageData(0, 0, N, N).data;
        for (let i = 0; i < N * N; i++) data[off + i * 4 + 3] = m[i * 4]!;
      } else for (let i = 0; i < N * N; i++) data[off + i * 4 + 3] = 0;
    });
    for (const l of meta.layers) {
      const i = index.get(l.key);
      if (i !== undefined) facadeUniforms.uFacSize.value[i]!.set(l.w, l.h);
    }
    kits.forEach((k, i) => facadeUniforms.uFacKits.value[i]!.set(index.get(k.ground)!, index.get(k.mid)!, index.get(k.top)!, 0));
    facadeUniforms.uFacKitCount.value = kits.length;
    // Shop layers were added after the kit layers, contiguously.
    facadeUniforms.uFacShops.value.set(shops.length ? index.get(shops[0]!.key)! : 0, shops.length);
    const t = new DataArrayTexture(data, N, N, keys.length);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.colorSpace = SRGBColorSpace;
    t.needsUpdate = true;
    facadeUniforms.uFacTex.value = t;
    facadeUniforms.uFacReady.value = 1;
    return true;
  })().catch(() => {
    loading = null;
    return false;
  });
  return loading;
}
