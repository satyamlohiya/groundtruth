// Generate facade kits with the local Z-Image Turbo model (mflux), then cut them into tileable
// bands for the game. Usage: node tools/facades/make.ts [key ...]   (keys = renders in catalog.json)
//   --process-only   skip rendering, just re-cut the existing renders (after editing crop rects)
// See docs/facades.md.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const RENDERS = join(HERE, 'renders');
const OUT = join(ROOT, 'apps/web/public/textures/facades');
const MODEL = process.env.TEXTURES_MODEL ?? 'filipstrand/Z-Image-Turbo-mflux-4bit';

interface Catalog {
  style: string;
  size: number;
  renders: { key: string; seed: number; subject: string }[];
}
const cat = JSON.parse(readFileSync(join(HERE, 'catalog.json'), 'utf8')) as Catalog;
const args = process.argv.slice(2);
const processOnly = args.includes('--process-only');
const only = args.filter((a) => !a.startsWith('--'));
const todo = processOnly ? [] : cat.renders.filter((r) => only.length === 0 || only.includes(r.key));

if (todo.length) {
  // mflux's own python (the shebang of its CLI); one model load for the whole batch.
  const cli = execFileSync('which', ['mflux-generate-z-image-turbo'], { encoding: 'utf8' }).trim();
  const python = readFileSync(cli, 'utf8').split('\n')[0]!.replace(/^#!/, '').trim();
  const spec = join(RENDERS, 'jobs.json');
  execFileSync('mkdir', ['-p', RENDERS]);
  writeFileSync(
    spec,
    JSON.stringify({
      model: MODEL,
      steps: 8,
      size: cat.size,
      jobs: todo.map((r) => ({ prompt: cat.style.replace('SUBJECT', r.subject), seed: r.seed, out: join(RENDERS, `${r.key}.png`) })),
    }),
  );
  const r = spawnSync(python, [join(ROOT, 'tools/textures/render_batch.py'), spec], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const p = spawnSync('uv', ['run', join(HERE, 'process.py'), join(HERE, 'catalog.json'), RENDERS, OUT], { stdio: 'inherit' });
process.exit(p.status ?? 0);
