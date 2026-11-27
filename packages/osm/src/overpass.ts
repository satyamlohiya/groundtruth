import { Projection } from './projection.ts';
import type { LatLon, OverpassResponse } from './types.ts';

/** Public Overpass instances, tried in order. */
export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

/** Overpass QL for everything the game draws inside a square `radius` metres around `center`. */
export function buildQuery(center: LatLon, radius: number): string {
  const b = new Projection(center).bounds(radius);
  const bbox = [b.south, b.west, b.north, b.east].map((n) => n.toFixed(6)).join(',');
  return `[out:json][timeout:120][maxsize:536870912];
(
  way["building"](${bbox});
  relation["building"]["type"="multipolygon"](${bbox});
  way["highway"](${bbox});
  way["railway"~"^(rail|tram|light_rail)$"](${bbox});
  way["landuse"](${bbox});
  way["leisure"](${bbox});
  way["natural"](${bbox});
  way["amenity"~"^(parking|marketplace|grave_yard)$"](${bbox});
  way["waterway"="riverbank"](${bbox});
  way["water"](${bbox});
  way["place"="square"](${bbox});
  relation["type"="multipolygon"]["landuse"](${bbox});
  relation["type"="multipolygon"]["leisure"](${bbox});
  relation["type"="multipolygon"]["natural"](${bbox});
  relation["type"="multipolygon"]["water"](${bbox});
  relation["type"="multipolygon"]["highway"="pedestrian"](${bbox});
  node["natural"="tree"](${bbox});
);
out body geom qt;
is_in(${center.lat.toFixed(6)},${center.lon.toFixed(6)})->.a;
area.a["boundary"="administrative"]["admin_level"~"^(2|4|5|6|7|8|9|10)$"];
out tags;`;
}

export interface FetchProgress {
  /** Bytes received so far. */
  loaded: number;
  /** Which endpoint is being used. */
  endpoint: string;
  /** Human-readable stage. */
  stage: 'querying' | 'downloading' | 'retrying';
}

export interface FetchOptions {
  signal?: AbortSignal;
  onProgress?: (p: FetchProgress) => void;
  endpoints?: string[];
  /** Extra headers, e.g. a User-Agent outside browsers (overpass-api.de rejects requests without one). */
  headers?: Record<string, string>;
  /** Give up on one server after this long and try the next (default: no limit). */
  perEndpointTimeoutMs?: number;
}

/** Run an Overpass query, falling back across mirrors on errors / rate limits. */
export async function fetchOverpass(query: string, opts: FetchOptions = {}): Promise<OverpassResponse> {
  const endpoints = opts.endpoints ?? OVERPASS_ENDPOINTS;
  let lastError: unknown;
  for (const [i, endpoint] of endpoints.entries()) {
    opts.onProgress?.({ loaded: 0, endpoint, stage: i === 0 ? 'querying' : 'retrying' });
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...opts.headers },
        body: `data=${encodeURIComponent(query)}`,
        signal: opts.perEndpointTimeoutMs
          ? AbortSignal.any([...(opts.signal ? [opts.signal] : []), AbortSignal.timeout(opts.perEndpointTimeoutMs)])
          : opts.signal,
      });
      if (!res.ok) throw new Error(`Overpass ${res.status} ${res.statusText} at ${endpoint}`);
      const text = await readText(res, (loaded) => opts.onProgress?.({ loaded, endpoint, stage: 'downloading' }));
      const json = JSON.parse(text) as OverpassResponse;
      if (json.remark && /runtime error|out of memory|timed out/i.test(json.remark)) {
        throw new Error(`Overpass: ${json.remark}`);
      }
      return json;
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Overpass request failed');
}

async function readText(res: Response, onBytes: (n: number) => void): Promise<string> {
  if (!res.body) return res.text();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let loaded = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    loaded += value.byteLength;
    out += decoder.decode(value, { stream: true });
    onBytes(loaded);
  }
  return out + decoder.decode();
}
