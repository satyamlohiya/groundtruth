/**
 * Local coordinates are metres on a flat plane around the world's centre, in three.js
 * convention: `x` = east, `z` = south (so north is `-z`). Height is `y`.
 */
export type Vec2 = [x: number, z: number];

export interface LatLon {
  lat: number;
  lon: number;
}

export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export type BuildingKind =
  | 'house'
  | 'residential'
  | 'commercial'
  | 'industrial'
  | 'civic'
  | 'religious'
  | 'small'
  | 'other';

export interface Building {
  id: number;
  kind: BuildingKind;
  /** Outer ring, counter-clockwise seen from above (+y), not closed (first != last). */
  outer: Vec2[];
  holes: Vec2[][];
  /** Top of the walls, metres above ground. */
  height: number;
  /** Bottom of the walls (for overhangs/parts), metres. */
  minHeight: number;
  levels: number;
  /** Hex colour from `building:colour`, if tagged. */
  colour?: string;
  roofColour?: string;
  name?: string;
}

export type RoadKind =
  | 'motorway'
  | 'trunk'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'residential'
  | 'service'
  | 'living'
  | 'track'
  | 'path'
  | 'rail';

export interface Road {
  id: number;
  kind: RoadKind;
  points: Vec2[];
  /** OSM node id for each point (shared ids are junctions). */
  nodes: number[];
  /** Carriageway width in metres (for paths: the path width). */
  width: number;
  lanes: number;
  oneway: boolean;
  /** Cars may drive here (NPC traffic uses these). */
  drivable: boolean;
  /** Road gets a sidewalk strip on both sides. */
  sidewalk: boolean;
  /** Pavement width per side (m) when measured from the street (see fitRoadsToStreets); else by width. */
  sidewalkWidth?: number;
  /** Speed limit in m/s (tagged or by kind). */
  speed: number;
  name?: string;
  bridge: boolean;
  /** OSM `layer` (stacking order of bridges / tunnels; 0 = ground). */
  layer?: number;
  /**
   * Height (m) of the road surface above the ground at each point. Only set on elevated bridges
   * (flyovers), by `elevateBridges` when the world is composed.
   */
  elev?: number[];
}

export type AreaKind =
  | 'water'
  | 'park'
  | 'grass'
  | 'forest'
  | 'sand'
  | 'pitch'
  | 'parking'
  | 'plaza'
  | 'residential'
  | 'commercial'
  | 'industrial'
  | 'cemetery';

/** What kind of water a water area is (from OSM `water=*` / the tiles' water class), when known. */
export type WaterClass = 'sea' | 'lake' | 'river' | 'pool';

export interface Area {
  id: number;
  kind: AreaKind;
  outer: Vec2[];
  holes: Vec2[][];
  /** Water areas only: sea, lake, river or pool (undefined when the data doesn't say). */
  water?: WaterClass;
}

export interface Place {
  /** e.g. country, state, city, suburb names from admin boundaries (largest first). */
  names: string[];
  /** ISO 3166-1 alpha-2, upper case, when known. */
  countryCode?: string;
  drivingSide: 'right' | 'left';
}

export interface GraphNode {
  id: number;
  p: Vec2;
  /** Indices into `edges` leaving this node. */
  out: number[];
}

export interface GraphEdge {
  id: number;
  from: number;
  to: number;
  /** Polyline from `from` to `to` (centre line). */
  points: Vec2[];
  length: number;
  lanes: number;
  speed: number;
  width: number;
  roadId: number;
  /** Index of the edge going the opposite way, if the road is two-way. */
  reverse?: number;
  /** Height above the ground (m) at each point, on flyovers (see Road.elev). */
  elev?: number[];
}

export interface RoadGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Axis-aligned rectangle in local metres. */
export interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** A named shop / café / restaurant etc. (OpenMapTiles poi layer), for signs on buildings. */
export interface Poi {
  p: Vec2;
  name: string;
  /** OpenMapTiles class, e.g. shop, restaurant, cafe, bank, clothing_store. */
  cls: string;
  sub: string;
  /** Lower = more important. */
  rank: number;
}

/** One map tile's worth of world (the unit of streaming). */
export interface Chunk {
  key: string;
  rect: Rect;
  pois?: Poi[];
  /** Monuments, statues/artwork, bus stops, bike parking/rental (street furniture, not signs). */
  features?: Poi[];
  /** Real helipads / heliports (aeroway=helipad|heliport), centre points. */
  helipads?: Vec2[];
  buildings: Building[];
  roads: Road[];
  areas: Area[];
  streets: Street[];
  trees: Vec2[];
  /** Street furniture and traffic signs detected in Mapillary photos (loaded after the map). */
  street?: StreetFeature[];
  /** Cells (centres) where Mapillary has any detection, i.e. the area was photographed. */
  streetCoverage?: Vec2[];
}

export type StreetFeatureKind = 'lamp' | 'bench' | 'bin' | 'hydrant' | 'sign';

/** A real object seen in street-level photos (position from Mapillary, a few metres accurate). */
export interface StreetFeature {
  kind: StreetFeatureKind;
  p: Vec2;
  /** Mapillary class, e.g. `object--street-light` or `regulatory--maximum-speed-limit-30--g1`. */
  value: string;
}

export interface World {
  /** Origin of the local coordinate system (fixed for a session). */
  center: LatLon;
  /** View distance in metres (how far around the player the map is kept loaded). */
  radius: number;
  bounds: Bounds;
  /** Bounding box of everything currently loaded. */
  extent: Rect;
  place: Place;
  buildings: Building[];
  roads: Road[];
  areas: Area[];
  trees: Vec2[];
  /** Named street centre lines (for showing where you are). */
  streets: Street[];
  /** Named shops, cafés, restaurants... */
  pois?: Poi[];
  /** Monuments, statues/artwork, bus stops, bike parking/rental. */
  features?: Poi[];
  /** Real helipads / heliports. */
  helipads?: Vec2[];
  /** Real street furniture / traffic signs from Mapillary, when loaded. */
  street?: StreetFeature[];
  streetCoverage?: Vec2[];
  graph: RoadGraph;
  /** Where the data came from. */
  source: 'tiles' | 'overpass';
}

export interface Street {
  name: string;
  points: Vec2[];
}

/* ---- Raw Overpass JSON ---- */

export interface OsmNode {
  type: 'node';
  id: number;
  lat: number;
  lon: number;
  tags?: Record<string, string>;
}

export interface OsmWay {
  type: 'way';
  id: number;
  nodes: number[];
  geometry: (LatLon | null)[];
  tags?: Record<string, string>;
}

export interface OsmMember {
  type: 'node' | 'way' | 'relation';
  ref: number;
  role: string;
  geometry?: (LatLon | null)[];
}

export interface OsmRelation {
  type: 'relation';
  id: number;
  members: OsmMember[];
  tags?: Record<string, string>;
}

export interface OsmArea {
  type: 'area';
  id: number;
  tags?: Record<string, string>;
}

export type OsmElement = OsmNode | OsmWay | OsmRelation | OsmArea;

export interface OverpassResponse {
  elements: OsmElement[];
  remark?: string;
}
