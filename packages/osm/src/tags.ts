import { hash01 } from './geom.ts';
import type { AreaKind, BuildingKind, RoadKind, WaterClass } from './types.ts';

type Tags = Record<string, string>;

/** Parse "12", "12 m", "12.5m", "40'" into metres. */
export function parseLength(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*(m|ft|')?\s*$/i.exec(v);
  if (!m) return undefined;
  const n = Number(m[1]!.replace(',', '.'));
  if (!Number.isFinite(n)) return undefined;
  return m[2] && /ft|'/i.test(m[2]) ? n * 0.3048 : n;
}

function parseNum(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const n = Number.parseFloat(v.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

const KIND_BY_BUILDING: Record<string, BuildingKind> = {
  house: 'house',
  detached: 'house',
  semidetached_house: 'house',
  terrace: 'house',
  bungalow: 'house',
  farm: 'house',
  residential: 'residential',
  apartments: 'residential',
  dormitory: 'residential',
  hotel: 'commercial',
  commercial: 'commercial',
  office: 'commercial',
  retail: 'commercial',
  supermarket: 'commercial',
  industrial: 'industrial',
  warehouse: 'industrial',
  factory: 'industrial',
  manufacture: 'industrial',
  hangar: 'industrial',
  school: 'civic',
  university: 'civic',
  college: 'civic',
  hospital: 'civic',
  public: 'civic',
  civic: 'civic',
  government: 'civic',
  train_station: 'civic',
  church: 'religious',
  cathedral: 'religious',
  chapel: 'religious',
  mosque: 'religious',
  temple: 'religious',
  synagogue: 'religious',
  shrine: 'religious',
  garage: 'small',
  garages: 'small',
  shed: 'small',
  hut: 'small',
  kiosk: 'small',
  roof: 'small',
  carport: 'small',
  cabin: 'small',
  toilets: 'small',
};

export function buildingKind(tags: Tags): BuildingKind {
  return KIND_BY_BUILDING[tags.building ?? ''] ?? 'other';
}

const DEFAULT_LEVELS: Record<BuildingKind, [min: number, max: number]> = {
  house: [1, 2],
  residential: [3, 7],
  commercial: [2, 8],
  industrial: [1, 2],
  civic: [2, 4],
  religious: [2, 4],
  small: [1, 1],
  other: [1, 4],
};

export const LEVEL_HEIGHT = 3.2;

/** Wall top/bottom heights from height, levels and min_height tags (or a stable guess). */
export function buildingHeights(
  id: number,
  tags: Tags,
  footprintArea: number,
): { height: number; minHeight: number; levels: number } {
  const kind = buildingKind(tags);
  const roofLevels = parseNum(tags['roof:levels']) ?? 0;
  const levelsTag = parseNum(tags['building:levels']);
  let height = parseLength(tags.height) ?? parseLength(tags['building:height']);
  let levels = levelsTag;
  if (height === undefined) {
    if (levels === undefined) {
      const [lo, hi] = DEFAULT_LEVELS[kind];
      // Big footprints in unknown buildings are usually taller blocks.
      const bias = kind === 'other' && footprintArea > 600 ? 2 : 0;
      levels = Math.round(lo + bias + hash01(id, 7) * (hi - lo));
    }
    height = (levels + roofLevels * 0.5) * LEVEL_HEIGHT + (kind === 'religious' ? 4 : 0.6);
  }
  levels ??= Math.max(1, Math.round(height / LEVEL_HEIGHT));
  const minLevel = parseNum(tags['building:min_level']);
  let minHeight = parseLength(tags.min_height) ?? (minLevel !== undefined ? minLevel * LEVEL_HEIGHT : 0);
  height = Math.min(Math.max(height, 2.5), 600);
  if (minHeight >= height - 0.5) minHeight = 0;
  return { height, minHeight, levels: Math.max(1, Math.round(levels)) };
}

export function parseColour(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return NAMED_COLOURS[s];
}

const NAMED_COLOURS: Record<string, string> = {
  white: '#f2f0ea',
  black: '#2a2a2a',
  grey: '#9a9a9a',
  gray: '#9a9a9a',
  silver: '#c0c0c0',
  red: '#a8483e',
  brown: '#8a5a3c',
  maroon: '#7a2e2a',
  beige: '#d9c9a3',
  tan: '#cdb38b',
  yellow: '#e6c86e',
  orange: '#d98a4a',
  pink: '#d9a0a0',
  green: '#7a9a6a',
  lightgreen: '#a8c8a0',
  blue: '#6a86a8',
  lightblue: '#a8c0d8',
  cream: '#efe6cc',
  sandstone: '#cfb98a',
  brick: '#a4553f',
};

interface RoadSpec {
  kind: RoadKind;
  width: number;
  lanes: number;
  speedKmh: number;
  drivable: boolean;
  sidewalk: boolean;
}

/**
 * Sidewalk width (each side) for a carriageway `width` m wide: narrow residential streets get
 * narrow pavements (1.2 m), big roads up to 1.9 m. Scaled to the road so the street reads as a
 * road with pavements, not a plaza with a lane in it.
 */
export const sidewalkWidth = (width: number) => Math.min(1.9, Math.max(1.2, width * 0.17));

/** A road's pavement width per side: measured from its street when known, else from its width. */
export const roadSidewalk = (r: { width: number; sidewalkWidth?: number }) => r.sidewalkWidth ?? sidewalkWidth(r.width);

const ROADS: Record<string, RoadSpec> = {
  motorway: { kind: 'motorway', width: 14, lanes: 4, speedKmh: 100, drivable: true, sidewalk: false },
  motorway_link: { kind: 'motorway', width: 7, lanes: 1, speedKmh: 60, drivable: true, sidewalk: false },
  trunk: { kind: 'trunk', width: 12, lanes: 4, speedKmh: 80, drivable: true, sidewalk: false },
  trunk_link: { kind: 'trunk', width: 7, lanes: 1, speedKmh: 50, drivable: true, sidewalk: false },
  primary: { kind: 'primary', width: 11, lanes: 2, speedKmh: 50, drivable: true, sidewalk: true },
  primary_link: { kind: 'primary', width: 7, lanes: 1, speedKmh: 40, drivable: true, sidewalk: true },
  secondary: { kind: 'secondary', width: 9.5, lanes: 2, speedKmh: 50, drivable: true, sidewalk: true },
  secondary_link: { kind: 'secondary', width: 6.5, lanes: 1, speedKmh: 40, drivable: true, sidewalk: true },
  tertiary: { kind: 'tertiary', width: 8, lanes: 2, speedKmh: 40, drivable: true, sidewalk: true },
  tertiary_link: { kind: 'tertiary', width: 6, lanes: 1, speedKmh: 40, drivable: true, sidewalk: true },
  residential: { kind: 'residential', width: 6.5, lanes: 2, speedKmh: 30, drivable: true, sidewalk: true },
  unclassified: { kind: 'residential', width: 6.5, lanes: 2, speedKmh: 40, drivable: true, sidewalk: true },
  road: { kind: 'residential', width: 6, lanes: 2, speedKmh: 30, drivable: true, sidewalk: true },
  living_street: { kind: 'living', width: 5, lanes: 1, speedKmh: 15, drivable: true, sidewalk: false },
  service: { kind: 'service', width: 4.5, lanes: 1, speedKmh: 20, drivable: true, sidewalk: false },
  track: { kind: 'track', width: 3.5, lanes: 1, speedKmh: 20, drivable: false, sidewalk: false },
  pedestrian: { kind: 'path', width: 5, lanes: 0, speedKmh: 5, drivable: false, sidewalk: false },
  footway: { kind: 'path', width: 2, lanes: 0, speedKmh: 5, drivable: false, sidewalk: false },
  path: { kind: 'path', width: 1.8, lanes: 0, speedKmh: 5, drivable: false, sidewalk: false },
  cycleway: { kind: 'path', width: 2.2, lanes: 0, speedKmh: 5, drivable: false, sidewalk: false },
  bridleway: { kind: 'path', width: 2, lanes: 0, speedKmh: 5, drivable: false, sidewalk: false },
  steps: { kind: 'path', width: 2, lanes: 0, speedKmh: 3, drivable: false, sidewalk: false },
};

export interface RoadInfo extends RoadSpec {
  oneway: boolean;
  speed: number;
}

/** Road spec from highway=* tags, or undefined for things we don't draw. */
export function roadInfo(tags: Tags): RoadInfo | undefined {
  if (tags.area === 'yes') return undefined;
  if (tags.tunnel && tags.tunnel !== 'no') return undefined;
  if (tags.railway === 'rail' || tags.railway === 'tram' || tags.railway === 'light_rail') {
    if (tags.tunnel && tags.tunnel !== 'no') return undefined;
    return { kind: 'rail', width: 3, lanes: 0, speedKmh: 0, speed: 0, drivable: false, sidewalk: false, oneway: false };
  }
  const base = ROADS[tags.highway ?? ''];
  if (!base) return undefined;
  const spec = { ...base };
  if (tags.service === 'parking_aisle' || tags.service === 'drive-through') {
    spec.width = 4;
  }
  const oneway =
    tags.oneway === 'yes' ||
    tags.oneway === '1' ||
    tags.junction === 'roundabout' ||
    ((spec.kind === 'motorway' || tags.highway === 'motorway') && tags.oneway !== 'no');
  const lanesTag = parseNum(tags.lanes);
  if (lanesTag && spec.drivable) {
    spec.lanes = Math.max(1, Math.round(lanesTag));
    spec.width = Math.max(4, spec.lanes * 3.3 + 0.8);
  } else if (oneway && spec.drivable && spec.lanes > 1) {
    // Default widths assume both directions; a oneway road of the same class is narrower.
    spec.lanes = Math.max(1, Math.round(spec.lanes / 2));
    spec.width = Math.max(4.5, spec.width * 0.6);
  }
  const widthTag = parseLength(tags.width);
  if (widthTag && widthTag > 1 && widthTag < 40) spec.width = widthTag;
  if (tags.sidewalk === 'no' || tags.sidewalk === 'none') spec.sidewalk = false;
  if (tags.sidewalk === 'both' || tags.sidewalk === 'left' || tags.sidewalk === 'right') spec.sidewalk = true;
  if (tags.access === 'no' || tags.motor_vehicle === 'no') spec.drivable = false;
  const maxspeed = parseNum(tags.maxspeed);
  const kmh = maxspeed ? (/mph/i.test(tags.maxspeed ?? '') ? maxspeed * 1.609 : maxspeed) : spec.speedKmh;
  return { ...spec, oneway, speed: kmh / 3.6 };
}

/** Sea, lake, river or pool for a water area's tags (undefined when the tags don't say). */
export function waterClass(tags: Tags): WaterClass | undefined {
  const w = tags.water ?? '';
  if (['sea', 'ocean', 'bay', 'strait', 'lagoon'].includes(w) || tags.natural === 'bay' || tags.place === 'sea' || tags.place === 'ocean') return 'sea';
  if (['river', 'canal', 'stream', 'oxbow', 'ditch', 'drain', 'lock', 'dock', 'moat'].includes(w) || tags.waterway === 'riverbank' || tags.waterway === 'dock') return 'river';
  if (['lake', 'reservoir', 'pond', 'basin', 'lagoon'].includes(w) || tags.landuse === 'reservoir' || tags.landuse === 'basin') return 'lake';
  if (w === 'swimming_pool' || w === 'fountain' || w === 'reflecting_pool' || tags.leisure === 'swimming_pool') return 'pool';
  return undefined;
}

/** Area kind for a closed way / multipolygon, or undefined if we don't draw it. */
export function areaKind(tags: Tags): AreaKind | undefined {
  const { natural, landuse, leisure, amenity, water, waterway, highway } = tags;
  if (natural === 'water' || water || waterway === 'riverbank' || landuse === 'reservoir' || landuse === 'basin') {
    return 'water';
  }
  if (natural === 'wood' || landuse === 'forest') return 'forest';
  if (natural === 'beach' || natural === 'sand') return 'sand';
  if (leisure === 'pitch' || leisure === 'track' || leisure === 'stadium') return 'pitch';
  if (
    leisure === 'park' ||
    leisure === 'garden' ||
    leisure === 'playground' ||
    leisure === 'recreation_ground' ||
    leisure === 'golf_course' ||
    leisure === 'common'
  ) {
    return 'park';
  }
  if (
    landuse === 'grass' ||
    landuse === 'meadow' ||
    landuse === 'village_green' ||
    landuse === 'recreation_ground' ||
    landuse === 'orchard' ||
    landuse === 'farmland' ||
    landuse === 'allotments' ||
    natural === 'grassland' ||
    natural === 'scrub' ||
    natural === 'heath'
  ) {
    return 'grass';
  }
  if (landuse === 'cemetery' || amenity === 'grave_yard') return 'cemetery';
  if (amenity === 'parking' && tags.parking !== 'underground' && tags.parking !== 'multi-storey') return 'parking';
  if (highway === 'pedestrian' || (amenity === 'marketplace' && !tags.building) || tags.place === 'square') {
    return 'plaza';
  }
  if (landuse === 'residential') return 'residential';
  if (landuse === 'commercial' || landuse === 'retail') return 'commercial';
  if (landuse === 'industrial' || landuse === 'railway' || landuse === 'construction') return 'industrial';
  return undefined;
}

/** Countries that drive on the left (ISO 3166-1 alpha-2). */
export const LEFT_HAND_TRAFFIC = new Set([
  'AG', 'AI', 'AU', 'BB', 'BD', 'BM', 'BN', 'BS', 'BT', 'BW', 'CY', 'DM', 'FJ', 'FK', 'GB', 'GD', 'GG',
  'GY', 'HK', 'ID', 'IE', 'IM', 'IN', 'JE', 'JM', 'JP', 'KE', 'KI', 'KN', 'KY', 'LC', 'LK', 'LS', 'MO',
  'MS', 'MT', 'MU', 'MV', 'MW', 'MY', 'MZ', 'NA', 'NP', 'NR', 'NZ', 'PG', 'PK', 'PN', 'SB', 'SC', 'SG',
  'SH', 'SR', 'SZ', 'TC', 'TH', 'TL', 'TO', 'TT', 'TV', 'TZ', 'UG', 'VC', 'VG', 'VI', 'WS', 'ZA', 'ZM', 'ZW',
]);
