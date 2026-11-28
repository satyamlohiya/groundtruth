import { chromium } from 'playwright-core';
const OUT = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
import fs from 'node:fs';
const ctx = await browser.newContext({ viewport: { width: 960, height: 540 } });
const page = await ctx.newPage();
let frames = 0; let recording = false; let tStart = 0;
const cdp = await page.context().newCDPSession(page);
cdp.on('Page.screencastFrame', async (f) => {
  cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  if (!recording) return;
  const t = f.metadata.timestamp;
  fs.writeFileSync(`${OUT}/f${String(frames++).padStart(4, '0')}_${(t - tStart).toFixed(2)}.jpg`, Buffer.from(f.data, 'base64'));
});
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
await page.goto('http://localhost:3010/play/?lat=48.8566&lon=2.3522&r=500&name=Paris');
await page.waitForFunction(() => window.__groundtruth?.useGame.getState().status === 'ready', null, { timeout: 240000 });
await page.keyboard.press('KeyH'); // hide controls panel
await sleep(6000);
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, everyNthFrame: 1 });
recording = true; tStart = Date.now() / 1000;
const t0 = Date.now(); const mark = (s) => console.log(((Date.now() - t0) / 1000).toFixed(1), s);
mark('start');
await page.keyboard.down('KeyD'); await sleep(900); await page.keyboard.up('KeyD'); await sleep(800);
mark('runjump'); await page.keyboard.down('KeyW'); await page.keyboard.down('ShiftLeft'); await sleep(1300);
await page.keyboard.press('Space'); await sleep(1400); await page.keyboard.up('ShiftLeft'); await page.keyboard.up('KeyW'); await sleep(1200);
// Find someone and stand 1.3 m from them.
const found = await page.evaluate(() => {
  const r = window.__game.runtime; const b = r.playerBody; const t = b.translation();
  for (let a = 0; a < 12; a++) { const fx = Math.cos(a * Math.PI / 6), fz = Math.sin(a * Math.PI / 6);
    const p = r.melee?.target(t.x, t.z, fx, fz, 160); if (p) { const d = Math.hypot(p.x - t.x, p.z - t.z);
      const x = p.x - (p.x - t.x) / d * 1.3, z = p.z - (p.z - t.z) / d * 1.3; b.setTranslation({ x, y: t.y + 0.5, z }, true); b.setNextKinematicTranslation({ x, y: t.y + 0.5, z }); return { d, x, z }; } }
  return null; });
console.log('ped', JSON.stringify(found));
await sleep(300);
mark('fight'); for (let i = 0; i < 3; i++) { await page.keyboard.press('KeyZ'); await sleep(450); }
await sleep(300); await page.keyboard.press('KeyX'); await sleep(2500);
console.log('wanted', await page.evaluate(() => window.__groundtruth.useGame.getState().wanted));
await sleep(4000); mark('end');
console.log(errors.join('\n'));
await ctx.close(); await browser.close();
