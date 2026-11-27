/**
 * Shots for tools/capture/capture.mjs. The world is centred on lat/lon (local metres: x east,
 * z south, y up), so the landmark sits near (0, 0). `orbit` is the still / clip start pose:
 * camera `dist` m from the centre at compass `angle` (0 = east, 90 = north), `height` m up,
 * looking at `look`. Heights are above sea level: hilly cities sit higher (Paris ~35 m), so keep
 * the camera well above the ground there.
 *
 * Places that render well: dense skylines, rivers / canals, night streets, big round or domed
 * buildings. Lattice / sculpted landmarks (Eiffel Tower, Arc de Triomphe, Sydney Opera House)
 * come out as blocks without a landmark model pack (docs/landmarks.md).
 */
export const SHOTS = [
  {
    name: 'colosseum',
    place: 'Colosseum, Rome',
    lat: 41.8902,
    lon: 12.4922,
    time: 'day',
    orbit: { dist: 210, height: 95, angle: 230, look: [0, 10, 0] },
  },
  {
    name: 'westminster',
    place: 'Westminster, London',
    lat: 51.5007,
    lon: -0.1246,
    time: 'day',
    orbit: { dist: 260, height: 70, angle: 20, look: [0, 45, 0] },
  },
  {
    name: 'times-square',
    place: 'Times Square, New York',
    lat: 40.758,
    lon: -73.9855,
    time: 'night',
    orbit: { dist: 90, height: 30, angle: 250, look: [0, 25, 0] },
  },
  {
    name: 'lower-manhattan',
    place: 'Lower Manhattan, New York',
    lat: 40.7075,
    lon: -74.011,
    time: 'day',
    orbit: { dist: 650, height: 260, angle: 200, look: [0, 120, 0] },
  },
  {
    name: 'hong-kong',
    place: 'Central, Hong Kong',
    lat: 22.283,
    lon: 114.1588,
    time: 'day',
    orbit: { dist: 550, height: 180, angle: 30, look: [0, 100, 0] },
  },
  {
    name: 'shibuya',
    place: 'Shibuya Crossing, Tokyo',
    lat: 35.6595,
    lon: 139.7005,
    time: 'night',
    orbit: { dist: 150, height: 65, angle: 200, look: [0, 5, 0] },
  },
];
