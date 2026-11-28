# Groundtruth

Drive any real city in your browser. Pick a place on the map and it's turned into a playable 3D open world from OpenStreetMap data: real streets and buildings, traffic that drives on the correct side, pedestrians, parks, rivers, day and night. Walk around, get in (or take) cars, and run deliveries across town.

![The Colosseum in Rome, generated from OpenStreetMap](docs/media/colosseum.jpg)

| | |
|---|---|
| ![Westminster and the Thames, London](docs/media/westminster.jpg) | ![Times Square at night, New York](docs/media/times-square.jpg) |
| Westminster, London | Times Square, New York (night) |
| ![Lower Manhattan skyline](docs/media/lower-manhattan.jpg) | ![Central, Hong Kong](docs/media/hong-kong.jpg) |
| Lower Manhattan, New York | Central, Hong Kong |
| ![Shibuya at night, Tokyo](docs/media/shibuya.jpg) | |
| Shibuya, Tokyo (night) | |

*Top: the Colosseum, Rome. Screenshots from the game's photo mode, captured with `tools/capture` (see below).*

### In game

| | |
|---|---|
| ![Walking down Rue de la Chaussée-d'Antin, Paris](docs/media/paris-chaussee-dantin.jpg) | ![Place Saint-Germain-des-Prés, Paris](docs/media/paris-saint-germain.jpg) |
| On foot: Rue de la Chaussée-d'Antin, Paris (photo facades, enterable shops) | Place Saint-Germain-des-Prés, Paris |
| ![Driving up Cleveland Street, London](docs/media/london-cleveland-street.jpg) | ![West 4th Street and 7th Avenue South, New York](docs/media/nyc-west-4th-street.jpg) |
| Driving: Cleveland Street, London (left-hand traffic) | On foot: West 4th Street, Greenwich Village, New York |
| ![Riding a scooter down West 42nd Street, New York](docs/media/nyc-42nd-street-bike.jpg) | ![Driving down Broadway past Times Square, New York](docs/media/nyc-broadway-times-square.jpg) |
| Riding a scooter: West 42nd Street, New York | Driving: Broadway at Times Square, New York (shopfronts, fountain) |
| ![Driving down West Flagler Street at night, Miami](docs/media/miami-flagler-street-night.jpg) | ![Business Bay at dusk with the Burj Khalifa, Dubai](docs/media/dubai-business-bay-dusk.jpg) |
| Driving at night: West Flagler Street, Miami (street lamps, lit windows) | On foot at dusk: Business Bay and the Burj Khalifa, Dubai (crowds, boats) |

![Driving a delivery down Rue Saint-Lazare at dusk, Paris](docs/media/paris-saint-lazare-drive.jpg)

*Driving a delivery down Rue Saint-Lazare, Paris, at dusk.*

```bash
pnpm install
pnpm dev   # http://localhost:3010
```

Controls: WASD drive/walk · mouse look (click the game) · Shift run · Space jump/handbrake · F enter/exit/take car · R flip car · M map · N time of day · P pause · O photo mode.

## What's in the world

- **Streets, buildings, parks, water** from OpenStreetMap (OpenFreeMap vector tiles, Overpass for detailed landmark buildings).
- **Traffic** on the real road graph, driving on the country's side, with a mix of 3D car models (sedans, hatchbacks, a taxi, a sports coupe, a pickup, police).
- **Street furniture** as 3D models: street lights that glow at night, benches, bins, fire hydrants and bus shelters.
- **Trees** as 3D models near the player (broadleaf, oak, pine, palm in hot places), with cheap leaf-card trees in the distance.
- **People** walking the pavements (Mixamo characters), day / dusk / night, rain and fog.

## Docs

| Doc | What |
|---|---|
| [docs/models.md](docs/models.md) | 3D models: how cars, street furniture and trees are used, how to find, download (`tools/models/sketchfab.py`), convert (`pnpm models`) and credit new ones. |
| [docs/landmarks.md](docs/landmarks.md) | Landmark packs: replace the generated buildings at a famous place with a real 3D model. |
| [docs/image-to-3d.md](docs/image-to-3d.md) | Optional: turn a photo into a 3D model with Stable Fast 3D (local setup on Apple Silicon, with its memory warning) or a hosted tool. |

### Screenshots

`tools/capture` takes the screenshots above from a running `pnpm dev` with your installed Google Chrome. Each shot is a place, a time of day and a camera pose in `tools/capture/shots.mjs`. Only the 3D view is captured, without the HUD.

```bash
pnpm dev
node tools/capture/capture.mjs shots              # all shots -> docs/media/<name>.jpg
node tools/capture/capture.mjs shots colosseum    # just one
node tools/capture/capture.mjs probe colosseum    # top-down view to help frame a new shot
```

Dense skylines, rivers, night streets and big round buildings look best. Lattice or sculpted landmarks (Eiffel Tower, Arc de Triomphe, Sydney Opera House) come out as blocks until someone adds a landmark pack.

## Credits

Data © OpenStreetMap contributors (ODbL), tiles by OpenFreeMap / © OpenMapTiles, minimap basemap © CARTO.

3D models are by their Sketchfab authors (mostly CC BY 4.0, a few CC BY-NC-SA) and Adobe Mixamo. The full list with links and licences is in [apps/web/public/models/CREDITS.md](apps/web/public/models/CREDITS.md) and in the game's Credits dialog.
