// App icon + favicon with the local Z-Image Turbo model (mflux).
//
//   node tools/brand/make.ts               render candidates -> tools/brand/renders/ (+ sheet.png)
//   node tools/brand/make.ts --pick 3      turn candidate 3 into the site's icons
//   node tools/brand/make.ts --seed 40     other seeds for the candidates
//
// Outputs (Next.js picks these up by file name): app/favicon.ico, app/icon.png,
// app/apple-icon.png, and public/icon-192.png + public/icon-512.png for app/manifest.ts.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const RENDERS = join(HERE, 'renders');
const WEB = join(ROOT, 'apps/web');
const MODEL = process.env.TEXTURES_MODEL ?? 'filipstrand/Z-Image-Turbo-mflux-4bit';

// Modern app-icon look: one bold symbol, smooth gradients, soft depth, lots of negative space
// (it has to read at 16 px too).
const STYLE =
  'modern minimalist app icon, SUBJECT, sleek premium design like a current iOS or macOS app icon, ' +
  'smooth vibrant gradient background, soft 3D depth with subtle glossy highlights and gentle shadows, ' +
  'one single bold centered symbol, very few shapes, lots of negative space, crisp clean edges, ' +
  'the background fills the whole square canvas edge to edge, no border, no frame, no rounded corners, ' +
  'no text, no letters, no watermark';
const SUBJECTS = [
  'a glossy location pin whose head is a tiny abstract city skyline, on a deep indigo to electric blue gradient',
];
const PER_SUBJECT = 1;

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const pick = opt('--pick');
const seed = Number(opt('--seed') ?? 21);

if (pick) {
  const src = join(RENDERS, `icon-${pick}.png`);
  if (!existsSync(src)) {
    console.error(`No candidate ${src}. Render first: node tools/brand/make.ts`);
    process.exit(1);
  }
  const r = spawnSync('uv', ['run', join(HERE, 'process.py'), 'icons', src, WEB], { stdio: 'inherit' });
  process.exit(r.status ?? 0);
}

// mflux's own python (the shebang of its CLI), as in tools/textures.
const cli = execFileSync('which', ['mflux-generate-z-image-turbo'], { encoding: 'utf8' }).trim();
const python = execFileSync('head', ['-1', cli], { encoding: 'utf8' }).replace(/^#!/, '').trim();

mkdirSync(RENDERS, { recursive: true });
const jobs = SUBJECTS.flatMap((subject, s) =>
  Array.from({ length: PER_SUBJECT }, (_, k) => {
    const n = s * PER_SUBJECT + k + 1;
    return { prompt: STYLE.replace('SUBJECT', subject), seed: seed + n, out: join(RENDERS, `icon-${n}.png`) };
  }),
);
const spec = join(RENDERS, 'jobs.json');
writeFileSync(spec, JSON.stringify({ model: MODEL, steps: 8, size: 1024, jobs }, null, 2));
const r = spawnSync(python, [join(ROOT, 'tools/textures/render_batch.py'), spec], { stdio: 'inherit' });
if (r.status !== 0) process.exit(r.status ?? 1);
if (jobs.length === 1) {
  // One candidate: use it straight away.
  const p = spawnSync('uv', ['run', join(HERE, 'process.py'), 'icons', jobs[0]!.out, WEB], { stdio: 'inherit' });
  process.exit(p.status ?? 0);
}
spawnSync('uv', ['run', join(HERE, 'process.py'), 'sheet', RENDERS], { stdio: 'inherit' });
console.log(`\nCandidates in ${RENDERS} (sheet.png). Pick one: node tools/brand/make.ts --pick <n>`);
