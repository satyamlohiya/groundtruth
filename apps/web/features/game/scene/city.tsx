'use client';

import { prof } from '../prof';
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { facadeColourOf, facadeSamplerFor, useFacadeVersion } from '../facade-colours';
import { useFrame } from '@react-three/fiber';
import { CuboidCollider, HeightfieldCollider, RigidBody, TrimeshCollider } from '@react-three/rapier';
import type { Group, Material, Mesh } from 'three';
import { area, pointInRing, rectDistance, type Chunk, type World } from '@groundtruth/osm';
import { detailIndex, type DetailCell } from '../landmarks-stream';
import { useGame } from '../store';
import { buildLandmarks, createLandmarkMaterial } from './landmark-geometry';
import { runtime } from '../runtime';
import { buildBuildings, buildLodBuildings, buildRoads } from './geometry';
import { buildAreas, createGroundMaterial, isUrban } from './ground';
import { createWaterMaterial, trackWater, WaterReflection } from './water-surface';
import { createBuildingMaterial, createLodBuildingMaterial, createRoadMaterial } from './materials';
import { ParkedCars } from './parked-cars';
import { Flyovers } from './flyovers';
import { StreetProps } from './props';
import { Rooftops } from './rooftops';
import { inZone, Landmarks, type HideZone } from './landmarks';
import { NearbySigns } from './signs';
import { buildingBase, drape, heightfieldFor, heightGridFor, relief, terrainGeometry } from './drape';
import { Trees } from './trees';
import { chunkMemo } from './chunk-memo';

// Flat layers sit exactly on y=0 and don't write depth: drawn first, in this order, so
// coplanar polygons never z-fight. Anything above ground is drawn after and covers them.
const ORDER = { ground: -50, areas: -40, water: -35, under: -30, over: -20 };

/** Shared materials for every chunk (one shader program each). */
function useCityMaterials() {
  return useMemo(() => {
    // Draped layers sit on the terrain mesh (which writes depth): polygon offsets keep them on top.
    const offset = <T extends { polygonOffset: boolean; polygonOffsetFactor: number; polygonOffsetUnits: number }>(m: T, k: number) => {
      m.polygonOffset = true;
      m.polygonOffsetFactor = -k;
      m.polygonOffsetUnits = -4 * k;
      return m;
    };
    const road = offset(createRoadMaterial(), 3);
    road.depthWrite = false;
    const water = offset(createWaterMaterial(), 2);
    // Water writes depth so a car sinking below the surface disappears under it.
    water.depthWrite = true;
    return {
      building: createBuildingMaterial(),
      landmark: createLandmarkMaterial(),
      lod: createLodBuildingMaterial(),
      road,
      area: offset(createGroundMaterial(0), 1),
      water,
    };
  }, []);
}
type CityMaterials = ReturnType<typeof useCityMaterials>;

/** The streamed city: an endless ground under the player, one view per loaded chunk, street props. */
export function City({ world, chunks }: { world: World; chunks: Chunk[] }) {
  const mats = useCityMaterials();
  const details = useGame((s) => s.detailCells);
  const zones = useGame((s) => s.landmarkZones);
  const ground = useRef<Mesh>(null);
  // Bridges raised into flyovers (drawn by <Flyovers>, left out of the chunks' flat roads).
  const raised = useMemo(() => new Set(world.roads.filter((r) => r.elev).map((r) => r.id)), [world]);
  // Decided once from the first area: paving in cities, rough grass in the countryside.
  const urban = useMemo(() => isUrban(world), [world.center]); // eslint-disable-line react-hooks/exhaustive-deps
  const groundMat = useMemo(() => createGroundMaterial(urban ? 1 : 4, urban ? '#8c8880' : '#5f7a3e'), [urban]);
  // Terrain meshes use the same look but write depth (hills hide what's behind them).
  const terrainMat = useMemo(() => {
    const m = createGroundMaterial(urban ? 1 : 4, urban ? '#8c8880' : '#5f7a3e');
    m.depthWrite = true;
    // Pushed back in depth so the roads, areas and water draped on it always win where they touch.
    m.polygonOffset = true;
    m.polygonOffsetFactor = 2;
    m.polygonOffsetUnits = 8;
    return m;
  }, [urban]);

  // Real facade colours from street-level photos (Mapillary), sampled per tile in the background.
  useEffect(() => {
    facadeSamplerFor(world.center)?.add(chunks);
  }, [world.center, chunks]);

  // New tiles appear one per frame (nearest first): each costs tens of ms to build, and several
  // often arrive together.
  const [shownKeys, setShownKeys] = useState<ReadonlySet<string>>(() => new Set());
  const shown = useMemo(() => chunks.filter((c) => shownKeys.has(c.key)), [chunks, shownKeys]);
  useFrame(() => {
    const waiting = chunks.filter((c) => !shownKeys.has(c.key));
    const gone = [...shownKeys].some((k) => !chunks.some((c) => c.key === k));
    if (!waiting.length && !gone) return;
    const f = runtime.focus;
    const next = waiting.sort((a, b) => rectDistance(a.rect, f.x, f.z) - rectDistance(b.rect, f.x, f.z))[0];
    const keys = new Set([...shownKeys].filter((k) => chunks.some((c) => c.key === k)));
    if (next) keys.add(next.key);
    setShownKeys(keys);
  });

  useFrame(() => {
    // The ground plane follows the player (snapped, so the shader pattern doesn't slide).
    ground.current?.position.set(Math.round(runtime.focus.x / 50) * 50, 0, Math.round(runtime.focus.z / 50) * 50);
  });

  return (
    <group>
      <mesh ref={ground} rotation-x={-Math.PI / 2} renderOrder={ORDER.ground} material={groundMat} receiveShadow>
        <planeGeometry args={[6000, 6000]} />
      </mesh>
      {shown.map((c) => (
        <ChunkView key={c.key} chunk={c} mats={mats} terrainMat={terrainMat} details={details} center={world.center} zones={zones} raised={raisedOf(c, raised)} />
      ))}
      {details.map((d) => (
        <LandmarkCell key={d.key} cell={d} mats={mats} zones={zones} />
      ))}
      <WaterReflection />
      <StreetProps world={world} />
      <ParkedCars world={world} />
      <Flyovers world={world} />
      <NearbySigns chunks={chunks} />
      <Landmarks world={world} />
      {/* A ground slab big enough for any drive (the map streams in on top of it). */}
      <RigidBody type="fixed" colliders={false} friction={0.9}>
        {/* Safety net far below (each chunk has its own terrain collider). */}
        <CuboidCollider args={[100_000, 1, 100_000]} position={[0, -400, 0]} />
      </RigidBody>
    </group>
  );
}

/** Ids of a chunk's bridges that are raised, as a stable key ('' for none). */
function raisedOf(chunk: Chunk, raised: ReadonlySet<number>): string {
  if (!raised.size) return '';
  const ids = new Set<number>();
  for (const r of chunk.roads) if (r.bridge && raised.has(r.id)) ids.add(r.id);
  return [...ids].sort((a, b) => a - b).join(',');
}

/** Cell size for splitting a chunk so three.js can frustum- and shadow-cull it piece by piece. */
const CELL = 250;

interface Cell {
  key: string;
  buildings: Chunk['buildings'];
  trees: Chunk['trees'];
}

function splitIntoCells(chunk: Chunk): Cell[] {
  const cells = new Map<string, Cell>();
  const get = (x: number, z: number) => {
    const key = `${Math.floor(x / CELL)},${Math.floor(z / CELL)}`;
    let c = cells.get(key);
    if (!c) cells.set(key, (c = { key, buildings: [], trees: [] }));
    return c;
  };
  for (const b of chunk.buildings) {
    let x = 0;
    let z = 0;
    for (const p of b.outer) {
      x += p[0];
      z += p[1];
    }
    get(x / b.outer.length, z / b.outer.length).buildings.push(b);
  }
  for (const t of chunk.trees) get(t[0], t[1]).trees.push(t);
  return [...cells.values()];
}

/** One tile of city: flat layers once, buildings/trees/rooftops per cell. Built once. */
const ChunkView = memo(function ChunkView({
  chunk,
  mats,
  terrainMat,
  details,
  center,
  zones,
  raised,
}: {
  chunk: Chunk;
  mats: CityMaterials;
  terrainMat: Material;
  details: DetailCell[];
  center: World['center'];
  zones: HideZone[];
  raised: string;
}) {
  // The chunk's height grid is registered before the chunk is added, so it's ready here.
  const grid = useMemo(() => heightGridFor(chunk.key), [chunk]);
  // Any relief at all: flat layers must follow the terrain, or it pokes up through roads and water.
  const hilly = useMemo(() => relief(grid) > 0.25, [grid]);
  // All built once per tile and cached on it (see chunkMemo): shown again later, nothing is rebuilt.
  const roads = useMemo(
    () =>
      chunkMemo(chunk, `roads:${hilly}:${raised}`, () => {
        // On hilly tiles the road lines get points every 16 m, so the ribbons follow the terrain without
        // splitting triangles afterwards. Flyovers are left out (drawn raised by <Flyovers>).
        const skip = new Set(raised ? raised.split(',').map(Number) : []);
        const r = prof('buildRoads', () => buildRoads(chunk.roads, hilly ? 16 : undefined, (road) => road.bridge && skip.has(road.id)));
        return prof('drapeRoads', () => ({ under: drape(r.under, false, 0.06), over: drape(r.over, false, 0.09) }));
      }),
    [chunk, hilly, raised],
  );
  const areas = useMemo(
    () =>
      chunkMemo(chunk, `areas:${hilly}`, () => {
        const a = prof('buildAreas', () => buildAreas(chunk.areas));
        return prof('drapeAreas', () => ({ land: drape(a.land, hilly, 0.03), water: drape(a.water, hilly, 0.05) }));
      }),
    [chunk, hilly],
  );
  const terrain = useMemo(() => (grid ? chunkMemo(grid, 'terrain', () => prof('terrainGeometry', () => terrainGeometry(grid))) : null), [grid]);
  const field = useMemo(() => (grid ? chunkMemo(grid, `field:${chunk.key}`, () => prof('heightfieldFor', () => heightfieldFor(chunk, grid))) : null), [chunk, grid]);
  useEffect(() => () => terrain?.dispose(), [terrain]);
  const cells = useMemo(() => chunkMemo(chunk, 'cells', () => splitIntoCells(chunk)), [chunk]);

  useEffect(
    () => () => {
      roads.under.dispose();
      roads.over.dispose();
      areas.land.dispose();
      areas.water.dispose();
    },
    [roads, areas],
  );

  return (
    <group>
      {terrain && <mesh geometry={terrain} material={terrainMat} renderOrder={ORDER.ground} receiveShadow />}
      {field ? (
        <RigidBody type="fixed" colliders={false} position={[field.centre[0], 0, field.centre[1]]} friction={0.9}>
          <HeightfieldCollider args={[field.rows, field.cols, Array.from(field.heights), field.scale]} />
        </RigidBody>
      ) : (
        <RigidBody type="fixed" colliders={false} friction={0.9}>
          <CuboidCollider
            args={[(chunk.rect.maxX - chunk.rect.minX) / 2, 1, (chunk.rect.maxZ - chunk.rect.minZ) / 2]}
            position={[(chunk.rect.minX + chunk.rect.maxX) / 2, -1, (chunk.rect.minZ + chunk.rect.maxZ) / 2]}
          />
        </RigidBody>
      )}
      <mesh geometry={areas.land} material={mats.area} renderOrder={ORDER.areas} receiveShadow />
      <mesh ref={trackWater} geometry={areas.water} material={mats.water} renderOrder={ORDER.water} receiveShadow />
      <mesh geometry={roads.under} material={mats.road} renderOrder={ORDER.under} receiveShadow />
      <mesh geometry={roads.over} material={mats.road} renderOrder={ORDER.over} receiveShadow />
      {cells.map((c) => (
        <CellView key={c.key} chunk={chunk} cell={c} mats={mats} detail={detailFor(details, c.key)} center={center} zones={zones} />
      ))}
    </group>
  );
});

/** The 500 m detail cell that contains a 250 m render cell. */
function detailFor(details: DetailCell[], cellKey: string): DetailCell | undefined {
  const [i, j] = cellKey.split(',').map(Number) as [number, number];
  // Render cells (250 m, from 0) nest exactly inside the half-offset 500 m detail cells.
  const key = `${detailIndex(i * CELL + 1)},${detailIndex(j * CELL + 1)}`;
  return details.find((d) => d.key === key);
}

/** Cells switch to full detail within LOD_NEAR m and back to the cheap version beyond LOD_FAR. */
const LOD_NEAR = 320;
const LOD_FAR = 400;
/** At most this many cells switch detail per frame (moving fast would otherwise build many at once). */
const LOD_SWITCHES_PER_FRAME = 2;
let lodFrame = -1;
let lodSwitches = 0;

function cellDistance(cellKey: string, x: number, z: number) {
  const [i, j] = cellKey.split(',').map(Number) as [number, number];
  const dx = Math.max(i * CELL - x, 0, x - (i + 1) * CELL);
  const dz = Math.max(j * CELL - z, 0, z - (j + 1) * CELL);
  return Math.hypot(dx, dz);
}

/** Whether a cell should be drawn in full detail (with hysteresis and a per-frame switch budget). */
function useCellNear(cellKey: string): boolean {
  const [near, setNear] = useState(() => cellDistance(cellKey, runtime.focus.x, runtime.focus.z) < LOD_NEAR);
  useFrame((state) => {
    const d = cellDistance(cellKey, runtime.focus.x, runtime.focus.z);
    const want = near ? d < LOD_FAR : d < LOD_NEAR;
    if (want === near) return;
    if (lodFrame !== state.clock.elapsedTime) {
      lodFrame = state.clock.elapsedTime;
      lodSwitches = 0;
    }
    if (lodSwitches >= LOD_SWITCHES_PER_FRAME) return;
    lodSwitches++;
    setNear(want);
  });
  return near;
}

/** Trees and rooftop clutter are only drawn for cells this close (m); far away they're a few pixels. */
const TREE_DISTANCE = 450;
const ROOFTOP_DISTANCE = 300;

/**
 * Shows its children only while the player is within `distance` of the 250 m cell. Each cell's
 * trees / rooftop details are separate instanced meshes, and dozens of cells are loaded: drawing
 * all of them (again for shadows and AO) was most of the frame's draw calls.
 */
function NearCell({ cellKey, distance, children }: { cellKey: string; distance: number; children: ReactNode }) {
  const ref = useRef<Group>(null);
  const [i, j] = cellKey.split(',').map(Number) as [number, number];
  useFrame(() => {
    const g = ref.current;
    if (!g) return;
    const f = runtime.focus;
    // Distance from the player to the cell's square (0 inside).
    const dx = Math.max(i * CELL - f.x, 0, f.x - (i + 1) * CELL);
    const dz = Math.max(j * CELL - f.z, 0, f.z - (j + 1) * CELL);
    g.visible = dx * dx + dz * dz < distance * distance;
  });
  return <group ref={ref}>{children}</group>;
}

const CellView = memo(function CellView({
  chunk,
  cell,
  mats,
  detail,
  center,
  zones,
}: {
  chunk: Chunk;
  cell: Cell;
  mats: CityMaterials;
  detail?: DetailCell;
  center: World['center'];
  zones: HideZone[];
}) {
  // Tile buildings that a detailed (landmark) version replaces are left out.
  const kept = useMemo(() => {
    const cen = (b: Cell['buildings'][number]): [number, number] => {
      let x = 0;
      let z = 0;
      for (const p of b.outer) {
        x += p[0];
        z += p[1];
      }
      return [x / b.outer.length, z / b.outer.length];
    };
    // Landmark models replace whatever the map has inside their zone.
    const base = zones.length ? cell.buildings.filter((b) => !inZone(cen(b), zones)) : cell.buildings;
    if (!detail || detail.buildings.length === 0) return base;
    return base.filter((b) => {
      let x = 0;
      let z = 0;
      for (const p of b.outer) {
        x += p[0];
        z += p[1];
      }
      const c: [number, number] = [x / b.outer.length, z / b.outer.length];
      // Replaced only by a detailed version of (about) the same footprint, so e.g. a dome sitting on a
      // building never hides the building under it.
      const a = area(b.outer);
      return !detail.buildings.some((d) => {
        if (!pointInRing(c, d.outer) && !pointInRing(d.centre, b.outer)) return false;
        const r = area(d.outer) / Math.max(a, 1);
        return r > 0.6 && r < 1.7;
      });
    });
  }, [cell, detail, zones]);
  // Rebuilt only when one of this cell's buildings got a real (photo) colour.
  const facadeVersion = useFacadeVersion();
  const photoColoured = useMemo(() => kept.reduce((n, b) => n + (facadeColourOf(b) ? 1 : 0), 0), [kept, facadeVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  // Full detail (facades, roofs, colliders, rooftop clutter) only near the player; far away a cheap
  // block per building. Each is built only when needed.
  const near = useCellNear(cell.key);
  // Cached on the tile per detail level and inputs, so switching near / far and back reuses them.
  const sig = `${cell.key}:${photoColoured}:${detail?.key ?? ''}:${detail?.buildings.length ?? 0}:${zones.length}:${kept.length}`;
  const buildings = useMemo(
    () => (near ? chunkMemo(chunk, `near:${sig}`, () => prof('buildBuildings', () => buildBuildings(kept, buildingBase, facadeColourOf))) : null),
    [near, kept, photoColoured, chunk, sig], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const lod = useMemo(
    () => (near ? null : chunkMemo(chunk, `far:${sig}`, () => prof('buildLodBuildings', () => buildLodBuildings(kept, buildingBase, facadeColourOf)))),
    [near, kept, photoColoured, chunk, sig], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => () => lod?.dispose(), [lod]);
  // Trees/Rooftops take a World; they only read trees/buildings.
  const trees = useMemo(() => (zones.length ? cell.trees.filter((t) => !inZone(t, zones)) : cell.trees), [cell, zones]);
  const subWorld = useMemo(() => ({ center, buildings: kept, trees }) as World, [center, kept, trees]);
  useEffect(() => () => buildings?.geometry.dispose(), [buildings]);
  return (
    <>
      {buildings && <mesh geometry={buildings.geometry} material={mats.building} castShadow receiveShadow />}
      {lod && <mesh geometry={lod} material={mats.lod} />}
      <NearCell cellKey={cell.key} distance={TREE_DISTANCE}>
        <Trees world={subWorld} />
      </NearCell>
      {near && (
        <NearCell cellKey={cell.key} distance={ROOFTOP_DISTANCE}>
          <Rooftops world={subWorld} />
        </NearCell>
      )}
      {buildings && buildings.colliderIndices.length > 0 && (
        <RigidBody type="fixed" colliders={false} friction={0.4}>
          <TrimeshCollider args={[buildings.colliderVertices, buildings.colliderIndices]} />
        </RigidBody>
      )}
    </>
  );
});

/** Detailed landmark buildings (real roof shapes, colours, materials) for one 500 m cell. */
const LandmarkCell = memo(function LandmarkCell({ cell, mats, zones }: { cell: DetailCell; mats: CityMaterials; zones: HideZone[] }) {
  const mesh = useMemo(() => buildLandmarks(zones.length ? cell.buildings.filter((b) => !inZone(b.centre, zones)) : cell.buildings), [cell, zones]);
  useEffect(
    () => () => {
      mesh.geometry.dispose();
      mesh.walls.dispose();
    },
    [mesh],
  );
  // Check what's left after the hide zones: an empty trimesh panics Rapier ("expected instance of TA").
  if (mesh.colliderIndices.length === 0) return null;
  return (
    <>
      <mesh geometry={mesh.geometry} material={mats.landmark} castShadow receiveShadow />
      {/* Walls with the city's facade shader: windows, doors, shops, rooms behind the glass. */}
      <mesh geometry={mesh.walls} material={mats.building} castShadow receiveShadow />
      <RigidBody type="fixed" colliders={false} friction={0.4}>
        <TrimeshCollider args={[mesh.colliderVertices, mesh.colliderIndices]} />
      </RigidBody>
    </>
  );
});
