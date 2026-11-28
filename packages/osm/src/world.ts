import { area, cleanRing, hash01, pointInRing, polylineLength, withOrientation } from './geom.ts';
import { assemblePolygons } from './multipolygon.ts';
import { elevateBridges } from './bridges.ts';
import { Projection } from './projection.ts';
import { areaKind, waterClass, buildingHeights, buildingKind, LEFT_HAND_TRAFFIC, parseColour, roadInfo } from './tags.ts';
import type {
  Area,
  Building,
  GraphEdge,
  GraphNode,
  LatLon,
  OsmWay,
  OverpassResponse,
  Place,
  Road,
  RoadGraph,
  Vec2,
  World,
} from './types.ts';

export interface BuildWorldOptions {
  /** Max procedural trees scattered in parks/forests. */
  maxScatterTrees?: number;
}

/** Turn an Overpass response into a game world around `center`. */
export function buildWorld(
  data: OverpassResponse,
  center: LatLon,
  radius: number,
  opts: BuildWorldOptions = {},
): World {
  const proj = new Projection(center);
  const keep = radius + 60;
  const inBox = (p: Vec2, m = keep) => Math.abs(p[0]) <= m && Math.abs(p[1]) <= m;
  const toLocal = (g: ({ lat: number; lon: number } | null)[] | undefined): Vec2[] =>
    (g ?? []).filter((x): x is LatLon => x !== null).map((x) => proj.toLocal(x.lat, x.lon));

  const buildings: Building[] = [];
  const roads: Road[] = [];
  const areas: Area[] = [];
  const trees: Vec2[] = [];
  const admin: { level: number; name: string; tags: Record<string, string> }[] = [];

  const addBuilding = (id: number, tags: Record<string, string>, outer: Vec2[], holes: Vec2[][]) => {
    if (tags.location === 'underground' || Number(tags.layer) < 0) return;
    if (tags.building === 'roof' || tags.building === 'no' || tags.building === 'construction') return;
    const a = area(outer);
    if (a < 4) return;
    const c = centroid(outer);
    if (!inBox(c, radius + 30)) return;
    const { height, minHeight, levels } = buildingHeights(id, tags, a);
    buildings.push({
      id,
      kind: buildingKind(tags),
      outer: withOrientation(outer, true),
      holes: holes.map((h) => withOrientation(h, false)),
      height,
      minHeight,
      levels,
      colour: parseColour(tags['building:colour']),
      roofColour: parseColour(tags['roof:colour']),
      name: tags.name,
    });
  };

  const addArea = (id: number, tags: Record<string, string>, outer: Vec2[], holes: Vec2[][]) => {
    const kind = areaKind(tags);
    if (!kind || outer.length < 3) return;
    if (!ringTouchesBox(outer, keep)) return;
    areas.push({
      id,
      kind,
      outer: withOrientation(outer, true),
      holes: holes.map((h) => withOrientation(h, false)),
      ...(kind === 'water' ? { water: waterClass(tags) } : {}),
    });
  };

  for (const el of data.elements) {
    const tags = el.tags ?? {};
    if (el.type === 'node') {
      if (tags.natural === 'tree') {
        const p = proj.toLocal(el.lat, el.lon);
        if (inBox(p)) trees.push(p);
      }
      continue;
    }
    if (el.type === 'area') {
      const level = Number(tags.admin_level);
      const name = tags['name:en'] ?? tags.name;
      if (name && Number.isFinite(level)) admin.push({ level, name, tags });
      continue;
    }
    if (el.type === 'way') {
      const pts = toLocal(el.geometry);
      if (pts.length < 2) continue;
      const closed = el.nodes.length > 3 && el.nodes[0] === el.nodes[el.nodes.length - 1];
      if (tags.building && closed) {
        addBuilding(el.id, tags, cleanRing(pts), []);
        continue;
      }
      if (tags.natural === 'tree_row') {
        scatterAlong(pts, 9, trees, inBox);
        continue;
      }
      const isAreaHighway = tags.area === 'yes' || (closed && tags.highway === 'pedestrian' && tags.area !== 'no');
      if ((tags.highway || tags.railway) && !isAreaHighway) {
        addRoads(el, pts, tags, roads, keep);
        continue;
      }
      if (closed) addArea(el.id, tags, cleanRing(pts), []);
      continue;
    }
    // relation (multipolygon)
    const outerSegs: Vec2[][] = [];
    const innerSegs: Vec2[][] = [];
    for (const m of el.members) {
      if (m.type !== 'way' || !m.geometry) continue;
      (m.role === 'inner' ? innerSegs : outerSegs).push(toLocal(m.geometry));
    }
    for (const poly of assemblePolygons(outerSegs, innerSegs)) {
      if (tags.building) addBuilding(el.id, tags, poly.outer, poly.holes);
      else addArea(el.id, tags, poly.outer, poly.holes);
    }
  }

  // Buildings mapped twice (way outline inside a building relation) would z-fight: drop exact repeats.
  const seen = new Set<string>();
  const uniqueBuildings = buildings.filter((b) => {
    const c = centroid(b.outer);
    const key = `${Math.round(c[0])}:${Math.round(c[1])}:${Math.round(area(b.outer))}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  scatterInAreas(areas, trees, opts.maxScatterTrees ?? 2500, inBox);

  const place = placeFrom(admin);
  return {
    center,
    radius,
    bounds: proj.bounds(radius),
    extent: { minX: -radius, maxX: radius, minZ: -radius, maxZ: radius },
    place,
    buildings: uniqueBuildings,
    roads,
    areas: areas.sort((a, b) => AREA_ORDER.indexOf(a.kind) - AREA_ORDER.indexOf(b.kind)),
    trees,
    streets: roads.filter((r) => r.name && r.kind !== 'path').map((r) => ({ name: r.name!, points: r.points })),
    graph: (elevateBridges(roads, () => syntheticNodeId--), buildGraph(roads)),
    source: 'overpass',
  };
}

/** Draw order for flat areas, bottom first. */
export const AREA_ORDER: Area['kind'][] = [
  'residential',
  'commercial',
  'industrial',
  'cemetery',
  'grass',
  'park',
  'forest',
  'sand',
  'pitch',
  'parking',
  'plaza',
  'water',
];

let syntheticNodeId = -1;

function addRoads(el: OsmWay, pts: Vec2[], tags: Record<string, string>, roads: Road[], keep: number) {
  const info = roadInfo(tags);
  if (!info) return;
  let nodes = el.nodes.slice(0, pts.length);
  let points = pts;
  if (tags.oneway === '-1') {
    points = points.slice().reverse();
    nodes = nodes.slice().reverse();
  }
  for (const piece of clipPolyline(points, nodes, keep + 40)) {
    if (piece.points.length < 2 || polylineLength(piece.points) < 0.5) continue;
    roads.push({
      id: el.id,
      kind: info.kind,
      points: piece.points,
      nodes: piece.nodes,
      width: info.width,
      lanes: info.lanes,
      oneway: info.oneway || tags.oneway === '-1',
      drivable: info.drivable,
      sidewalk: info.sidewalk,
      speed: info.speed,
      name: tags.name,
      bridge: !!tags.bridge && tags.bridge !== 'no',
      layer: tags.layer !== undefined && Number.isFinite(Number(tags.layer)) ? Number(tags.layer) : undefined,
    });
  }
}

/** Keep the parts of a polyline inside the square |x|,|z| <= m (vertices only; good enough here). */
function clipPolyline(points: Vec2[], nodes: number[], m: number): { points: Vec2[]; nodes: number[] }[] {
  const inside = (p: Vec2) => Math.abs(p[0]) <= m && Math.abs(p[1]) <= m;
  const out: { points: Vec2[]; nodes: number[] }[] = [];
  let cur: { points: Vec2[]; nodes: number[] } | undefined;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const nodeId = nodes[i] ?? syntheticNodeId--;
    if (inside(p)) {
      if (!cur) {
        cur = { points: [], nodes: [] };
        // Keep the segment that enters the box so roads run off the edge instead of stopping short.
        if (i > 0) {
          cur.points.push(points[i - 1]!);
          cur.nodes.push(syntheticNodeId--);
        }
        out.push(cur);
      }
      cur.points.push(p);
      cur.nodes.push(nodeId);
    } else if (cur) {
      cur.points.push(p);
      cur.nodes.push(syntheticNodeId--);
      cur = undefined;
    }
  }
  return out;
}

function ringTouchesBox(ring: Vec2[], m: number): boolean {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return maxX >= -m && minX <= m && maxZ >= -m && minZ <= m;
}

export function centroid(ring: Vec2[]): Vec2 {
  let x = 0;
  let z = 0;
  for (const p of ring) {
    x += p[0];
    z += p[1];
  }
  return [x / ring.length, z / ring.length];
}

function scatterAlong(pts: Vec2[], step: number, trees: Vec2[], inBox: (p: Vec2) => boolean) {
  const len = polylineLength(pts);
  for (let d = 0; d <= len; d += step) {
    let rest = d;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (rest <= l) {
        const t = l === 0 ? 0 : rest / l;
        const p: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        if (inBox(p)) trees.push(p);
        break;
      }
      rest -= l;
    }
  }
}

/** Deterministic tree scatter in forests (dense) and parks (sparse). */
export function scatterInAreas(areas: Area[], trees: Vec2[], max: number, inBox: (p: Vec2) => boolean) {
  let added = 0;
  for (const a of areas) {
    const spacing = a.kind === 'forest' ? 9 : a.kind === 'park' ? 18 : a.kind === 'cemetery' ? 22 : 0;
    if (!spacing) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of a.outer) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    let i = 0;
    for (let x = minX; x < maxX; x += spacing) {
      for (let z = minZ; z < maxZ; z += spacing) {
        i++;
        const p: Vec2 = [x + (hash01(a.id + i, 1) - 0.5) * spacing, z + (hash01(a.id + i, 2) - 0.5) * spacing];
        if (!inBox(p) || hash01(a.id + i, 3) < 0.25) continue;
        if (!pointInRing(p, a.outer) || a.holes.some((h) => pointInRing(p, h))) continue;
        trees.push(p);
        if (++added >= max) return;
      }
    }
  }
}

export function placeFrom(admin: { level: number; name: string; tags: Record<string, string> }[]): Place {
  admin.sort((a, b) => a.level - b.level);
  const country = admin.find((a) => a.level === 2);
  const code = (country?.tags['ISO3166-1:alpha2'] ?? country?.tags['ISO3166-1'])?.toUpperCase();
  const names: string[] = [];
  for (const a of admin) if (!names.includes(a.name)) names.push(a.name);
  return {
    names,
    countryCode: code,
    drivingSide: code && LEFT_HAND_TRAFFIC.has(code) ? 'left' : 'right',
  };
}

/** Directed road graph for traffic: junctions are OSM nodes shared by drivable roads. */
export function buildGraph(roads: Road[]): RoadGraph {
  const drivable = roads.filter((r) => r.drivable);
  const uses = new Map<number, number>();
  for (const r of drivable) {
    for (const [i, id] of r.nodes.entries()) {
      const isEnd = i === 0 || i === r.nodes.length - 1;
      uses.set(id, (uses.get(id) ?? 0) + (isEnd ? 2 : 1));
    }
  }
  const nodes: GraphNode[] = [];
  const index = new Map<number, number>();
  const nodeFor = (id: number, p: Vec2) => {
    let i = index.get(id);
    if (i === undefined) {
      i = nodes.length;
      index.set(id, i);
      nodes.push({ id, p, out: [] });
    }
    return i;
  };
  const edges: GraphEdge[] = [];
  const addEdge = (from: number, to: number, points: Vec2[], r: Road, elev?: number[]): number => {
    const e: GraphEdge = {
      id: edges.length,
      from,
      to,
      points,
      length: polylineLength(points),
      lanes: r.oneway ? r.lanes : Math.max(1, Math.floor(r.lanes / 2)),
      speed: r.speed,
      width: r.width,
      roadId: r.id,
    };
    if (elev) e.elev = elev;
    edges.push(e);
    nodes[from]!.out.push(e.id);
    return e.id;
  };
  for (const r of drivable) {
    let start = 0;
    for (let i = 1; i < r.nodes.length; i++) {
      const isJunction = (uses.get(r.nodes[i]!) ?? 0) > 1 || i === r.nodes.length - 1;
      if (!isJunction) continue;
      const pts = r.points.slice(start, i + 1);
      if (pts.length >= 2 && polylineLength(pts) > 0.5) {
        const a = nodeFor(r.nodes[start]!, r.points[start]!);
        const b = nodeFor(r.nodes[i]!, r.points[i]!);
        const el = r.elev?.slice(start, i + 1);
        const fwd = addEdge(a, b, pts, r, el);
        if (!r.oneway) {
          const back = addEdge(b, a, pts.slice().reverse(), r, el?.slice().reverse());
          edges[fwd]!.reverse = back;
          edges[back]!.reverse = fwd;
        }
      }
      start = i;
    }
  }
  return { nodes, edges };
}

/** Wrap a fixed-area world (e.g. from Overpass) as a single chunk. */
export function chunkFromWorld(w: World): import('./types.ts').Chunk {
  return { key: 'all', rect: w.extent, buildings: w.buildings, roads: w.roads, areas: w.areas, streets: w.streets, trees: w.trees };
}
