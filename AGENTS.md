# Groundtruth — Claude Code context

An open-world driving game in the browser built from real OpenStreetMap data: pick any place on Earth, then walk, drive, steal cars and do deliveries in that real street layout.
TypeScript monorepo (Turborepo + pnpm, Node 26), set up like exostudy.

## Layout

| Path | Package | What |
|------|---------|------|
| `apps/web` | `@groundtruth/web` | Next.js 16 static site on port 3010. `/` = lobby (`features/picker`: character on a pad, chosen place, PLAY; full-screen mapcn map to pick a place), `/play/?lat&lon&r&name[&source=osm]` = the game. |
| `packages/osm` | `@groundtruth/osm` | OSM → game world: buildings, roads, areas, trees, streets, road graph in local metres. Plain TS run by Node 26 (no build). |
| `packages/ui` | `@groundtruth/ui` | shadcn/ui (new-york, zinc, lucide) + theme + mapcn `map.tsx`, same setup as exostudy's `@exo/ui`. Import `@groundtruth/ui/components/<name>`. |
| `packages/config/typescript` | `@groundtruth/typescript-config` | Shared tsconfigs. |

## Commands

```bash
pnpm install
pnpm dev                       # http://localhost:3010
pnpm build | pnpm type-check | pnpm lint | pnpm test
pnpm --filter @groundtruth/osm fetch <lat> <lon> [radius] [out.json]   # load an area from the CLI and print stats
OSM_SOURCE=overpass pnpm --filter @groundtruth/osm fetch ...           # same via Overpass
```

## Map data (important)

- **Default source: OpenFreeMap vector tiles** (`loadWorldFromTiles`, OpenMapTiles schema, z14, CDN, no key). A 1 km area loads in ~1–4 s. Tiles are cached in the browser Cache API (`osm-data-v1`). Cold tiles can take 10 s+ at the CDN: each tile request has a timeout and retries.
- Tile geometry is simplified and cut at tile edges, so `stitchRoads()` rebuilds junctions (crossings, T-ends, tile seams) before `buildGraph()`. Bridges never connect to roads below. Traffic uses `mainNetwork()` (largest connected part).
- Tile building outlines are squared up in `parseTile` by `regularizeBuildings()` (`packages/osm/src/regularize.ts`): walls within 8° of a footprint's main direction snap to it; corners shared by neighbours move once (party walls stay closed); tile-edge corners stay pinned.
- **Optional source: Overpass** (`?source=osm`, `loadWorldFromOverpass`): exact tags (lanes, real trees) but public servers are slow (40 s+) and often 502/504. overpass-api.de rejects requests without a User-Agent (browsers send one; the CLI sets one).
- Country / driving side and place names come from one Nominatim reverse lookup (`reverseGeocode`). Left-hand traffic list in `tags.ts`.
- Coordinates: local metres around the centre, three.js convention: `x` east, `z` **south**, `y` up. Yaw 0 = facing +x, positive = turning left (north). Right of travel = `(-dz, dx)`.

## Game (apps/web/features/game)

- `game.tsx`: loads the world, spawns (`setup.ts`), renders `<Canvas>` + Rapier `<Physics>` + HUD.
- `scene/`: `geometry.ts` (merged building/road meshes + building collider trimesh), `materials.ts` (onBeforeCompile shaders: facades/windows, lane markings), `ground.ts` (areas, ground and water shaders), `trees.tsx` (3D model trees within 160 m via `tree-models.ts`, leaf-card trees beyond), `rooftops.tsx`, `props.tsx` (street furniture from `prop-models.ts` GLBs, procedural fallback; traffic lights), `environment.tsx` (sun, sky, IBL, time of day), `post.tsx` (AO, bloom, SMAA).
- `entities/`: `vehicle.tsx` (Rapier ray-cast vehicle, forward = +x), `player.tsx` (kinematic character controller, F = enter/exit/carjack), `traffic.tsx` (kinematic NPC cars on the road graph), `motorbike.tsx` (rideable motorbike/scooter: kinematic body + character controller, arcade handling; parked bicycles, scooters and motorbikes on sidewalks become rideable with F, mode `'bike'`; bicycles are a slow, silent kind), `pedestrians.tsx`, `mission.tsx` (deliveries), `models.tsx` (procedural car/person models), `car-models.tsx` (GLB car bodies per traffic class).
- Flat ground layers (ground, areas, water, roads) sit at y=0 with `depthWrite=false` and negative `renderOrder` so they never z-fight; anything that must draw before them (the sky) needs an even lower renderOrder.
- Flyovers: `elevateBridges` (`packages/osm/src/bridges.ts`, run in composeWorld / buildWorld) sets `Road.elev` / `GraphEdge.elev` (height above ground per point) on drivable bridges that cross a road or railway: 6.5 m × OSM `layer`, ramping to 0 where they meet ground roads. `scene/flyovers.tsx` draws them (deck, parapets, piers, one trimesh collider); chunks leave raised bridges out of their flat road meshes; traffic adds `elevationAt`. Roads on different levels never get stitched together.
- Boats (`life/boats.tsx`, `life/boat-lanes.ts`): lanes traced along the water's clearance ridge, classed sea / lake / river (`Area.water` from the tiles' water class / OSM `water=*`); GLB boats in `public/models/boats` sized to fit each lane.
- Facade kits (`scene/facades.ts`, `tools/facades`, `pnpm facades`): AI-generated photo facades cut into ground / repeated floor / top bands, per country (France, UK, US: Paris, London, New York styles); other regions keep the procedural facades in `materials.ts`. See `docs/facades.md`.
- Shop signs (`scene/signs.tsx`): name boards + awnings + shop windows from the tiles' POI layer. Chain stores are matched by name + kind + country in `brands.ts` against `public/data/brands.json` (Name Suggestion Index brands that have a Wikimedia Commons logo; rebuild with `pnpm brands`); they get the real logo (CORS thumbs from upload.wikimedia.org, loaded per 250 m cell), brand-colour board/awning and a projecting blade sign. The index is loaded in `game.tsx` before the scene so interiors' entrances and signs share one placement.
- Street furniture is breakable: its collider is in a Rapier group (`groups.ts`) that blocks people but not cars; cars knock props over in `scene/props/knock.ts`. Sidewalk width scales with the road (`sidewalkWidth` in `@groundtruth/osm`).
- Playable characters: `characters.ts` (Mixamo bodies), chosen in the lobby or pause menu, stored as `character` in the store.
- In-game phone (T): `hud/phone.tsx` (Camera, Gallery, Feed, Maps, Nearby, About). Photos are frames grabbed from the game canvas after render (`phone/gallery.ts`, R3F `addAfterEffect`), stored in IndexedDB; Feed posts/likes in localStorage; the Nearby feed is real Wikimedia Commons photos.
- Per-frame state lives in `runtime.ts` (not React); low-frequency UI state in the zustand store (`store.ts`). `HudSync` copies live state to the store at 10 Hz.
- Don't create/remove Rapier bodies imperatively in effects: React StrictMode double-runs effects and the world panics (`unreachable`). Use declarative `<RigidBody>`/collider components.
- The React Compiler lint rules `immutability`, `purity`, `refs` are off for `features/game` only (imperative three.js code).

## 3D models and media

- GLB models live in `apps/web/public/models/{cars,people,props,trees}`, converted by `pnpm models` (`tools/models/convert.py`, Blender) from `assets/incoming/` (gitignored). Find/download Sketchfab models with `tools/models/sketchfab.py`. Every model must be credited in `public/models/CREDITS.md` and the Credits dialog (`hud/hud.tsx`). See `docs/models.md`.
- `tools/capture/capture.mjs` takes README screenshots via playwright-core + installed Chrome against `pnpm dev`, using the dev-only `window.__groundtruth` hook (`photo-mode.tsx`: `photo.pose` drives the photo-mode camera).

## Conventions

- UI: build with `@groundtruth/ui` components (shadcn). Apps import `@groundtruth/ui/globals.css` and `@source` the package.
- Next.js 16 has breaking changes: read `apps/web/AGENTS.md` / bundled docs before using Next APIs. The game is client-only (`dynamic(..., { ssr: false })`).
- Attribution must stay visible: © OpenStreetMap contributors, OpenFreeMap, © OpenMapTiles, © CARTO (minimap basemap).
