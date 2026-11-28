import { chromium } from 'playwright-core';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
await page.goto('http://localhost:3010/play/?lat=48.8566&lon=2.3522&r=500&name=Paris');
await page.waitForFunction(() => window.__groundtruth?.useGame.getState().status === 'ready', null, { timeout: 240000 });
await sleep(8000);
for (let k = 0; k < 1; k++) {
  const r = await page.evaluate(() => {
    const out = [];
    const V = window.__groundtruth.three.scene.position.constructor;
    window.__groundtruth.three.scene.traverse((o) => {
      const a = o.userData?.anim; if (!a) return;
      let vis = true; for (let q = o; q; q = q.parent) if (!q.visible) vis = false;
      if (!vis) return;
      const skinned = []; o.traverse((c) => c.isSkinnedMesh && skinned.push(c));
      const own = skinned.map((m) => { let q = m.skeleton.bones[0]; while (q && q !== o) q = q.parent; return !!q; });
      const sk = skinned[0]?.skeleton;
      const arm = sk?.bones.find((b) => b.name.endsWith('LeftArm')); const fore = sk?.bones.find((b) => b.name.endsWith('LeftForeArm'));
      const p1 = new V(), p2 = new V(); arm.getWorldPosition(p1); fore.getWorldPosition(p2); const d = p2.sub(p1).normalize();
      // also: the bone the mixer animates (by name lookup inside o)
      const mixArm = o.getObjectByName(arm.name);
      const acts = [...a.actions.entries()].filter(([, x]) => x.weight > 0.01).map(([n, x]) => `${n}:${x.weight.toFixed(2)}@${x.time.toFixed(2)} run=${x.isRunning()} en=${x.enabled} sched=${x.isScheduled()} tracks=${x.getClip().tracks.length}`);
      const mats = skinned.map((m) => (Array.isArray(m.material) ? m.material[0] : m.material).name).join('|').slice(0, 60);
      out.push({ tpose: Math.abs(d.y) < 0.3, armY: +d.y.toFixed(2), mats, acts, stats: JSON.stringify(a.mixer.stats), armQ: arm.quaternion.toArray().map((v) => +v.toFixed(2)).join(',') });
    });
    return out;
  });
  for (const x of r.filter((x) => x.tpose).slice(0, 3)) console.log('TPOSE', JSON.stringify(x));
  for (const x of r.filter((x) => !x.tpose).slice(0, 2)) console.log('FINE ', JSON.stringify(x));
  console.log([...new Set(r.map((x) => (x.tpose ? 'T ' : 'ok ') + x.mats))].join('\n'));
  await sleep(2000);
}
console.log(errors.join('\n'));
await browser.close();
