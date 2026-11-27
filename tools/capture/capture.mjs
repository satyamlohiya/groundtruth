/**
 * Marketing screenshots from the running dev server (pnpm dev), using the
 * installed Google Chrome through playwright-core. Only the 3D canvas is captured (no HUD).
 *
 *   node tools/capture/capture.mjs shots [name ...]   -> docs/media/<name>.jpg
 *   node tools/capture/capture.mjs probe <name>       -> <out>/probe-<name>.jpg (top-down, to frame a shot)
 *
 * Shots are defined in shots.mjs: a place (lat/lon), time of day and camera orbit around the
 * place's centre (local metres: x east, z south, y up). Needs the dev-only window.__groundtruth
 * hook (photo-mode.tsx), so it only works against `pnpm dev`, not a production build.
 */
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { SHOTS } from './shots.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const URL = process.env.CAPTURE_URL ?? 'http://localhost:3010';
const OUT = process.env.CAPTURE_OUT ?? join(ROOT, 'tools/capture/out');
const MEDIA = join(ROOT, 'docs/media');
const W = 1920;
const H = 1080;
// Landmark buildings (roof shapes, materials) stream from Overpass after the world is ready.
const SETTLE_MS = Number(process.env.CAPTURE_SETTLE_MS ?? 25000);

const [mode = 'shots', ...names] = process.argv.slice(2);
const list = SHOTS.filter((s) => !names.length || names.includes(s.name));
mkdirSync(OUT, { recursive: true });
mkdirSync(MEDIA, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Camera on a circle around the centre: angle in degrees (0 = east, 90 = north). */
function orbit({ dist, height, angle, look = [0, 20, 0], cx = 0, cz = 0 }) {
  const a = (angle * Math.PI) / 180;
  return { pos: [cx + Math.cos(a) * dist, height, cz - Math.sin(a) * dist], look: [cx + look[0], look[1], cz + look[2]] };
}

async function open(browser, shot) {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const q = new URLSearchParams({ lat: shot.lat, lon: shot.lon, r: shot.r ?? 800, name: shot.place });
  await page.goto(`${URL}/play/?${q}`);
  await page.waitForFunction(() => window.__groundtruth?.useGame.getState().status === 'ready', null, { timeout: 180000 });
  console.log(`  ${shot.name}: world ready, settling ${SETTLE_MS / 1000}s`);
  await page.evaluate(
    ({ time, weather }) => {
      const g = window.__groundtruth.useGame.getState();
      g.set({ time, weather: weather ?? 'clear', photoMode: true });
    },
    { time: shot.time ?? 'day', weather: shot.weather },
  );
  // Only the canvas: hide every overlay (HUD, photo-mode bar, attribution is added in the docs).
  // The game canvas is the biggest one (the minimap is a canvas too).
  await page.evaluate(() => {
    const all = [...document.querySelectorAll('canvas')];
    all.sort((a, b) => b.width * b.height - a.width * a.height)[0].dataset.capture = '1';
  });
  await page.addStyleTag({ content: 'body * { visibility: hidden !important; } canvas[data-capture] { visibility: visible !important; }' });
  await sleep(SETTLE_MS);
  return page;
}

async function setPose(page, pose, fov) {
  await page.evaluate(
    ({ pose, fov }) => {
      const p = window.__groundtruth.photo;
      p.pose = pose;
      if (fov) p.fov = fov;
    },
    { pose, fov },
  );
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: false,
  args: [`--window-size=${W},${H + 120}`],
});
try {
  for (const shot of list) {
    console.log(`${mode} ${shot.name} (${shot.place})`);
    const page = await open(browser, shot);
    const canvas = page.locator('canvas[data-capture]');
    if (mode === 'probe') {
      await setPose(page, { pos: [0.01, shot.probeHeight ?? 450, 0], look: [0, 0, 0] }, 60);
      await sleep(2500);
      await canvas.screenshot({ path: join(OUT, `probe-${shot.name}.jpg`), quality: 85 });
    } else if (mode === 'shots') {
      const poses = shot.stills ?? [shot.orbit];
      for (const [i, o] of poses.entries()) {
        await setPose(page, orbit(o), shot.fov ?? 50);
        await sleep(2500);
        const file = join(MEDIA, `${shot.name}${poses.length > 1 ? `-${i + 1}` : ''}.jpg`);
        await canvas.screenshot({ path: file, quality: 88 });
        console.log(`  -> ${file}`);
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
}
