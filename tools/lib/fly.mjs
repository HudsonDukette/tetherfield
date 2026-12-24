// Scripted player for the browser test and the screenshot tool. Flies a level
// with the recorded route, using real keyboard or mouse input from Playwright.

import { wrapAngle } from '../../js/physics.js';

const W = 1600;
const H = 900;
const MIN_ROPE = 70;
const MIN_SWING = 0.8; // radians of swing before the release
const RELEASE_LEAD = 0.03; // seconds between the release decision and the key-up landing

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

// Fly level `levelId` with `routes[levelId]`, using real keyboard ('key') or
// mouse ('mouse') input. Returns the final state snapshot ('clear' expected).
export async function flyLevel({ page, state, LEVELS, routes, levelId, mode, timeoutMs = 45000 }) {
  const rec = routes[levelId];
  const level = LEVELS[levelId - 1];
  const route = rec.route;
  if (mode === 'key' && !rec.keyboardOk) throw new Error(`no keyboard route for level ${levelId}`);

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
    if (!st) throw new Error(`tether did not attach to anchor ${anchorIdx} (stage ${stage})`);
    if (st.level.state !== 'run') return st;
    if (st.level.probe.anchor !== anchorIdx) throw new Error(`tether went to anchor ${st.level.probe.anchor}, wanted ${anchorIdx} (stage ${stage})`);
    holding = true;
    attachT = null;
    return st;
  };
  const release = async () => {
    if (mode === 'key') await page.keyboard.up('Space');
    else await page.mouse.up();
    const st = await waitForState((s) => !s.level || s.screen !== 'play' || s.level.state !== 'run' || s.level.probe.anchor === -1, 1200);
    if (!st) throw new Error('tether did not let go');
    holding = false;
    attachT = null;
    return st;
  };

  try {
    while (true) {
      if (Date.now() - t0 > timeoutMs) {
        const st = await state();
        throw new Error(`player timeout at stage ${stage} (state ${st.level && st.level.state}, cause ${st.level && st.level.deadCause})`);
      }
      const st = await state();
      if (!st.level || st.screen !== 'play') return st;
      const lv = st.level;
      if (lv.state !== 'run') return st;
      const p = lv.probe;

      if (holding) {
        if (p.anchor !== route[stage].anchor) throw new Error(`tether is on anchor ${p.anchor}, wanted ${route[stage].anchor}`);
        if (attachT === null) attachT = lv.time;
        const swing = (lv.time - attachT) * Math.abs(p.omega) + 0.02;
        // Predictive release: the heading turns at exactly `omega`, so the time
        // until the velocity points at the aim point is (aim angle - heading) / omega.
        // Key-up lands a few ms after the decision, so aim for that lead time.
        const aim = aimPointFor(level, route, stage, rec.params.b);
        let timeToAim = Infinity;
        if (Math.abs(p.omega) > 1e-6) {
          const heading = Math.atan2(p.vy, p.vx);
          const target = Math.atan2(aim.y - p.y, aim.x - p.x);
          timeToAim = wrapAngle(target - heading) / p.omega;
        }
        if (swing >= MIN_SWING && timeToAim >= 0 && timeToAim <= RELEASE_LEAD) {
          const done = await release();
          stage++;
          cursorStage = -1;
          if (done.level.state !== 'run') return done;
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
        if (d <= rec.params.attachDist && d >= MIN_ROPE + 8) {
          const done = await press(anchorIdx);
          if (done && done.level.state !== 'run') return done;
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
