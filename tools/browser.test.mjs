// Headless browser test for Tetherfield (Playwright + Chromium).
// Covers: page load with zero console errors, tether fire and release with key
// events on level 1, a scripted keyboard run to the gate, level advance, the
// pause menu, mute button, level select, mouse aiming on level 10, the Endless
// unlock, Endless mode, and a drift death with automatic restart.
//
// Run with: node tools/browser.test.mjs   (or: npm run test:browser)

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { startServer } from './serve.mjs';
import { aimError, wrapAngle } from '../js/physics.js';
import { LEVELS } from '../js/levels.js';
import routes from './routes.json' with { type: 'json' };

const W = 1600;
const H = 900;
const MIN_ROPE = 70;
const MAX_ROPE = 680;
const MIN_SWING = 0.8;
const RELEASE_TOL = 0.03;
const LEAD = 0.02; // seconds of reaction-time lead for the release

const ctx = { server: null, url: '', browser: null, page: null, errors: [], pageErrors: [], foreignRequests: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = () => ctx.page.evaluate(() => window.Tetherfield.state());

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

async function canvasPoint(x, y) {
  const rect = await ctx.page.evaluate(() => {
    const r = document.getElementById('game').getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  return { x: rect.left + (x / W) * rect.width, y: rect.top + (y / H) * rect.height };
}

// Fly a level with the recorded route, using real keyboard or mouse input.
// Returns the final state snapshot (screen 'clear' expected).
async function flyLevel(levelId, mode, timeoutMs = 45000) {
  const page = ctx.page;
  const rec = routes[levelId];
  const level = LEVELS[levelId - 1];
  const route = rec.route;
  assert.ok(rec, `route for level ${levelId}`);
  if (mode === 'key') assert.ok(rec.keyboardOk, `keyboard mode route for level ${levelId}`);

  let stage = 0;
  let holding = false;
  let attachT = null;
  let cursorStage = -1;
  const t0 = Date.now();

  const waitForState = async (pred, ms = 1000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const st = await state();
      if (pred(st)) return st;
      await sleep(1);
    }
    return null;
  };

  const press = async (anchorIdx) => {
    if (mode === 'key') await page.keyboard.down('Space');
    else await page.mouse.down();
    // Input events and page state reads use different channels, so wait for the tether to bite.
    const st = await waitForState((s) => !s.level || s.screen !== 'play' || s.level.state !== 'run' || s.level.probe.anchor === anchorIdx, 1200);
    if (!st) throw new Error(`tether did not attach to anchor ${anchorIdx}`);
    holding = true;
    attachT = null;
  };
  const release = async () => {
    if (mode === 'key') await page.keyboard.up('Space');
    else await page.mouse.up();
    const st = await waitForState((s) => !s.level || s.screen !== 'play' || s.level.state !== 'run' || s.level.probe.anchor === -1, 1200);
    if (!st) throw new Error('tether did not let go');
    holding = false;
    attachT = null;
  };

  try {
    while (true) {
      if (Date.now() - t0 > timeoutMs) throw new Error(`autopilot timeout at stage ${stage}`);
      const st = await state();
      if (!st.level || st.screen !== 'play') return st;
      const lv = st.level;
      if (lv.state !== 'run') return st;
      const p = lv.probe;

      if (holding) {
        if (p.anchor !== route[stage].anchor) throw new Error(`tether is on anchor ${p.anchor}, wanted ${route[stage].anchor}`);
        if (attachT === null) attachT = lv.time;
        const swing = (lv.time - attachT) * Math.abs(p.omega) + 0.02;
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
          const pt = await canvasPoint(A.x, A.y);
          await page.mouse.move(pt.x, pt.y);
          await page.mouse.move(pt.x, pt.y);
          cursorStage = stage;
        }
        const d = Math.hypot(p.x - A.x, p.y - A.y);
        if (d <= rec.params.attachDist && d >= MIN_ROPE + 8) {
          await press(anchorIdx);
        }
      }
      // stage === route.length and free: glide into the gate.
    }
  } finally {
    if (holding) {
      if (mode === 'key') await page.keyboard.up('Space').catch(() => {});
      else await page.mouse.up().catch(() => {});
    }
  }
}

before(async () => {
  const started = await startServer(0);
  ctx.server = started.server;
  ctx.url = started.url;
  ctx.browser = await chromium.launch();
  const context = await ctx.browser.newContext({ viewport: { width: 1280, height: 720 } });
  ctx.page = await context.newPage();
  ctx.page.on('console', (m) => { if (m.type() === 'error') ctx.errors.push(m.text()); });
  ctx.page.on('pageerror', (e) => ctx.pageErrors.push(String(e && e.message ? e.message : e)));
  ctx.page.on('request', (req) => {
    const u = req.url();
    if (!u.startsWith(ctx.url) && !u.startsWith('data:')) ctx.foreignRequests.push(u);
  });
  await ctx.page.goto(`${ctx.url}/index.html`, { waitUntil: 'load' });
  await ctx.page.waitForFunction(() => !!window.Tetherfield);
  await sleep(250);
});

after(async () => {
  if (ctx.browser) await ctx.browser.close();
  if (ctx.server) ctx.server.close();
});

test('loads index.html with no console errors and shows the main menu', async () => {
  const st = await state();
  assert.equal(st.screen, 'menu');
  assert.equal(await ctx.page.title(), 'Tetherfield');
  assert.equal(await ctx.page.isVisible('#screen-menu'), true);
  assert.equal(await ctx.page.isVisible('#hud'), false);
  assert.equal(await ctx.page.locator('#btn-play').textContent(), 'Play');
  assert.equal(await ctx.page.locator('#btn-endless').isDisabled(), true, 'Endless starts locked');
  assert.equal(ctx.errors.length, 0, `console errors: ${ctx.errors.join(' | ')}`);
  assert.equal(ctx.pageErrors.length, 0, `page errors: ${ctx.pageErrors.join(' | ')}`);
  assert.deepEqual(ctx.foreignRequests, [], 'no requests outside the game folder');
});

test('level 1: Space fires a tether, the swing holds speed and rope length, release keeps velocity', async () => {
  const page = ctx.page;
  await page.click('#btn-play');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'play' && window.Tetherfield.state().level.id === 1);
  const s0 = await state();
  assert.equal(s0.level.state, 'run');
  assert.ok(Math.abs(s0.level.probe.speed - 300) < 1, 'start speed is 300');

  // Fire with the keyboard.
  await page.keyboard.down('Space');
  await page.waitForFunction(() => window.Tetherfield.state().level.probe.anchor >= 0, null, { timeout: 3000 });
  const s1 = await state();
  assert.equal(s1.level.probe.anchor, 0, 'tether went to the nearest anchor');
  assert.ok(s1.level.probe.rope >= MIN_ROPE && s1.level.probe.rope <= MAX_ROPE, 'rope length inside range');
  assert.ok(Math.abs(s1.level.probe.speed - 300) < 3, 'sling catch keeps speed');

  // Hold: the probe swings on a circle. Wait about 0.4 s of swing.
  await sleep(420);
  const s2 = await state();
  assert.equal(s2.level.state, 'run', 'still alive while swinging');
  assert.equal(s2.level.probe.anchor, 0, 'tether still held');
  const rope1 = s1.level.probe.rope;
  assert.ok(Math.abs(s2.level.probe.rope - rope1) < 0.001, 'rope length holds');
  assert.ok(Math.abs(s2.level.probe.speed - s1.level.probe.speed) / s1.level.probe.speed < 0.02, 'tangential speed within 2% during swing');
  const h1 = Math.atan2(s1.level.probe.vy, s1.level.probe.vx);
  const h2 = Math.atan2(s2.level.probe.vy, s2.level.probe.vx);
  const turned = Math.abs(wrapAngle(h2 - h1));
  assert.ok(turned > 0.06, `velocity turned along the arc (turned ${turned.toFixed(3)} rad)`);
  const moved = Math.hypot(s2.level.probe.x - s1.level.probe.x, s2.level.probe.y - s1.level.probe.y);
  assert.ok(moved > 15, 'probe travelled along the arc');

  // Release with the keyboard: velocity is kept.
  await page.keyboard.up('Space');
  await page.waitForFunction(() => window.Tetherfield.state().level.probe.anchor === -1, null, { timeout: 1500 });
  const s3 = await state();
  assert.equal(s3.level.probe.anchor, -1, 'tether released');
  assert.ok(Math.abs(s3.level.probe.speed - s2.level.probe.speed) / s2.level.probe.speed < 0.02, 'release keeps speed');
  const h3 = Math.atan2(s3.level.probe.vy, s3.level.probe.vx);
  assert.ok(Math.abs(wrapAngle(h3 - h2)) < 0.08, 'release keeps velocity direction');
  assert.deepEqual(ctx.errors, [], 'no console errors during the fire and release');
});

test('R restarts the current level with a fresh timer', async () => {
  const page = ctx.page;
  await sleep(250);
  const before = await state();
  assert.ok(before.level.time > 0.3);
  await page.keyboard.press('KeyR');
  await page.waitForFunction(() => {
    const s = window.Tetherfield.state();
    return s.screen === 'play' && s.level && s.level.id === 1 && s.level.time < 0.2 && s.level.state === 'run';
  }, null, { timeout: 2000 });
  const s = await state();
  assert.equal(s.level.id, 1);
  assert.equal(s.level.probe.anchor, -1);
  assert.ok(Math.hypot(s.level.probe.x - LEVELS[0].start.x, s.level.probe.y - LEVELS[0].start.y) < 40, 'probe is back at the start');
});

test('scripted keyboard run clears level 1, saves a best time, and advances to level 2', async () => {
  const page = ctx.page;
  const final = await flyLevel(1, 'key');
  assert.equal(final.screen, 'clear', `expected clear screen, got ${final.screen}`);
  assert.equal(final.level.state, 'clear', 'level state is clear');
  assert.equal(final.level.id, 1);
  assert.ok(final.level.time <= LEVELS[0].par, `pilot time ${final.level.time.toFixed(2)}s is under par ${LEVELS[0].par}s`);
  assert.equal(final.best['1'], Math.round(final.level.time * 1000), 'best time saved in localStorage data');
  assert.equal(final.maxUnlocked, 2, 'level 2 unlocked');

  // Clear screen content and focus.
  assert.equal(await page.isVisible('#screen-clear'), true);
  assert.match(await page.locator('#clear-kicker').textContent(), /Level 1 clear/);
  assert.equal(await page.locator('#clear-title').textContent(), 'First Light');
  assert.equal(await page.locator('#btn-next').textContent(), 'Next Level');
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'btn-next', 'Next Level button has focus');
  assert.match(await page.locator('#clear-note').textContent(), /First clear time saved/);

  // Press Enter on the focused Next Level button: the level advances.
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => {
    const s = window.Tetherfield.state();
    return s.screen === 'play' && s.level && s.level.id === 2 && s.level.state === 'run';
  }, null, { timeout: 2000 });
  assert.equal(await page.isVisible('#screen-clear'), false);
  assert.equal(await page.locator('#hud-mode').textContent(), 'LEVEL 02 / 25');
  assert.equal(await page.locator('#hud-name').textContent(), LEVELS[1].name);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('tetherfield.save.v1')));
  assert.ok(stored.best['1'] > 0, 'best time is stored in localStorage');
});

test('pause menu, resume, and the mute button work', async () => {
  const page = ctx.page;
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'pause', null, { timeout: 1500 });
  assert.equal(await page.isVisible('#screen-pause'), true);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'btn-resume', 'Resume has focus');
  assert.match(await page.locator('#pause-sub').textContent(), /Level 2/);
  const pausedTime = (await state()).level.time;
  await sleep(300);
  assert.equal((await state()).level.time, pausedTime, 'timer is frozen while paused');

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'play', null, { timeout: 1500 });
  assert.equal(await page.isVisible('#screen-pause'), false);

  await page.click('#btn-pause');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'pause');
  await page.click('#btn-resume');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'play');

  await page.click('#btn-mute');
  const muted = await state();
  assert.equal(muted.saved.muted, true);
  assert.equal(await page.locator('#btn-mute').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#btn-mute').textContent(), 'Sound: off');
  await page.click('#btn-mute');
  const unmuted = await state();
  assert.equal(unmuted.saved.muted, false);
  assert.equal(await page.locator('#btn-mute').getAttribute('aria-pressed'), 'false');
  assert.equal(ctx.errors.length, 0, `console errors: ${ctx.errors.join(' | ')}`);
});

test('level 10: mouse aiming clears the level and unlocks Endless mode', async () => {
  const page = ctx.page;
  await page.evaluate(() => window.Tetherfield.startLevel(10));
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'play' && window.Tetherfield.state().level.id === 10);
  const before = await state();
  assert.equal(before.unlockedEndless, false);

  const final = await flyLevel(10, 'mouse');
  assert.equal(final.screen, 'clear', `expected clear screen, got ${final.screen} (${final.level && final.level.deadCause})`);
  assert.equal(final.level.state, 'clear');
  assert.ok(final.level.time <= LEVELS[9].par, `level 10 time ${final.level.time.toFixed(2)}s under par ${LEVELS[9].par}s`);
  assert.equal(final.unlockedEndless, true, 'Endless unlocks after level 10');
  assert.ok(final.best['10'] > 0, 'level 10 best time saved');
  assert.match(await page.locator('#clear-note').textContent(), /Endless mode unlocked/);

  await page.keyboard.press('Enter'); // focused Next Level button
  await page.waitForFunction(() => {
    const s = window.Tetherfield.state();
    return s.screen === 'play' && s.level && s.level.id === 11;
  }, null, { timeout: 2000 });
  assert.equal((await state()).level.id, 11);
});

test('level select grid shows 25 levels, locks, best times, and the unlocked Endless tile', async () => {
  const page = ctx.page;
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'pause');
  await page.click('#btn-pause-select');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'select');
  assert.equal(await page.isVisible('#screen-select'), true);
  const tiles = await page.locator('#level-grid button.tile').count();
  assert.equal(tiles, 25);
  assert.equal(await page.locator('#level-grid button.tile[data-level="1"]').isDisabled(), false);
  assert.equal(await page.locator('#level-grid button.tile[data-level="2"]').isDisabled(), false);
  assert.equal(await page.locator('#level-grid button.tile[data-level="3"]').isDisabled(), true, 'level 3 is still locked');
  assert.match(await page.locator('#level-grid button.tile[data-level="1"] .tile-best').textContent(), /^Best \d+\.\d\ds$/);
  assert.match(await page.locator('#level-grid button.tile[data-level="10"] .tile-best').textContent(), /^Best \d+\.\d\ds$/);
  assert.equal(await page.locator('#level-grid button.tile[data-level="10"]').isDisabled(), false, 'a cleared level stays playable');
  assert.equal(await page.locator('#level-grid button.tile[data-level="11"]').isDisabled(), false, 'level 11 unlocked by the level 10 clear');
  assert.equal(await page.locator('#level-grid button.tile[data-level="11"] .tile-best').textContent(), 'Not cleared');
  assert.equal(await page.locator('#level-grid button.tile[data-level="3"] .tile-best').textContent(), 'Locked');
  assert.equal(await page.locator('#level-grid button.tile[data-level="12"]').isDisabled(), true, 'level 12 is still locked');
  assert.equal(await page.locator('#btn-endless-select').isDisabled(), false, 'Endless tile unlocked');
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'select-title', 'level select heading has focus');

  // Keyboard focus moves from the heading to the first unlocked tile and shows a focus ring.
  await page.keyboard.press('Tab');
  const focusInfo = await page.evaluate(() => {
    const a = document.activeElement;
    const cs = getComputedStyle(a);
    return { cls: a.className, level: a.dataset.level, outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth };
  });
  assert.match(focusInfo.cls, /tile/, 'Tab reaches the level tiles');
  assert.notEqual(focusInfo.outlineStyle, 'none', 'keyboard focus ring exists on level tiles');
  assert.notEqual(focusInfo.outlineWidth, '0px', 'keyboard focus ring has width');

  await page.click('#btn-select-back');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'menu');
  assert.equal(await page.locator('#btn-endless').isDisabled(), false, 'Endless button unlocked on the menu');
  assert.equal(await page.isVisible('#menu-note'), false);
});

test('Endless mode starts from the menu, generates anchors ahead, scores distance, and pauses', async () => {
  const page = ctx.page;
  await page.click('#btn-endless');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'endless' && window.Tetherfield.state().endless);
  const a = await state();
  assert.equal(a.endless.state, 'run');
  assert.ok(a.endless.anchors >= 3, `anchors ahead: ${a.endless.anchors}`);
  await sleep(900);
  const b = await state();
  assert.equal(b.endless.state, 'run', 'probe is flying');
  assert.ok(b.endless.meters > 20, `distance grows (${b.endless.meters} m)`);
  assert.ok(b.endless.camX > 0, 'camera scrolls with the probe');
  assert.ok(b.endless.anchors >= 3, 'anchors keep spawning ahead');
  assert.equal(await page.locator('#hud-mode').textContent(), 'ENDLESS');
  assert.match(await page.locator('#hud-time').textContent(), /^\d+ m$/);

  // Pause works in Endless and shows the distance.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'pause');
  assert.match(await page.locator('#pause-sub').textContent(), /Endless/);
  const frozen = (await state()).endless.time;
  await sleep(200);
  assert.equal((await state()).endless.time, frozen, 'Endless timer frozen while paused');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'endless');

  // Restart button starts a fresh run.
  await page.click('#btn-restart');
  await page.waitForFunction(() => {
    const s = window.Tetherfield.state();
    return s.screen === 'endless' && s.endless && s.endless.time < 0.4 && s.endless.meters < 40;
  }, null, { timeout: 2000 });
  assert.equal(ctx.errors.length, 0, `console errors: ${ctx.errors.join(' | ')}`);
});

test('drifting off the field causes a death and an automatic restart on the same level', async () => {
  const page = ctx.page;
  await page.evaluate(() => window.Tetherfield.startLevel(1));
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'play' && window.Tetherfield.state().level.id === 1);
  // No input: the probe flies straight out of the right edge (about 5.2 s).
  await page.waitForFunction(() => window.Tetherfield.state().level.state === 'dead', null, { timeout: 9000 });
  const dead = await state();
  assert.equal(dead.level.deadCause, 'drift');
  assert.equal(await page.locator('#hud-mode').textContent(), 'LEVEL 01 / 25');
  // Automatic restart after the short death beat.
  await page.waitForFunction(() => {
    const s = window.Tetherfield.state();
    return s.screen === 'play' && s.level && s.level.state === 'run' && s.level.time < 1.2;
  }, null, { timeout: 3000 });
  const again = await state();
  assert.equal(again.level.id, 1, 'same level after death');
  assert.equal(again.level.state, 'run');
});

test('no console errors, page errors, or outside requests during the whole run', () => {
  assert.deepEqual(ctx.errors, [], `console errors: ${ctx.errors.join(' | ')}`);
  assert.deepEqual(ctx.pageErrors, [], `page errors: ${ctx.pageErrors.join(' | ')}`);
  assert.deepEqual(ctx.foreignRequests, [], `outside requests: ${ctx.foreignRequests.join(' | ')}`);
});
