import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { Projection } from './projection.ts';
import { tileXToLon, tileYToLat, type TileId } from './tiles.ts';
import type { StreetFeature, StreetFeatureKind, Vec2 } from './types.ts';

/**
 * Mapillary map features: objects detected in street-level photos (street lights, benches, bins,
 * hydrants, traffic signs with their exact type), as z14 vector tiles. Free, needs a client token.
 * Data is CC BY-SA (credit "Mapillary").
 */
const Z = 14;
const BASE = 'https://tiles.mapillary.com/maps/vtp';

export const mapillaryTileUrls = (t: TileId, token: string) => ({
  points: `${BASE}/mly_map_feature_point/2/${Z}/${t.x}/${t.y}?access_token=${encodeURIComponent(token)}`,
  signs: `${BASE}/mly_map_feature_traffic_sign/2/${Z}/${t.x}/${t.y}?access_token=${encodeURIComponent(token)}`,
});

/** Grid size (m) for the "this area has street-level photos" coverage cells. */
export const COVERAGE_CELL = 50;

const POINT_KINDS: Record<string, StreetFeatureKind> = {
  'object--street-light': 'lamp',
  'object--bench': 'bench',
  'object--trash-can': 'bin',
  'object--fire-hydrant': 'hydrant',
};

/** Sign categories we can draw (complementary plates and unknown categories are skipped). */
const SIGN_CATEGORIES = new Set(['regulatory', 'warning', 'information']);

export interface MapillaryChunk {
  features: StreetFeature[];
  /** Centres of COVERAGE_CELL cells with any detection (the area was photographed). */
  coverage: Vec2[];
}

/** Parse the point + traffic-sign tiles of one z14 tile into local-metre features. */
export function parseMapillaryTile(
  tile: TileId,
  points: ArrayBuffer,
  signs: ArrayBuffer,
  proj: Projection,
): MapillaryChunk {
  const n = 2 ** Z;
  const features: StreetFeature[] = [];
  const cells = new Map<string, Vec2>();
  const read = (buf: ArrayBuffer, layerName: string, each: (value: string, p: Vec2) => void) => {
    if (buf.byteLength === 0) return;
    const layer = new VectorTile(new PbfReader(new Uint8Array(buf))).layers[layerName];
    if (!layer) return;
    const e = layer.extent;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      if (f.type !== 1) continue;
      const value = f.properties.value;
      if (typeof value !== 'string') continue;
      for (const ring of f.loadGeometry()) {
        for (const pt of ring) {
          // Tiles carry a buffer around their edge: keep only points inside, so neighbours don't duplicate.
          if (pt.x < 0 || pt.x >= e || pt.y < 0 || pt.y >= e) continue;
          each(
            value,
            proj.toLocal(tileYToLat(tile.y + pt.y / e, n), tileXToLon(tile.x + pt.x / e, n)),
          );
        }
      }
    }
  };
  read(points, 'point', (value, p) => {
    const cx = Math.floor(p[0] / COVERAGE_CELL);
    const cz = Math.floor(p[1] / COVERAGE_CELL);
    const key = `${cx},${cz}`;
    if (!cells.has(key)) cells.set(key, [(cx + 0.5) * COVERAGE_CELL, (cz + 0.5) * COVERAGE_CELL]);
    const kind = POINT_KINDS[value];
    if (kind) features.push({ kind, p, value });
  });
  read(signs, 'traffic_sign', (value, p) => {
    if (SIGN_CATEGORIES.has(value.split('--')[0] ?? '')) features.push({ kind: 'sign', p, value });
  });
  return { features, coverage: [...cells.values()] };
}

/* ---- Photo positions (for sampling real facade colours) ---- */

export const mapillaryImageTileUrl = (t: TileId, token: string) =>
  `${BASE}/mly1_public/2/${Z}/${t.x}/${t.y}?access_token=${encodeURIComponent(token)}`;

/** A street-level photo: where it was taken and which way the camera looked. */
export interface MapillaryImage {
  id: string;
  p: Vec2;
  /** Degrees clockwise from north. */
  compass: number;
  pano: boolean;
  quality: number;
  capturedAt: number;
}

/**
 * Photos of one z14 tile, thinned to the best one per `cell` metres (and per kind: 360° or
 * normal), preferring higher quality and newer photos. A busy city tile has 40 000+ photos.
 */
export function parseMapillaryImages(tile: TileId, buf: ArrayBuffer, proj: Projection, cell = 8): MapillaryImage[] {
  if (buf.byteLength === 0) return [];
  const layer = new VectorTile(new PbfReader(new Uint8Array(buf))).layers.image;
  if (!layer) return [];
  const n = 2 ** Z;
  const e = layer.extent;
  const best = new Map<string, { img: MapillaryImage; score: number }>();
  const now = Date.now();
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    const pr = f.properties;
    if (f.type !== 1 || typeof pr.compass_angle !== 'number') continue;
    // Ids are 64-bit; the tile decoder gives JS numbers, so very large ids come out wrong: skip those.
    if (typeof pr.id !== 'number' || !Number.isSafeInteger(pr.id)) continue;
    const pt = f.loadGeometry()[0]?.[0];
    if (!pt || pt.x < 0 || pt.x >= e || pt.y < 0 || pt.y >= e) continue;
    const p = proj.toLocal(tileYToLat(tile.y + pt.y / e, n), tileXToLon(tile.x + pt.x / e, n));
    const pano = pr.is_pano === true;
    const quality = typeof pr.quality_score === 'number' ? pr.quality_score : 0.5;
    const capturedAt = typeof pr.captured_at === 'number' ? pr.captured_at : 0;
    const ageYears = (now - capturedAt) / 3.15e10;
    const score = quality + Math.max(0, 1 - ageYears / 10) * 0.3;
    const key = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)},${pano ? 1 : 0}`;
    const prev = best.get(key);
    if (prev && prev.score >= score) continue;
    best.set(key, { img: { id: String(pr.id), p, compass: pr.compass_angle, pano, quality, capturedAt }, score });
  }
  return [...best.values()].map((b) => b.img);
}
