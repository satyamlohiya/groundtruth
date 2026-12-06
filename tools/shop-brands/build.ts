// Build the shop-brand index the game uses to put real logos on chain stores.
//
//   node tools/shop-brands/build.ts [nsi-version]
//
// Source: the Name Suggestion Index (https://nsi.guide, BSD-3 / data CC0), the brand list OSM
// editors use. Its `nsi.json` maps brand names to OSM tags + countries; its `wikidata.json` has
// each brand's Wikidata logo (a Wikimedia Commons file). Only brands with a Commons logo are kept.
//
// Output: apps/web/public/data/brands.json (see BrandFile in apps/web/features/game/brands.ts).
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '../../apps/web/public/data/brands.json');
const VERSION =
  process.argv[2] ??
  ((await (await fetch('https://data.jsdelivr.com/v1/packages/npm/name-suggestion-index/resolved')).json()) as { version: string }).version;
const CDN = `https://cdn.jsdelivr.net/npm/name-suggestion-index@${VERSION}/dist`;

/** Brand categories that are shops on a street (not ATMs, vending machines, chargers...). */
const KEEP = /^brands\/(shop\/[^/]+|amenity\/(restaurant|fast_food|cafe|bar|pub|ice_cream|bank|pharmacy|fuel|cinema|post_office|car_rental|bureau_de_change|money_transfer|clinic|dentist|doctors|veterinary|internet_cafe|casino|gambling|car_wash|driving_school|language_school|library|karaoke_box)|tourism\/(hotel|motel|hostel|guest_house)|leisure\/(fitness_centre|sports_centre)|office\/(estate_agent|insurance|telecommunication|travel_agent|employment_agency))$/;

interface NsiItem {
  displayName: string;
  matchNames?: string[];
  locationSet: { include?: (string | number[])[]; exclude?: unknown[] };
  tags: Record<string, string>;
}

/** Same normalisation as `nameKey` in brands.ts: lower case, no accents, letters and digits only. */
export const nameKey = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]/gu, '');

/** Commons file name from a Wikidata logo URL (Special:FilePath/... or Special:Redirect/file/...). */
function commonsFile(url: string): string | undefined {
  const u = new URL(url);
  // Parse before decoding: file names can contain & and ?.
  const raw = u.pathname.includes('Special:FilePath/') ? decodeURIComponent(u.pathname.split('Special:FilePath/')[1]!) : u.searchParams.get('title')?.match(/^Special:Redirect\/file\/(.+)$/)?.[1];
  return raw?.trim().replace(/ /g, '_');
}

/** Path under upload.wikimedia.org/wikipedia/commons/: `a/ab/File.svg` (the md5 hash dirs). */
function commonsPath(file: string) {
  const h = createHash('md5').update(file).digest('hex');
  return `${h[0]}/${h.slice(0, 2)}/${file}`;
}

/** ISO country codes a brand is limited to, or undefined for "anywhere" (world / regions). */
function countriesOf(ls: NsiItem['locationSet']): string[] | undefined {
  const out = new Set<string>();
  for (const x of ls.include ?? []) {
    if (typeof x !== 'string') return undefined; // a point + radius: treat as anywhere
    const m = x.toLowerCase().match(/^([a-z]{2})(?:$|-)/);
    if (!m) return undefined; // M49 region ("001", "150") or custom area
    out.add(m[1]!);
  }
  return out.size ? [...out].sort() : undefined;
}

async function get(url: string) {
  console.log(`fetch ${url}`);
  const r = await fetch(url, { headers: { 'User-Agent': 'groundtruth-brand-index/1.0' } });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

const [nsiFile, wdFile] = await Promise.all([get(`${CDN}/json/nsi.min.json`), get(`${CDN}/wikidata/wikidata.min.json`)]);
const nsi = nsiFile.nsi as Record<string, { items: NsiItem[] }>;
const wd = wdFile.wikidata as Record<string, { label?: string; logos?: { wikidata?: string } }>;

/** QID -> index into `brands`. */
const brandIdx = new Map<string, number>();
const brands: [label: string, logo: string][] = [];
/** name key -> entries [brand index, osm value, countries?]. */
const names: Record<string, [number, string, string[]?][]> = {};
let items = 0;

for (const [cat, { items: list }] of Object.entries(nsi)) {
  if (!KEEP.test(cat)) continue;
  const value = cat.split('/')[2]!;
  for (const it of list) {
    const q = it.tags['brand:wikidata'];
    const logo = q && wd[q]?.logos?.wikidata;
    const file = logo && commonsFile(logo);
    // Images only (Wikidata sometimes points a logo at a PDF).
    if (!q || !file || !/\.(svg|png|jpe?g|gif|webp)$/i.test(file)) continue;
    let bi = brandIdx.get(q);
    if (bi === undefined) {
      brandIdx.set(q, (bi = brands.length));
      brands.push([wd[q]?.label ?? it.tags.brand ?? it.displayName, commonsPath(file)]);
    }
    const cc = countriesOf(it.locationSet);
    const keys = new Set(
      [it.tags.name, it.tags.brand, it.displayName, it.tags['name:en'], ...(it.matchNames ?? [])]
        .filter((s): s is string => !!s)
        .map(nameKey)
        .filter((k) => k.length >= 2),
    );
    for (const k of keys) {
      const list = (names[k] ??= []);
      const same = list.find((e) => e[0] === bi && e[1] === value);
      if (!same) list.push(cc ? [bi, value, cc] : [bi, value]);
      // Same brand listed again for other countries: anywhere wins, else the union.
      else if (same[2]) same[2] = cc ? [...new Set([...same[2], ...cc])].sort() : undefined;
    }
    items++;
  }
}

mkdirSync(dirname(OUT), { recursive: true });
for (const list of Object.values(names)) for (const e of list) if (!e[2]) e.length = 2;
const json = JSON.stringify({ v: 1, nsi: VERSION, brands, names });
writeFileSync(OUT, json);
console.log(`${items} NSI items -> ${brands.length} brands with logos, ${Object.keys(names).length} names, ${(json.length / 1024).toFixed(0)} KB -> ${OUT}`);
