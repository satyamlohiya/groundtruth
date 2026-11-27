import { area, cleanRing, withOrientation } from './geom.ts';
import { assemblePolygons } from './multipolygon.ts';
import { Projection } from './projection.ts';
import { LEVEL_HEIGHT, parseColour, parseLength } from './tags.ts';
import type { OverpassResponse, Rect, Vec2 } from './types.ts';

export type RoofKind =
  | 'flat'
  | 'gabled'
  | 'hipped'
  | 'pyramidal'
  | 'dome'
  | 'onion'
  | 'cone'
  | 'skillion'
  | 'round';

/** A building (or building part) with the shape/colour detail OSM mappers add to landmarks. */
export interface DetailedBuilding {
  id: number;
  outer: Vec2[];
  holes: Vec2[][];
  /** Footprint centroid. */
  centre: Vec2;
  /** Wall bottom / top (roof starts at `height`), metres. */
  minHeight: number;
  height: number;
  roof: RoofKind;
  /** Roof rise above `height`. */
  roofHeight: number;
  /** Ridge/slope direction for gabled/skillion roofs: 'along' = ridge along the long side (default). */
  roofOrientation: 'along' | 'across';
  wallColour: string;
  roofColour: string;
  wallMaterial: string;
  roofMaterial: string;
}

/** Overpass query: only buildings worth detailing (parts, roof shapes, colours, materials) in a box. */
export function landmarkQuery(rect: Rect, proj: Projection): string {
  const sw = proj.toLatLon(rect.minX, rect.maxZ);
  const ne = proj.toLatLon(rect.maxX, rect.minZ);
  const b = `${sw.lat.toFixed(6)},${sw.lon.toFixed(6)},${ne.lat.toFixed(6)},${ne.lon.toFixed(6)}`;
  return `[out:json][timeout:25];
(
  way["building:part"](${b});
  relation["building:part"](${b});
  way["building"]["roof:shape"]["roof:shape"!="flat"](${b});
  relation["building"]["roof:shape"]["roof:shape"!="flat"](${b});
  way["building"]["building:colour"](${b});
  way["building"]["roof:colour"](${b});
  way["building"]["building:material"](${b});
  way["building"]["roof:material"](${b});
);
out body geom qt;`;
}

/** Colours for building:material / roof:material when no colour is tagged. */
const MATERIAL_COLOURS: Record<string, string> = {
  marble: '#efebe3',
  stone: '#cfc6b0',
  sandstone: '#d8c192',
  limestone: '#ddd5c0',
  granite: '#a19e98',
  brick: '#a4553f',
  plaster: '#e8e0d0',
  concrete: '#b3b0a9',
  glass: '#6f8ea8',
  metal: '#9aa3ab',
  steel: '#9aa3ab',
  copper: '#5f9e86', // verdigris
  gold: '#d4af37',
  wood: '#8a6a4a',
  timber_framing: '#e9dfc9',
  roof_tiles: '#a5543a',
  tile: '#a5543a',
  tiles: '#a5543a',
  slate: '#4b5059',
  thatch: '#a88d5a',
  tar_paper: '#3d3d3d',
  zinc: '#8f979c',
  lead: '#7d8187',
  asphalt: '#4a4a4a',
};

const ROOFS: Record<string, RoofKind> = {
  flat: 'flat',
  gabled: 'gabled',
  hipped: 'hipped',
  'half-hipped': 'hipped',
  side_hipped: 'hipped',
  mansard: 'hipped',
  gambrel: 'gabled',
  saltbox: 'gabled',
  pyramidal: 'pyramidal',
  dome: 'dome',
  onion: 'onion',
  cone: 'cone',
  conical: 'cone',
  spire: 'cone',
  skillion: 'skillion',
  round: 'round',
  'round-hipped': 'dome',
};

function num(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const n = Number.parseFloat(v.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

function widthOf(ring: Vec2[]): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return Math.min(maxX - minX, maxZ - minZ);
}

function detailFrom(id: number, tags: Record<string, string>, outer: Vec2[], holes: Vec2[][]): DetailedBuilding | undefined {
  if (outer.length < 3 || area(outer) < 2) return undefined;
  if (tags.location === 'underground' || tags['building:part'] === 'no') return undefined;
  const roof = ROOFS[tags['roof:shape'] ?? 'flat'] ?? 'flat';
  // Only buildings with a real shape are worth replacing; plain ones keep the regular building
  // (with windows and doors) even if they're tagged with a colour or material.
  const special = ['marble', 'glass', 'gold', 'copper'].includes((tags['building:material'] ?? '').toLowerCase());
  const raised = (parseLength(tags.min_height) ?? 0) > 0.5 || (num(tags['building:min_level']) ?? 0) > 0;
  if (roof === 'flat' && !raised && !special) return undefined;
  const w = widthOf(outer);
  const levels = num(tags['building:levels']);
  const roofLevels = num(tags['roof:levels']) ?? 0;
  let total = parseLength(tags.height) ?? parseLength(tags['building:height']);
  let roofHeight = parseLength(tags['roof:height']) ?? (roofLevels ? roofLevels * LEVEL_HEIGHT : undefined);
  if (roofHeight === undefined) {
    roofHeight =
      roof === 'flat'
        ? 0
        : roof === 'dome' || roof === 'round'
          ? w * 0.5
          : roof === 'onion'
            ? w * 1.1
            : roof === 'cone'
              ? w * 1.6
              : roof === 'pyramidal'
                ? w * 0.6
                : Math.min(w * 0.45, 5);
  }
  if (total === undefined) total = (levels ?? (tags['building:part'] ? 1 : 3)) * LEVEL_HEIGHT + roofHeight;
  const minHeight = parseLength(tags.min_height) ?? (num(tags['building:min_level']) ?? 0) * LEVEL_HEIGHT;
  // `height` in OSM is the top of the roof: walls stop where the roof starts.
  const wallTop = Math.max(minHeight, total - roofHeight);
  const wallMaterial = (tags['building:material'] ?? '').toLowerCase();
  const roofMaterial = (tags['roof:material'] ?? '').toLowerCase();
  const wallColour = parseColour(tags['building:colour'] ?? tags.colour) ?? MATERIAL_COLOURS[wallMaterial] ?? '#d9d2c3';
  const roofColour =
    parseColour(tags['roof:colour']) ??
    MATERIAL_COLOURS[roofMaterial] ??
    (roof === 'flat' ? wallColour : roof === 'dome' || roof === 'onion' ? wallColour : '#8a5a44');
  let cx = 0;
  let cz = 0;
  for (const p of outer) {
    cx += p[0];
    cz += p[1];
  }
  return {
    id,
    centre: [cx / outer.length, cz / outer.length],
    outer: withOrientation(outer, true),
    holes: holes.map((h) => withOrientation(h, false)),
    minHeight,
    height: wallTop,
    roof,
    roofHeight: Math.max(0, Math.min(roofHeight, 200)),
    roofOrientation: tags['roof:orientation'] === 'across' ? 'across' : 'along',
    wallColour,
    roofColour,
    wallMaterial,
    roofMaterial,
  };
}

/** Parse the landmark query result; keeps only buildings whose centroid is inside `rect`. */
export function parseLandmarks(data: OverpassResponse, proj: Projection, rect: Rect): DetailedBuilding[] {
  const out: DetailedBuilding[] = [];
  const toLocal = (g: ({ lat: number; lon: number } | null)[] | undefined): Vec2[] =>
    (g ?? []).filter((x): x is { lat: number; lon: number } => x !== null).map((x) => proj.toLocal(x.lat, x.lon));
  const inRect = (ring: Vec2[]) => {
    let x = 0;
    let z = 0;
    for (const p of ring) {
      x += p[0];
      z += p[1];
    }
    x /= ring.length;
    z /= ring.length;
    return x >= rect.minX && x < rect.maxX && z >= rect.minZ && z < rect.maxZ;
  };
  for (const el of data.elements) {
    const tags = el.tags ?? {};
    if (el.type === 'way') {
      if (el.nodes.length < 4 || el.nodes[0] !== el.nodes[el.nodes.length - 1]) continue;
      const ring = cleanRing(toLocal(el.geometry));
      if (!inRect(ring)) continue;
      const d = detailFrom(el.id, tags, ring, []);
      if (d) out.push(d);
    } else if (el.type === 'relation') {
      const outers: Vec2[][] = [];
      const inners: Vec2[][] = [];
      for (const m of el.members) {
        if (m.type !== 'way' || !m.geometry) continue;
        (m.role === 'inner' ? inners : outers).push(toLocal(m.geometry));
      }
      for (const poly of assemblePolygons(outers, inners)) {
        if (!inRect(poly.outer)) continue;
        const d = detailFrom(el.id, tags, poly.outer, poly.holes);
        if (d) out.push(d);
      }
    }
  }
  return out;
}
