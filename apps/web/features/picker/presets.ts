export interface Preset {
  name: string;
  lat: number;
  lon: number;
}

/** Dense, well-mapped places that make good first drives. */
export const PRESETS: Preset[] = [
  { name: 'London · Soho', lat: 51.5126, lon: -0.1337 },
  { name: 'New York · Midtown', lat: 40.7549, lon: -73.984 },
  { name: 'Paris · Opéra', lat: 48.8719, lon: 2.3316 },
  { name: 'Tokyo · Shibuya', lat: 35.6595, lon: 139.7005 },
  { name: 'San Francisco · SoMa', lat: 37.7816, lon: -122.4056 },
  { name: 'Mumbai · Fort', lat: 18.9322, lon: 72.8347 },
  { name: 'Berlin · Mitte', lat: 52.5208, lon: 13.4094 },
  { name: 'Barcelona · Eixample', lat: 41.3925, lon: 2.1635 },
];
