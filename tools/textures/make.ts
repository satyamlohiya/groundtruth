// Generate the game's surface textures with the local Z-Image Turbo model (mflux), then make
// them tileable and derive normal maps. Usage: node tools/textures/make.ts [key ...] [--seed N]
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');
const RENDERS = join(ROOT, 'tools/textures/renders');
const OUT = join(ROOT, 'apps/web/public/textures');
const MODEL = process.env.TEXTURES_MODEL ?? 'filipstrand/Z-Image-Turbo-mflux-4bit';

interface Catalog {
  style: string;
  size: number;
  textures: { key: string; subject: string; polyhaven?: string }[];
  sprites?: { style: string; items: { key: string; subject: string }[] };
}
const cat = JSON.parse(readFileSync(join(HERE, 'catalog.json'), 'utf8')) as Catalog;
const args = process.argv.slice(2);
const seedArg = args.indexOf('--seed');
const seed = seedArg >= 0 ? Number(args[seedArg + 1]) : 7;
const only = args.filter((a, i) => !a.startsWith('--') && (seedArg < 0 || i !== seedArg + 1));
// Tileable surfaces + cut-out sprites (leaves): same model, different prompt style.
const all = [
  // Entries with `polyhaven` are real scans downloaded by process.py: nothing to render.
  ...cat.textures.filter((t) => !t.polyhaven).map((t) => ({ key: t.key, prompt: cat.style.replace('SUBJECT', t.subject) })),
  ...(cat.sprites?.items ?? []).map((t) => ({ key: t.key, prompt: cat.sprites!.style.replace('SUBJECT', t.subject) })),
];
const todo = all.filter((t) => only.length === 0 || only.includes(t.key));

// mflux's own python (the shebang of its CLI), like the icons generator does.
const cli = execFileSync('which', ['mflux-generate-z-image-turbo'], { encoding: 'utf8' }).trim();
const python = readFileSync(cli, 'utf8').split('\n')[0]!.replace(/^#!/, '').trim();

if (todo.length) {
  const spec = join(RENDERS, 'jobs.json');
  execFileSync('mkdir', ['-p', RENDERS]);
  writeFileSync(
    spec,
    JSON.stringify({
      model: MODEL,
      steps: 8,
      size: cat.size,
      jobs: todo.map((t, i) => ({ prompt: t.prompt, seed: seed + i, out: join(RENDERS, `${t.key}.png`) })),
    }),
  );
  const r = spawnSync(python, [join(HERE, 'render_batch.py'), spec], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
const p = spawnSync('uv', ['run', join(HERE, 'process.py'), join(HERE, 'catalog.json'), RENDERS, OUT], { stdio: 'inherit' });
process.exit(p.status ?? 0);
