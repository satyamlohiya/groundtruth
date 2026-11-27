import type { Bounds, LatLon, Vec2 } from './types.ts';

const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LON_EQ = 111_320;

/**
 * Equirectangular projection around a centre point. Over a few kilometres the error is
 * far below a metre, which is all a game needs.
 */
export class Projection {
  readonly center: LatLon;
  private readonly mx: number;

  constructor(center: LatLon) {
    this.center = center;
    this.mx = M_PER_DEG_LON_EQ * Math.cos((center.lat * Math.PI) / 180);
  }

  /** lat/lon -> local [x east, z south] metres. */
  toLocal(lat: number, lon: number): Vec2 {
    return [(lon - this.center.lon) * this.mx, -(lat - this.center.lat) * M_PER_DEG_LAT];
  }

  /** local [x, z] metres -> lat/lon. */
  toLatLon(x: number, z: number): LatLon {
    return { lat: this.center.lat - z / M_PER_DEG_LAT, lon: this.center.lon + x / this.mx };
  }

  /** Square bounds `radius` metres around the centre. */
  bounds(radius: number): Bounds {
    const dLat = radius / M_PER_DEG_LAT;
    const dLon = radius / this.mx;
    return {
      south: this.center.lat - dLat,
      north: this.center.lat + dLat,
      west: this.center.lon - dLon,
      east: this.center.lon + dLon,
    };
  }
}
