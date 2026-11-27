# Landmark packs

Groundtruth builds every city from OpenStreetMap, which gives the right shapes but not the real
look of famous places. **Landmark packs** replace the generated buildings at a place with a real
3D model (Eiffel Tower, Taj Mahal, Big Ben, ...). Anyone can contribute one.

## What a landmark needs

1. **A 3D model** (`.glb`, `.gltf`, `.fbx`, `.obj`, or a Sketchfab `.zip`) with a licence that allows
   it in a free game: **CC0**, **CC BY** or **CC BY-SA** (non-commercial "NC" licences only while the
   game stays free). Note the title, author, link and licence.
2. **Budget**: under ~150k triangles after conversion (the converter reduces it) and textures up to
   2048 px. Leave out interiors and hidden parts.
   For very heavy models, reduce part by part instead of decimating everything evenly: add the
   landmark to `LANDMARK_PARTS` in `tools/models/convert.py` (parts to drop, decimate ratio per part,
   matched by object name). The Eiffel Tower (2.4M triangles) drops its rivet heads and keeps its
   girders sharp this way (~260k triangles).

## Steps

1. Put the model in `assets/incoming/landmarks/<id>.glb` (e.g. `eiffel-tower.glb`).
2. Convert it: `pnpm models` → writes `apps/web/public/landmarks/<id>.glb`
   (one mesh, centred, base on the ground).
3. Add an entry to `apps/web/public/landmarks/landmarks.json`:

```json
{
  "id": "eiffel-tower",
  "name": "Eiffel Tower",
  "lat": 48.85826,
  "lon": 2.2945,
  "height": 330,
  "rotation": 0,
  "model": "eiffel-tower.glb",
  "hide": { "radius": 70 },
  "collider": "mesh",
  "credit": {
    "title": "Eiffel Tower",
    "author": "Author name",
    "url": "https://sketchfab.com/3d-models/...",
    "license": "CC BY 4.0"
  }
}
```

| Field | Meaning |
|---|---|
| `lat`, `lon` | Centre of the landmark (copy from openstreetmap.org: right-click → "Show address"). |
| `height` | Real height in metres; the model is scaled to it, so its units don't matter. |
| `rotation` | Degrees, turns the model clockwise seen from above. Adjust until it lines up with the streets. |
| `hide` | Where generated buildings and trees are removed: `radius` in metres, or `footprint` as a list of `[lat, lon]` points around it. |
| `collider` | `mesh` (precise, default), `box` (cheap) or `none`. |
| `credit` | Shown in the game's Credits. Required for CC BY. |

   Instead of setting `lat`, `lon`, `rotation`, `size` and `hide` by eye, let the placement tool
   compute them (see [Placing a landmark exactly](#placing-a-landmark-exactly)).
4. Test: open `/play/?lat=<lat>&lon=<lon>&name=<name>` and walk around it. Check the size, the
   rotation against the street layout, and that nothing generated pokes through.
5. Open a pull request with the converted `.glb`, the `landmarks.json` entry, and the credit.

The model loads only when a player is within 2.5 km, so packs cost nothing elsewhere.

## Placing a landmark exactly

`pnpm landmarks` fits the model onto the real building's outline from OpenStreetMap, so placement
is computed and repeatable instead of tuned by eye. Add a `place` block to the entry (keep
`height`, which OSM rarely has):

```json
"height": 73,
"place": { "osm": "way/375257537", "faces": "S" }
```

```bash
pnpm landmarks taj-mahal          # one landmark (no ids: all with a `place` block)
pnpm landmarks --dry taj-mahal    # print only
pnpm landmarks --refresh          # re-download the OSM outlines
```

What it does (`tools/landmarks/place.ts`, maths in `fit.ts`, tests: `pnpm test:tools`):

1. **Level.** Fits a plane through the lowest point at each corner of the model's base. If the
   base is off by 0.2–5°, the correction goes into `tilt`, which the game applies before measuring
   the model. Downloaded models are often slightly tilted, which leaves a corner floating.
2. **Outlines.** The model's base is everything in the lowest `base` fraction of its height
   (default 5%). The target is the OSM way or relation's nodes, fetched from the OSM API and cached
   in `tools/landmarks/osm/`. Commit the cache, so the result doesn't change when OSM does.
3. **Fit.** Both outlines are reduced to their minimum-area rectangle. The model is turned so the
   rectangles line up (long side on long side), scaled per axis so their sides match, and moved
   so their centres match. A rectangle fits in 4 ways (2 if it isn't square). `faces` (the compass
   direction the real front looks) picks the way that turns the model's `front` (default `+z`)
   that way. The `+z` side is what the `_south` render of `tools/models/landmarks/preview.py` shows.
4. **Write.** Sets `lat`, `lon`, `rotation`, `size`, `tilt` and `hide.footprint` (the fitted rectangle
   plus `margin` metres, default 2), and prints how much the outlines overlap.

| `place` field | Meaning |
|---|---|
| `osm` | `way/<id>` or `relation/<id>` of the building (openstreetmap.org → Query features). |
| `faces` | `N`, `NE`, ... or a bearing in degrees. Leave it out for symmetric landmarks (smallest turn wins). |
| `front` | Model side that is its front: `+z` (default), `-z`, `+x`, `-x`. |
| `base` | Fraction of the height used as the base outline. Raise it if the bottom is only a few points. |
| `margin` | Metres around the outline where generated buildings and trees are removed. |
| `level` | `false` keeps the model's own tilt. |

Warnings mean the fit needs a look:
- **low overlap**: the model has a ground plate, or the OSM element is the wrong one;
- **strong stretch**: the model's proportions don't match the building;
- **height vs footprint scale mismatch**: wrong `height`, or the outline covers only part of the model.
