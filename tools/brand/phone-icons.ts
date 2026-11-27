// App icons for the in-game phone (hud/phone.tsx), with the local Z-Image Turbo model (mflux),
// in the same style as the site icon (make.ts).
//
//   node tools/brand/phone-icons.ts            render all -> apps/web/public/phone/<id>.png
//   node tools/brand/phone-icons.ts feed maps  only these
//   node tools/brand/phone-icons.ts --seed 40  other seeds
//
// The About app uses the site icon (public/icon-192.png), so it has no entry here.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const RENDERS = join(HERE, 'renders/phone');
const OUT = join(ROOT, 'apps/web/public/phone');
const MODEL = process.env.TEXTURES_MODEL ?? 'filipstrand/Z-Image-Turbo-mflux-4bit';
const SIZE = 192;

const STYLE =
  'modern minimalist app icon, SUBJECT, sleek premium design like a current iOS app icon, ' +
  'smooth vibrant gradient background, soft 3D depth with subtle glossy highlights and gentle shadows, ' +
  'one single bold centered symbol, very few shapes, lots of negative space, crisp clean edges, ' +
  'the background fills the whole square canvas edge to edge, no border, no frame, no rounded corners, ' +
  'no text, no letters, no watermark';

const ICONS: Record<string, string> = {
  camera: 'a glossy silver and black camera lens with a blue glass reflection, on a dark charcoal to graphite gradient',
  gallery: 'a stack of two glossy photo cards showing a tiny sun over mountains, on a sky blue to deep indigo gradient',
  feed: 'a glossy white heart with a tiny camera shutter in its centre, on a warm amber to pink to purple gradient',
  maps: 'a glossy folded paper map with a green park and a winding road, on a mint green to teal gradient',
  nearby: 'a glossy red location pin floating above a small round photo of a street, on an orange to crimson gradient',
};

const args = process.argv.slice(2);
const seedAt = args.indexOf('--seed');
const seed = seedAt >= 0 ? Number(args[seedAt + 1]) : 31;
const only = args.filter((a, i) => !a.startsWith('--') && (seedAt < 0 || i !== seedAt + 1));
const ids = only.length ? only : Object.keys(ICONS);

const cli = execFileSync('which', ['mflux-generate-z-image-turbo'], { encoding: 'utf8' }).trim();
const python = execFileSync('head', ['-1', cli], { encoding: 'utf8' }).replace(/^#!/, '').trim();

mkdirSync(RENDERS, { recursive: true });
mkdirSync(OUT, { recursive: true });
const jobs = ids.map((id, i) => {
  if (!ICONS[id]) throw new Error(`Unknown icon ${id} (${Object.keys(ICONS).join(', ')})`);
  return { prompt: STYLE.replace('SUBJECT', ICONS[id]), seed: seed + i, out: join(RENDERS, `${id}.png`) };
});
const spec = join(RENDERS, 'jobs.json');
writeFileSync(spec, JSON.stringify({ model: MODEL, steps: 8, size: 1024, jobs }, null, 2));
const r = spawnSync(python, [join(ROOT, 'tools/textures/render_batch.py'), spec], { stdio: 'inherit' });
if (r.status !== 0) process.exit(r.status ?? 1);

// Square, small PNGs; the page rounds the corners.
for (const id of ids) {
  execFileSync('sips', ['-z', String(SIZE), String(SIZE), join(RENDERS, `${id}.png`), '--out', join(OUT, `${id}.png`)], {
    stdio: 'ignore',
  });
  console.log(`public/phone/${id}.png`);
}
