# 3D models (cars, street furniture, trees)

Most of the world is generated from OpenStreetMap, but a few things use real 3D models: car bodies,
people, street furniture and trees near the player. They are free models (mostly from Sketchfab),
converted by Blender into small web-ready `.glb` files under `apps/web/public/models/`.

| Folder | What | Used by |
|---|---|---|
| `cars/` | Car bodies, about 4.4 m long, facing +x, ~25k triangles | `entities/car-models.tsx` |
| `people/` | Mixamo characters with walk/run/idle clips | `entities/people.tsx` |
| `props/` | `lamp`, `bench`, `bin`, `hydrant`, `shelter`, `bicycle`, `scooter`, `motorbike`, `planter`, `statue`, `fountain`, real size | `scene/prop-models.ts` → `scene/props.tsx` |
| `trees/` | `broad-*`, `pine`, `palm`, unit height | `scene/tree-models.ts` → `scene/trees.tsx` |
| `boats/` | `speedboat`, `motoryacht`, `sailboat`, `yacht`, `ferry`, `barge`, `cargo`, `cruise`, real length, bow +x, waterline y = 0 | `life/boats.tsx` |

Every model has a fallback: if a file is missing or fails to load, the game draws its procedural
version (boxes and cylinders for props, leaf cards for trees, a simple body for cars).

**Credits are required.** Every model's title, author, link and licence is listed in
`apps/web/public/models/CREDITS.md` *and* in the in-game Credits dialog (`hud/hud.tsx`,
`CAR_CREDITS` / `PROP_CREDITS`). CC BY means attribution must stay visible.

## How each kind is used in the game

- **Cars**: `CAR_FILES` in `car-models.tsx` maps each traffic class (`sedan`, `hatch`, `sport`, `van`,
  `taxi`, `police`) to one or more files; a car picks one by hash. Body paint is recoloured per car
  when its material name matches `PAINT` (`carpaint`, `carcolor`, `bodymat`, ...) and it has no
  texture. Textured paint (taxi livery, ambulance) is kept.
- **Street furniture**: each prop kind is drawn once per scene (instanced). The lamp gets a glowing
  lens under its head at night, and the point lights sit there too. Traffic lights stay procedural
  because their lamps change colour. Shelter colliders follow the model's size.
- **Parked two-wheelers and planters**: one or two bicycles here and there at the kerb, a few at OSM
  bike racks / rental docks, scooters / motorbikes parked along the kerb, flower urns on wide
  main-street sidewalks (`layout.ts`). Bikes are drawn within 80 m and only when their model loaded
  (no procedural stand-in). Cars knock them over like other furniture. All of them are rideable (F):
  the bicycle is a slow, silent kind in `entities/motorbike.tsx`.
- **Statues and fountains**: one in the middle of each big enough plaza (≥ 300 m²) or park (≥ 2500 m²),
  if the spot is clear of roads, buildings and trees; fountains need ≥ 1500 m². They're solid for cars.
- **Boats**: `life/boat-lanes.ts` rasterises all water into one grid, measures how far each cell is
  from a bank and traces lanes down the middle of rivers (round their bends, across tile seams), lakes
  and the sea. Each lane is classed sea / lake / river (from the tiles' water class or OSM `water=*`,
  else by shape) and only gets boats that suit it and fit its narrowest point: barges, ferries and
  motorboats on rivers, sailing boats and yachts on lakes, cargo ships and cruise liners at sea
  (at most 2 cruise / 3 cargo ships, 40 boats in all). One instanced draw per model part, a foam wake
  per boat, culled by distance from the camera; they turn round slowly at lane ends. Each kind has a
  procedural stand-in until its model loads.
- **Trees (level of detail)**: trees within `NEAR` (160 m) of the player use the 3D models; farther
  trees use the cheap leaf-card trees. The split is redone every 10 m the player moves. Leaves are
  drawn as alpha-tested cut-outs (sorted correctly, leaf-shaped shadows), keep the wind sway and get
  a per-tree tint. Broadleaf trees pick `broad-leaf` or `broad-oak` at random.

## Adding or replacing a model

1. **Find one.** It must be downloadable with a free licence (CC0 or CC BY; avoid NC). Low-poly,
   "game ready" models work best.

   ```bash
   python3 tools/models/sketchfab.py search "fire hydrant" 20000       # CC0 / CC BY, sorted by likes
   python3 tools/models/sketchfab.py thumbs /tmp/thumbs <uid> <uid>   # compare candidates
   ```

2. **Download it** into `assets/incoming/<kind>/` (gitignored). This needs your Sketchfab API token in
   `~/.config/sketchfab-token` (sketchfab.com → Settings → Password & API):

   ```bash
   python3 tools/models/sketchfab.py download assets/incoming/props hydrant=<uid>
   python3 tools/models/sketchfab.py download assets/incoming/cars hatch-mycar=<uid>
   python3 tools/models/sketchfab.py download assets/incoming/trees broad-maple=<uid>
   ```

   The file name decides how it's used: props must be named after their kind (see `PROP_KINDS` in
   `prop-models.ts` and `PROPS` in `convert.py`); trees start with their species (`broad-…`, `pine…`, `palm…`); cars start
   with their class. Author and licence are saved in `sources.json` next to the file.

3. **Convert it** with Blender (installed at `/Applications/Blender.app`):

   ```bash
   pnpm models                      # everything in assets/incoming
   /Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup \
     --python tools/models/convert.py -- assets/incoming apps/web/public/models hydrant,mycar
   ```

   The optional last argument only converts files whose name contains one of the words.

4. **Register it**: add new car files to `CAR_FILES`, new tree files to `TREE_FILES`
   (`scene/tree-models.ts`). Props are picked up by name automatically.
5. **Credit it** in `CREDITS.md` and `hud.tsx`.

## What the converter does (`tools/models/convert.py`)

| Mode | Input | Result |
|---|---|---|
| cars | `assets/incoming/cars/*` | Scaled to 4.4 m, front along +x, interior faces stripped, look-alike materials merged, up to 60k triangles, 2048 px JPEG textures. Per-car extra turn in `car_yaw.txt`. |
| props | `assets/incoming/props/<kind>.*` | Real height from the `PROPS` table, base at y = 0, turned to match the procedural props (lamp arm +x, bench/shelter backs on -x, long side along z), decimated, 512 px textures. |
| boats | `assets/incoming/boats/<kind>.*` | Real length from `BOATS` in `convert.py`, bow (narrower end low down) to +x or a fixed turn, centred, hull bottom at -draft so the waterline is y = 0, decimated, 1024 px textures (2048 for the cruise ship). |
| trees | `assets/incoming/trees/*` | Unit height, origin at the foot of the trunk, **not decimated** (that tears leaf cards), only colour+alpha textures kept, saved as PNG so leaf cut-outs survive. |
| landmarks | `assets/incoming/landmarks/*` | See [landmarks.md](landmarks.md). |
| people | `assets/incoming/characters` + `animations` | Mixamo FBX → one GLB with every animation as a clip. |

Things the converter handles that tripped up real models:

- **Shadow planes** baked under a model (materials named `*shadow*`) are removed before measuring.
- **"Interior" materials** are only stripped when they're a small part of the car; some authors
  put the wheels and chassis under that name.
- **Unwanted parts** of a prop (the fountain's underground well) are dropped by object name via
  `PROP_DROP` in `convert.py`.
- **Stray default objects** (`Cube`, `Plane`, `Icosphere` with few faces) are dropped.

**Check orientation before shipping.** Render a quick preview in Blender (a red marker on +x =
forward) and look at it; facing rules are guesses and some models need an extra turn (the bus
shelter has `180` in `PROPS`).

## Current models

All from Sketchfab under CC BY 4.0 unless noted (full list with links in `CREDITS.md`):

- **Cars**: Toyota Camry ×2, Ferrari F355, BMW M6 / Ferrari F40 patrol (CC BY-NC-SA), Toyota HiAce
  ambulance (source unknown, see CREDITS.md), plus Milano '95, Lasley '67, Fiat Punto GT, Kiri '86,
  BMW E30, Canyon '75 taxi, Libeccio '91, Chevrolet C10 pickup, Lightbody Lifted '85, Doutrive '78.
- **Street furniture**: street light pole, classic park bench, blue city trash can, fire hydrant,
  standard bus stop, classic bicycle, garden urn.
- **Rideable bikes** (~30–40k triangles, 1024 px): Honda CB 750 F (motorbike), Yamaha Vino (scooter).
- **Squares and parks**: T. G. Masaryk memorial bust (Brno scan), old stone fountain.
- **Trees**: broadleaf, oak, game-ready pine, realistic palm.
- **Boats**: Riva Aquarama speedboat, low-poly motor yacht, sailboat, superyacht, Sydney Emerald-class
  ferry, river barge, small cargo ship, Viking cruise ship.
- **People**: Adobe Mixamo characters.

To turn your own photos into models instead, see [image-to-3d.md](image-to-3d.md).
