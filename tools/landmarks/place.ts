/**
 * Put landmark models exactly on their real buildings, reproducibly.
 *
 *   pnpm landmarks                 # every landmark with a `place` block
 *   pnpm landmarks taj-mahal       # just these
 *   pnpm landmarks --refresh ...   # re-download the OSM outlines (otherwise the cached copy is used)
 *   pnpm landmarks --dry ...       # print, don't write
 *
 * Input (per entry in apps/web/public/landmarks/landmarks.json):
 *   "place": { "osm": "way/375257537", "faces": "S", "front": "+z", "base": 0.03, "margin": 2 }
 *     osm     the OSM way or relation of the real building (its outline is the target)
 *     faces   compass direction the model's front looks in reality (N, SE, 200...). Optional.
 *     front   which side of the model is its front: +z (default: the `_south` view of
 *             tools/models/landmarks/preview.py), -z, +x or -x
 *     base    fraction of the model's height that counts as its base outline (default 0.05)
 *     level   false to keep the model's own tilt (default: level it when its base is off by > 0.2°)
 *     margin  metres added around the outline for the hide footprint (default 2)
 *   "height" stays hand-set (real height in metres); if missing, the OSM `height` tag is used.
 *
 * Output, overwritten on the entry: lat, lon, rotation, size, tilt, hide.footprint.
 * OSM outlines are cached in tools/landmarks/osm/ (committed), so the same inputs always give
 * the same placement, also offline.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Projection } from '../../packages/osm/src/projection.ts';
import { applyTilt, fit, levelOf, overlap, placePoint, rectCorners, type Front, type P, type Tilt } from './fit.ts';
import { readPositions } from './glb.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = join(ROOT, 'apps/web/public/landmarks');
const MANIFEST = join(DIR, 'landmarks.json');
const CACHE = join(ROOT, 'tools/landmarks/osm');

interface Place {
  osm: string;
  faces?: string | number;
  front?: Front;
  base?: number;
  margin?: number;
  level?: boolean;
}
interface Entry {
  id: string;
  model: string;
  height?: number;
  lat?: number;
  lon?: number;
  rotation?: number;
  size?: { width?: number; depth?: number };
  tilt?: Tilt;
  hide?: { radius?: number; footprint?: [number, number][] };
  place?: Place;
  [k: string]: unknown;
}
interface Outline {
  osm: string;
  fetched: string;
  tags: Record<string, string>;
  /** [lat, lon] of every node of the outline (outer ways for relations). */
  points: [number, number][];
}

const args = process.argv.slice(2);
const refresh = args.includes('--refresh');
const dry = args.includes('--dry');
const only = args.filter((a) => !a.startsWith('--'));

async function outline(osm: string): Promise<Outline> {
  const m = /^(way|relation)\/(\d+)$/.exec(osm);
  if (!m) throw new Error(`place.osm: expected "way/<id>" or "relation/<id>", got "${osm}"`);
  const file = join(CACHE, `${m[1]}-${m[2]}.json`);
  if (!refresh && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Outline;
  // The main OSM API (not Overpass): one small request, reliable. A User-Agent is required.
  const res = await fetch(`https://api.openstreetmap.org/api/0.6/${osm}/full.json`, {
    headers: { 'User-Agent': 'groundtruth-landmarks' },
  });
  if (!res.ok) throw new Error(`${osm}: OSM API ${res.status}`);
  type El = { type: string; id: number; lat?: number; lon?: number; nodes?: number[]; members?: { type: string; ref: number; role: string }[]; tags?: Record<string, string> };
  const { elements } = (await res.json()) as { elements: El[] };
  const nodes = new Map(elements.filter((e) => e.type === 'node').map((e) => [e.id, [e.lat!, e.lon!] as [number, number]]));
  const ways = new Map(elements.filter((e) => e.type === 'way').map((e) => [e.id, e]));
  const top = elements.find((e) => e.type === m[1] && e.id === Number(m[2]))!;
  const wayIds = m[1] === 'way' ? [top.id] : top.members!.filter((x) => x.type === 'way' && (x.role === 'outer' || x.role === '')).map((x) => x.ref);
  const seen = new Set<number>();
  const points: [number, number][] = [];
  for (const w of wayIds)
    for (const n of ways.get(w)?.nodes ?? [])
      if (!seen.has(n) && nodes.has(n)) {
        seen.add(n);
        points.push(nodes.get(n)!);
      }
  const tags = Object.fromEntries(Object.entries(top.tags ?? {}).filter(([k]) => /^(name|height|building|min_height)$/.test(k)));
  const out: Outline = { osm, fetched: new Date().toISOString().slice(0, 10), tags, points };
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  return out;
}

const r = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

async function place(e: Entry) {
  const p = e.place!;
  const o = await outline(p.osm);
  const height = e.height ?? Number.parseFloat(o.tags.height ?? '');
  if (!Number.isFinite(height)) throw new Error(`${e.id}: no "height" and no OSM height tag`);
  // Local metres around the outline's mean point.
  const lat0 = o.points.reduce((s, q) => s + q[0], 0) / o.points.length;
  const lon0 = o.points.reduce((s, q) => s + q[1], 0) / o.points.length;
  const proj = new Projection({ lat: lat0, lon: lon0 });
  const target = o.points.map(([la, lo]) => proj.toLocal(la, lo));

  let pos = readPositions(join(DIR, e.model));
  // Level first: everything below is measured the way the game sees the model after its tilt.
  const raw = p.level === false ? undefined : levelOf(pos);
  const tilt = raw && Math.hypot(raw.x, raw.z) <= 5 ? { x: r(raw.x, 3), z: r(raw.z, 3) } : undefined;
  if (tilt) pos = applyTilt(pos, tilt);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], pos[i + k]);
      max[k] = Math.max(max[k], pos[i + k]);
    }
  const cut = min[1] + (p.base ?? 0.05) * (max[1] - min[1]);
  const base: P[] = [];
  for (let i = 0; i < pos.length; i += 3) if (pos[i + 1] <= cut) base.push([pos[i], pos[i + 2]]);
  const model = { base, min, max };

  const f = fit({ outline: target, model, faces: p.faces, front: p.front });
  const sy = height / (max[1] - min[1]);
  const placed = base.map((q) => placePoint(f, model, q));
  const iou = overlap(placed, target);
  const anchor = proj.toLatLon(f.x, f.z);
  const rotation = r(((((-f.yaw * 180) / Math.PI + 540) % 360) - 180), 2);
  const footprint = rectCorners(f.osm, p.margin ?? 2).map(([x, z]) => {
    const ll = proj.toLatLon(x, z);
    return [r(ll.lat, 7), r(ll.lon, 7)] as [number, number];
  });

  const warn: string[] = [];
  if (raw && !tilt) warn.push(`base is ${Math.hypot(raw.x, raw.z).toFixed(1)}° off level: too much to be a modelling slip, not levelled`);
  if (iou < 0.85) warn.push(`base and OSM outline overlap only ${(iou * 100).toFixed(0)}%: check "base" (model has a ground plate?) or the OSM element`);
  if (Math.max(f.sx, f.sz) / Math.min(f.sx, f.sz) > 1.25) warn.push(`stretched ${(f.sx / f.sz).toFixed(2)}× (x/z): the model's proportions don't match the outline`);
  const hor = Math.sqrt(f.sx * f.sz);
  if (Math.max(hor, sy) / Math.min(hor, sy) > 1.35) warn.push(`height scale ${sy.toFixed(3)} vs footprint scale ${hor.toFixed(3)}: wrong height, or outline is only part of the model`);
  if (p.faces === undefined && f.osm.w / f.osm.d < 1.1 && f.osm.d / f.osm.w < 1.1) warn.push('square outline and no "faces": the facing is a guess');

  console.log(
    `${e.id}: ${o.osm} (${o.points.length} nodes, ${o.fetched}) ${r(f.osm.w, 1)}×${r(f.osm.d, 1)} m → ` +
      `rotation ${rotation}°, scale x ${f.sx.toFixed(4)} z ${f.sz.toFixed(4)} y ${sy.toFixed(4)}, ` +
      `${tilt ? `levelled ${tilt.x}°/${tilt.z}°, ` : ''}${f.axisAligned ? 'per-axis' : 'uniform'}, overlap ${(iou * 100).toFixed(1)}%`,
  );
  for (const w of warn) console.log(`  ! ${w}`);
  return {
    lat: r(anchor.lat, 7),
    lon: r(anchor.lon, 7),
    height,
    rotation,
    size: { width: r((max[0] - min[0]) * f.sx, 2), depth: r((max[2] - min[2]) * f.sz, 2) },
    tilt,
    hide: { footprint },
  };
}

const entries = (JSON.parse(readFileSync(MANIFEST, 'utf8')) as { landmarks: Entry[] }).landmarks;
const todo = entries.filter((e) => e.place && (!only.length || only.includes(e.id)));
for (const id of only) if (!todo.some((e) => e.id === id)) console.log(`${id}: not in landmarks.json or has no "place" block`);
const results = new Map<string, Awaited<ReturnType<typeof place>>>();
let failed = false;
for (const e of todo) {
  try {
    results.set(e.id, await place(e));
  } catch (err) {
    failed = true;
    console.error(`${e.id}: ${(err as Error).message}`);
  }
}
if (!dry && results.size) {
  // Re-read right before writing (other edits may have landed) and only touch our fields.
  const doc = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { landmarks: Entry[] };
  for (const e of doc.landmarks) {
    const res = results.get(e.id);
    if (!res) continue;
    // Key order: computed fields where the hand-written ones were.
    const { place: pl, credit, ...rest } = e;
    Object.assign(rest, res);
    for (const k of Object.keys(e)) delete e[k];
    Object.assign(e, rest, { place: pl, credit });
  }
  // [lat, lon] pairs on one line each.
  writeFileSync(MANIFEST, JSON.stringify(doc, null, 2).replace(/\[\s+(-?[\d.]+),\s+(-?[\d.]+)\s+\]/g, '[$1, $2]') + '\n');
  console.log(`wrote ${results.size} landmark(s) to ${MANIFEST.slice(ROOT.length + 1)}`);
}
process.exit(failed ? 1 : 0);
