// Captures the store cover (630 x 500) and four gameplay screenshots (1280 x 720)
// with headless Chromium. The gameplay shots are taken during real runs, driven
// by the recorded routes with keyboard and mouse input.
//
// Run with: node tools/screenshots.mjs

import { mkdirSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { startServer } from './serve.mjs';
import { aimError } from '../js/physics.js';
import { LEVELS } from '../js/levels.js';

const routes = JSON.parse(readFileSync(new URL('./routes.json', import.meta.url), 'utf8'));
const OUT = new URL('../screenshots/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const W = 1600;
const H = 900;
const MIN_ROPE = 70;
const MIN_SWING = 0.8;
const RELEASE_TOL = 0.03;
const LEAD = 0.02;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function aimPointFor(level, route, k, b) {
  const cur = route[k];
  if (k + 1 >= route.length) return { x: level.gate.x, y: level.gate.y };
  const A = level.anchors[cur.anchor];
  const G = level.anchors[route[k + 1].anchor];
  const dx = G.x - A.x;
  const dy = G.y - A.y;
  const d = Math.hypot(dx, dy) || 1;
  return { x: G.x + (-dy / d) * cur.sideOut * b, y: G.y + (dx / d) * cur.sideOut * b };
}

async function canvasPoint(page, x, y) {
  const rect = await page.evaluate(() => {
    const r = document.getElementById('game').getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  return { x: rect.left + (x / W) * rect.width, y: rect.top + (y / H) * rect.height };
}

// Fly a level route with real input. `shootAt(stage, swing)` can take a
// screenshot mid-swing; returning true ends the run early.
async function flyAndShoot(page, levelId, mode, shootAt) {
  const rec = routes[levelId];
  const level = LEVELS[levelId - 1];
  const route = rec.route;
  const getState = () => page.evaluate(() => window.Tetherfield.state());
  let stage = 0;
  let holding = false;
  let attachT = null;
  let cursorStage = -1;
  let shot = false;

  const waitForState = async (pred, ms = 1200) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const st = await getState();
      if (pred(st)) return st;
      await sleep(1);
    }
    return null;
  };
  const press = async (anchorIdx) => {
    if (mode === 'key') await page.keyboard.down('Space');
    else await page.mouse.down();
    const st = await waitForState((s) => !s.level || s.screen !== 'play' || s.level.state !== 'run' || s.level.probe.anchor === anchorIdx, 1500);
    if (!st) throw new Error(`tether did not attach to anchor ${anchorIdx}`);
    holding = true;
    attachT = null;
  };
  const release = async () => {
    if (mode === 'key') await page.keyboard.up('Space');
    else await page.mouse.up();
    await waitForState((s) => !s.level || s.screen !== 'play' || s.level.state !== 'run' || s.level.probe.anchor === -1, 1500);
    holding = false;
    attachT = null;
  };

  try {
    const t0 = Date.now();
    while (Date.now() - t0 < 40000) {
      const st = await getState();
      if (!st.level || st.screen !== 'play' || st.level.state !== 'run') {
        console.log(`  run ended early: screen=${st.screen} state=${st.level && st.level.state} cause=${st.level && st.level.deadCause} t=${st.level && st.level.time.toFixed(2)}`);
        break;
      }
      const lv = st.level;
      const p = lv.probe;
      if (holding) {
        if (p.anchor !== route[stage].anchor) throw new Error('tether on wrong anchor');
        if (attachT === null) attachT = lv.time;
        const swing = (lv.time - attachT) * Math.abs(p.omega) + 0.02;
        if (shootAt && shootAt(stage, swing, st)) {
          await sleep(40);
          await page.screenshot({ path: new URL(`gameplay-${String(levelId).padStart(2, '0')}.png`, OUT).pathname });
          shot = true;
          break;
        }
        const aim = aimPointFor(level, route, stage, rec.params.b);
        const err = aimError(p, aim.x, aim.y);
        const threshold = Math.max(RELEASE_TOL, Math.abs(p.omega) * LEAD);
        if (swing >= MIN_SWING && err <= threshold) {
          await release();
          stage++;
          cursorStage = -1;
        }
      } else if (stage < route.length) {
        const anchorIdx = route[stage].anchor;
        const A = level.anchors[anchorIdx];
        if (mode === 'mouse' && cursorStage !== stage) {
          const pt = await canvasPoint(page, A.x, A.y);
          await page.mouse.move(pt.x, pt.y);
          await page.mouse.move(pt.x, pt.y);
          cursorStage = stage;
        }
        const d = Math.hypot(p.x - A.x, p.y - A.y);
        if (d <= rec.params.attachDist && d >= MIN_ROPE + 8) await press(anchorIdx);
      }
    }
  } finally {
    if (holding) {
      if (mode === 'key') await page.keyboard.up('Space').catch(() => {});
      else await page.mouse.up().catch(() => {});
    }
  }
  return shot;
}

const { server, url } = await startServer(0);
const browser = await chromium.launch();

try {
  // 1. Cover shot at 630 x 500.
  {
    const page = await browser.newPage({ viewport: { width: 630, height: 500 }, deviceScaleFactor: 1 });
    await page.goto(`${url}/index.html?cover=1`, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.Tetherfield);
    await sleep(600);
    await page.screenshot({ path: new URL('cover.png', OUT).pathname, fullPage: false });
    console.log('wrote cover.png (630x500)');
    await page.close();
  }

  // 2. Gameplay shots at 1280 x 720.
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${url}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.Tetherfield);
  await sleep(300);

  const shots = [
    { id: 1, mode: 'key', stage: 0, swing: 1.05, name: 'level 1, first swing' },
    { id: 9, mode: 'key', stage: 2, swing: 1.25, name: 'level 9, Night Relay' },
    { id: 17, mode: 'mouse', stage: 2, swing: 1.15, name: 'level 17, Long Way Round' }
  ];
  for (const s of shots) {
    await page.evaluate((id) => window.Tetherfield.startLevel(id), s.id);
    await page.waitForFunction((id) => {
      const st = window.Tetherfield.state();
      return st.screen === 'play' && st.level && st.level.id === id;
    }, s.id);
    const ok = await flyAndShoot(page, s.id, s.mode, (stage, swing) => stage === s.stage && swing >= s.swing);
    if (!ok) throw new Error(`no screenshot taken for ${s.name}`);
    console.log(`wrote gameplay-${String(s.id).padStart(2, '0')}.png (${s.name})`);
  }

  // Endless shot: clear the run, start Endless, fly about 7 seconds, shot mid-swing.
  await page.evaluate(() => window.Tetherfield.startEndless(20261224));
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'endless');
  await sleep(420);
  await page.keyboard.down('Space');
  await page.waitForFunction(() => {
    const e = window.Tetherfield.state().endless;
    return e && e.probe.anchor >= 0;
  }, null, { timeout: 6000, polling: 20 });
  await sleep(1500);
  // Hold the swing for the shot.
  await page.screenshot({ path: new URL('gameplay-05-endless.png', OUT).pathname });
  await page.keyboard.up('Space');
  console.log('wrote gameplay-05-endless.png (endless)');
  await page.close();
} finally {
  await browser.close();
  server.close();
}
console.log('screenshots done');
