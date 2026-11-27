# Facade kits

Mid-rise buildings in a region with **facade kits** wear real-looking facades (generated with the
local Z-Image Turbo model) instead of the procedural windows: a ground floor, one middle floor
repeated up to the building's height, and a top band (cornice, mansard). Buildings flagged as shops
get a shopfront ground floor. Lit windows at night and glass reflections come from a glass mask.
Regions without kits keep the procedural facades.

Currently, four kits and five shopfronts each for:

| Region | Kits | Shopfronts |
|---|---|---|
| France (FR) | Haussmann limestone ×2, golden stone, plastered with shutters | café, bakery, boutique, pharmacy, bistro |
| UK (GB) | Georgian yellow brick, Victorian red brick, white stucco, Portland stone | pub, café, corner shop, bookshop, chippy |
| USA (US) | brownstone, red brick tenement with fire escape, pre-war limestone, SoHo cast iron | bodega, diner, pizza, boutique, laundromat |

The kits are city-flavoured but apply to the whole country (all of the US looks like New York).
Shop rows pick a different shopfront every 7 m. Glass towers (taller than 28 m), buildings over 45 m,
industrial buildings and small houses keep the procedural look.

## Files

| Path | What |
|---|---|
| `tools/facades/catalog.json` | Prompts (`renders`), crops (`bands`), and which bands make each kit / shop per region |
| `tools/facades/renders/` | Raw 768 px renders |
| `tools/facades/process.py` | Crops, tiles, scales and masks the bands |
| `apps/web/public/textures/facades/` | `<band>.jpg`, `<band>_m.jpg` (glass mask), `facades.json` |
| `apps/web/features/game/scene/facades.ts` | Loads the kits for the map's country into one texture array |
| `scene/materials.ts` (building material) | The "facade kit" branch of the shader |

## Adding a region (or more variety)

1. Add renders to `catalog.json` → `renders`: a front-on elevation of a whole building, "exactly N
   windows per floor", identical middle floors. Shopfronts: "only the ground floor".
2. `pnpm facades <key> ...` renders them (about 35 s each) and processes everything.
3. Look at each render and add its `bands` (rects are fractions `x0 y0 x1 y1` of the image):
   - `<key>_mid`: one middle floor, ledge to ledge, from the centre of one pier (wall between
     windows) to the centre of another, `"tile": "xy"`, and `floor_m` (its real height, ~3.2).
   - `<key>_top`: same x range, from the top of the roof down to under the cornice.
   - `<key>_ground`: the ground floor; span 3–4 bays so doors don't repeat too often.
   - shopfronts: the whole front including a bit of wall each side, `height_m: 4.2`.
4. List them in `kits` / `shops` with the region's ISO country code, then
   `pnpm facades --process-only` and check the `_m.jpg` masks (white = glass).
