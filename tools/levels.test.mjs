// Level data tests: every level must be clearable by its recorded route.
// Run with: node --test tools/levels.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { W, H, GATE_R, PROBE_R } from '../js/physics.js';
import { LEVELS, LEVEL_COUNT, ENDLESS_UNLOCK_LEVEL } from '../js/levels.js';
import { replayRoute, aimPoint } from './lib/pilot.mjs';

const routes = JSON.parse(readFileSync(new URL('./routes.json', import.meta.url), 'utf8'));

test('there are 25 levels with 2 to 6 anchors and a par time of 10 to 30 seconds', () => {
  assert.equal(LEVEL_COUNT, 25);
  assert.equal(LEVELS.length, 25);
  for (const lv of LEVELS) {
    assert.ok(lv.anchors.length >= 2 && lv.anchors.length <= 6, `level ${lv.id} anchor count`);
    assert.ok(lv.par >= 10 && lv.par <= 30, `level ${lv.id} par ${lv.par}`);
    assert.ok(Number.isFinite(lv.par));
    assert.ok(lv.gate.x > GATE_R && lv.gate.x < W - GATE_R && lv.gate.y > GATE_R && lv.gate.y < H - GATE_R, `level ${lv.id} gate inside field`);
    for (const a of lv.anchors) {
      assert.ok(a.x > 80 && a.x < W - 80 && a.y > 80 && a.y < H - 80, `level ${lv.id} anchor inside field`);
    }
    for (const h of lv.hazards) {
      assert.ok(h.r >= 20 && h.r <= 40, `level ${lv.id} hazard radius`);
      assert.ok(h.x > 60 && h.x < W - 60 && h.y > 60 && h.y < H - 60, `level ${lv.id} hazard inside field`);
    }
  }
});

test('every level is cleared by its recorded route under par', () => {
  for (const lv of LEVELS) {
    const rec = routes[lv.id];
    assert.ok(rec, `route for level ${lv.id}`);
    const replay = replayRoute(lv, rec.route, rec.params);
    assert.ok(replay, `route for level ${lv.id} (${lv.name}) must finish`);
    assert.ok(replay.events.some((e) => e.type === 'gate'), `level ${lv.id} reaches the gate`);
    assert.ok(replay.time <= lv.par, `level ${lv.id} pilot time ${replay.time.toFixed(2)}s must be under par ${lv.par}s`);
    const anchorsUsed = new Set(rec.route.map((r) => r.anchor));
    assert.equal(anchorsUsed.size, lv.anchors.length, `level ${lv.id} route uses every anchor`);
    // The route never leaves the probe inside a hazard or outside the field.
    for (const s of replay.samples) {
      assert.ok(s.x >= 0 && s.x <= W && s.y >= 0 && s.y <= H, `level ${lv.id} route stays inside the field`);
      for (const h of lv.hazards) {
        const d = Math.hypot(s.x - h.x, s.y - h.y);
        assert.ok(d > h.r + PROBE_R, `level ${lv.id} route clears the hazard at ${h.x},${h.y}`);
      }
    }
  }
});

test('level 1 is the tutorial level and unlocks endless at level 10', () => {
  assert.equal(LEVELS[0].id, 1);
  assert.equal(LEVELS[0].hazards.length, 0);
  assert.ok(LEVELS[0].anchors.length === 2);
  assert.equal(ENDLESS_UNLOCK_LEVEL, 10);
  const rec = routes[1];
  assert.equal(rec.keyboardOk, true, 'level 1 route works with keyboard (nearest anchor to probe)');
  // Level 1 route check: aim points stay well inside the field.
  for (let k = 0; k < rec.route.length; k++) {
    const cur = rec.route[k];
    const next = k + 1 < rec.route.length ? rec.route[k + 1].anchor : -1;
    const aim = aimPoint(LEVELS[0], cur.anchor, next, cur.sideOut, rec.params.b);
    assert.ok(aim.x > 0 && aim.x < W && aim.y > 0 && aim.y < H, 'aim point inside field');
  }
});
