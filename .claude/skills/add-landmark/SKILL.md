---
name: add-landmark
description: Add a real 3D model (Sketchfab or a local .glb/.fbx/.obj/.zip) as a landmark pack that replaces the generated OSM buildings at a famous place (Taj Mahal, Eiffel Tower, ...). Use when the user gives a Sketchfab link or model file for a landmark, or asks to add/replace/fix a landmark model.
---

# Add a landmark model

A landmark pack replaces the OSM-generated buildings at one place with a real 3D model. The
system already exists: read `docs/landmarks.md` for the full field reference. Code:
`apps/web/features/game/scene/landmarks.tsx` (loading and placing), `tools/models/convert.py`
(`convert_landmark`), manifest `apps/web/public/landmarks/landmarks.json`.

## How it stays cheap (what to tell the user)

- Only the manifest (a few KB) loads everywhere. It gives the hide zones so generated buildings
  never appear and then vanish under a landmark.
- The `.glb` is fetched only when the player (`runtime.focus`) is within **2.5 km**
  (`LOAD_WITHIN` in `landmarks.tsx`). Playing in Paris never downloads the Taj Mahal.
- The converter joins everything into one mesh, decimates it to **≤150k triangles** and shrinks
  textures to **≤2048 px**. Expect roughly 1–10 MB per landmark.

## Steps

### 1. Check the model is usable (always do this before downloading)

```bash
curl -s -A groundtruth-models https://api.sketchfab.com/v3/models/<uid> | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['name'],'|',d.get('license'),'|',d['user']['displayName'],'|',d['faceCount'],'faces | downloadable',d['isDownloadable'])"
```

The uid is the 32-hex suffix of the Sketchfab URL. Continue only if `isDownloadable` is true and
the licence is CC0, CC BY or CC BY-SA (NC only while the game is free). If it isn't, tell the user
and offer alternatives:

```bash
python3 tools/models/sketchfab.py search "<landmark>" 2000000          # CC0 / CC BY downloadable hits
python3 tools/models/sketchfab.py thumbs <scratchpad>/thumbs <uid> ...  # then Read the .jpg files to compare
```

Prefer textured, realistic models whose footprint matches the real one (plinth, minarets, etc.).
Avoid stylised or Lego versions and scenes with a large ground plane or background (that would wreck the scale).

### 2. Download and convert

```bash
python3 tools/models/sketchfab.py download assets/incoming/landmarks <id>=<uid>   # needs ~/.config/sketchfab-token
/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup \
  --python tools/models/convert.py -- assets/incoming apps/web/public/models <id>
```

The last argument limits the run to files containing `<id>`, so other models aren't rebuilt.
The output is `apps/web/public/landmarks/<id>.glb`. The printed `tris` count is the count
**before** decimation. To check the real output, read the GLB's JSON chunk and sum
`accessors[indices].count / 3`.

### 3. Find the facing and the OSM element

```bash
/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup \
  --python tools/models/landmarks/preview.py -- apps/web/public/landmarks/<id>.glb <scratchpad>/<id>
```

Read `<id>_south.png`: it shows the model's `+z` side. If that side is the main entrance, `front`
is `+z` (default). Otherwise pick `-z`, `+x` or `-x` from the other views. Then look up which
compass direction the real entrance faces (`faces`). For symmetric landmarks, leave `faces` out.

Find the OSM way or relation whose outline matches the model's base (the whole building or
plinth, not a dome or a single part):

```bash
curl -s -A groundtruth-dev "https://nominatim.openstreetmap.org/search?q=<name>&format=json&limit=5" \
  | python3 -c "import json,sys;[print(r['osm_type'],r['osm_id'],r['class'],r['type'],r['display_name'][:60]) for r in json.load(sys.stdin)]"
```

### 4. Add the entry, place it with the tool, credit it

Other sessions may edit these files too: **re-read each file right before editing it and only
append** (Edit on the closing `]` of `landmarks`, never rewrite the whole file).

Add the entry to `landmarks.json` with only the hand-set fields: `id`, `name`, `height` (real
metres), `model`, `collider` (`mesh` for anything people walk on, `box` for huge closed shapes),
`place`, and `credit` (title, author, url, licence). For example:

```json
"place": { "osm": "way/375257537", "faces": "S" }
```

Then **compute the placement. Never hand-tune `lat`/`lon`/`rotation`/`size`/`tilt`/`hide`:**

```bash
pnpm landmarks --dry <id>    # check the printed line first
pnpm landmarks <id>          # writes lat, lon, rotation, size, tilt, hide.footprint
```

A good fit shows ≥ 90% overlap and no `!` warnings. If you get one:
- **low overlap**: raise `place.base` (a thin or tilted bottom), or use another OSM element;
- **stretched**: the model's proportions differ from the building. This is fine up to ~1.2×; beyond
  that, try another model;
- **height vs footprint**: check `height` against Wikipedia.

The OSM outline is cached in `tools/landmarks/osm/`. Commit it with the entry.
Field reference: `docs/landmarks.md` → "Placing a landmark exactly".

Add a row to the `## Landmarks` table in `apps/web/public/models/CREDITS.md`. The in-game Credits
dialog reads `landmarks.json` by itself.

### 5. Check it in game (required)

With `pnpm dev` running on :3010, drive playwright-core (see `tools/capture/capture.mjs` for the
pattern): open `/play/?lat=<lat>&lon=<lon>&r=800&name=<name>`, wait for
`window.__groundtruth.useGame.getState().status === 'ready'`, set `photoMode: true`, then set
`window.__groundtruth.photo.pose = { pos: [x, y, z], look: [x, y, z] }` (local metres, x east,
z south) for a top-down view, one from the side of the entrance, and one at ground level. Use
`page.screenshot` (not a canvas locator) and Read the images. Check that:

- the footprint sits on the OSM site (paths and gardens line up, the entrance faces the right way).
  If not, fix the `place` inputs (`faces`, `front`, `base`, `osm`) and rerun the tool;
- no corner floats or sinks (the tool levels the model; check the corners at ground level);
- no generated building, tree or fountain pokes through (raise `place.margin`);
- the page shows no Next.js error overlay. If there is one, fix it before reporting success.

### 6. Report

Tell the user which model was used (and why, if it isn't the one they linked), its licence and
author, triangle count and file size, and that it loads only within 2.5 km. Don't commit unless
asked. The `assets/incoming/` folder is gitignored, but the converted `.glb` is committed.
