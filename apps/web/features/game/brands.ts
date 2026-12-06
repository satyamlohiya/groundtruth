import type { Poi } from '@groundtruth/osm';

/**
 * Chain-store brands for shop signs: the map gives a place's name and kind, the Name Suggestion
 * Index (public/data/brands.json, built by `node tools/shop-brands/build.ts`) turns a name like
 * "McDonald's" + fast_food into a brand, and Wikimedia Commons serves its logo (CORS-enabled thumbs).
 */

interface BrandFile {
  v: 1;
  nsi: string;
  /** [label, Commons path "a/ab/File.svg"]. */
  brands: [string, string][];
  /** nameKey -> [brand index, OSM value (fast_food, supermarket...), ISO countries (absent = anywhere)]. */
  names: Record<string, [number, string, string[]?][]>;
}

export interface Brand {
  id: number;
  name: string;
  /** Commons path "a/ab/File.svg". */
  logo: string;
}

export type BrandIndex = BrandFile;

/** Lower case, no accents, letters and digits only (same as tools/shop-brands/build.ts). */
export const nameKey = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]/gu, '');

const FOOD = /^(restaurant|fast_food|cafe|bar|pub|beer|ice_cream|bakery|food_court|coffee|deli|pastry|confectionery)$/;

let indexP: Promise<BrandIndex | null> | null = null;
/** The brand index (fetched once per session; null if it can't be loaded: signs then stay generic). */
export function loadBrands(): Promise<BrandIndex | null> {
  indexP ??= fetch('/data/brands.json')
    .then((r) => (r.ok ? (r.json() as Promise<BrandFile>) : null))
    .catch(() => null);
  return indexP;
}

/**
 * The brand of a place, if its name is a known chain sold in this country.
 * Exact name first; then the name with words dropped from the end ("Tesco Express Camden" -> "Tesco
 * Express"), which must also be the same kind of place.
 */
export function matchBrand(idx: BrandIndex, poi: Pick<Poi, 'name' | 'sub' | 'cls'>, country?: string): Brand | undefined {
  const cc = country?.toLowerCase();
  const words = poi.name.split(/\s+/);
  for (let n = words.length; n >= 1; n--) {
    const key = nameKey(words.slice(0, n).join(' '));
    if (key.length < (n === words.length ? 2 : 4)) break;
    const list = idx.names[key];
    if (!list) continue;
    let best: [number, number] | undefined;
    for (const [b, value, ccs] of list) {
      if (ccs && (!cc || !ccs.includes(cc))) continue;
      const same = value === poi.sub || value === poi.cls;
      // A different kind of place only on an exact, distinctive name, and food for food
      // (a "Shell" café is not the oil company; a Starbucks tagged as a restaurant still is Starbucks).
      if (!same && (n < words.length || key.length < 5 || FOOD.test(value) !== FOOD.test(poi.sub || poi.cls))) continue;
      const score = (same ? 2 : 0) + (ccs ? 1 : 0);
      if (!best || score > best[1]) best = [b, score];
    }
    if (best) {
      const [name, logo] = idx.brands[best[0]]!;
      return { id: best[0], name, logo };
    }
  }
  return undefined;
}

let current: { idx: BrandIndex; country?: string } | null = null;

/** Load the brand index for a world in this country (call before the scene is built; never throws). */
export async function prepareBrands(country?: string) {
  const idx = await loadBrands();
  current = idx ? { idx, country } : null;
}

/** The brand of a place in the current world (see prepareBrands). */
export const brandOf = (poi: Pick<Poi, 'name' | 'sub' | 'cls'>): Brand | undefined => (current ? matchBrand(current.idx, poi, current.country) : undefined);

/** A loaded logo: the image plus colours picked from it. */
export interface Logo {
  img: HTMLImageElement;
  /** Width / height. */
  aspect: number;
  /** The brand's main colour (most common saturated colour), if the logo has one. */
  colour?: string;
  /** Light ink (white / pale on transparent): needs a dark backing to show. */
  light: boolean;
}

const commons = 'https://upload.wikimedia.org/wikipedia/commons';
/** Wikimedia serves thumbnails at standard widths only (120, 250, 330, ...). */
function logoUrls(path: string): string[] {
  const parts = path.split('/');
  const file = encodeURIComponent(parts.pop()!);
  const dir = parts.join('/');
  const vector = /\.svg$/i.test(path);
  const thumb = `${commons}/thumb/${dir}/${file}/250px-${file}${vector ? '.png' : ''}`;
  // Raster originals smaller than 250 px have no 250 px thumb: fall back to the original.
  return vector ? [thumb] : [thumb, `${commons}/${dir}/${file}`];
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(url));
    img.src = url;
  });
}

function analyse(img: HTMLImageElement): Logo {
  const S = 32;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, S, S);
  const px = ctx.getImageData(0, 0, S, S).data;
  // Hue buckets of saturated pixels; count of opaque and near-white pixels.
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  let opaque = 0;
  let lum = 0;
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3]!;
    if (a < 140) continue;
    const r = px[i]!;
    const g = px[i + 1]!;
    const b = px[i + 2]!;
    opaque++;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    lum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const sat = max === 0 ? 0 : (max - min) / max;
    if (sat < 0.4 || max < 60) continue;
    const h = max === r ? ((g - b) / (max - min) + 6) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
    const k = Math.round(h * 2) % 12;
    const e = buckets.get(k) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++;
    e.r += r;
    e.g += g;
    e.b += b;
    buckets.set(k, e);
  }
  let top: { n: number; r: number; g: number; b: number } | undefined;
  for (const e of buckets.values()) if (!top || e.n > top.n) top = e;
  const hex = (v: number) => Math.round(v).toString(16).padStart(2, '0');
  const colour = top && top.n >= Math.max(6, opaque * 0.06) ? `#${hex(top.r / top.n)}${hex(top.g / top.n)}${hex(top.b / top.n)}` : undefined;
  return { img, aspect: img.naturalWidth / Math.max(1, img.naturalHeight), colour, light: opaque > 0 && lum / opaque > 0.72 };
}

const logos = new Map<string, Promise<Logo | null>>();
/** A brand's logo, loaded once per session (null when Commons has no usable image). */
export function loadLogo(path: string): Promise<Logo | null> {
  let p = logos.get(path);
  if (!p) {
    p = (async () => {
      for (const url of logoUrls(path)) {
        try {
          const img = await loadImage(url);
          if (img.naturalWidth > 0) return analyse(img);
        } catch {
          // try the next url
        }
      }
      return null;
    })();
    logos.set(path, p);
  }
  return p;
}

/** Relative luminance 0..1 of a #rrggbb colour. */
export function luminance(hex: string) {
  const v = parseInt(hex.slice(1), 16);
  const ch = (x: number) => {
    const c = x / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch((v >> 16) & 255) + 0.7152 * ch((v >> 8) & 255) + 0.0722 * ch(v & 255);
}
