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

4. Test: open `/play/?lat=<lat>&lon=<lon>&name=<name>` and walk around it. Check the size, the
   rotation against the street layout, and that nothing generated pokes through.
5. Open a pull request with the converted `.glb`, the `landmarks.json` entry, and the credit.

The model loads only when a player is within 2.5 km, so packs cost nothing elsewhere.
