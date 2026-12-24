// Physics unit tests for Tetherfield. Run with: node --test tools/physics.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  W, H, MIN_ROPE, MAX_ROPE, makeProbe, tryAttach, detach, stepProbe, speedOf,
  tangentialSpeed, signedTangential, outOfField, hitsHazard, atGate,
  nearestAnchorToPoint, hazardPos
} from '../js/physics.js';

const DT = 1 / 60;
const anchorAt = (x, y) => [{ x, y }];

test('tethered probe keeps tangential speed within 2 percent over 60 steps', () => {
  const anchors = anchorAt(500, 400);
  const p = makeProbe(500, 200, 400, 0); // 200 px above the anchor, flying sideways
  assert.equal(tryAttach(p, anchors, 0), true);
  assert.ok(Math.abs(p.rope - 200) < 1e-9, 'rope length is the start distance');

  const startTangential = tangentialSpeed(p, anchors[0]);
  assert.ok(Math.abs(startTangential - 400) < 1e-9, 'sling catch keeps full speed as tangential speed');

  let minR = Infinity;
  let maxR = -Infinity;
  for (let i = 0; i < 60; i++) {
    stepProbe(p, anchors, DT);
    const ts = tangentialSpeed(p, anchors[0]);
    const drift = Math.abs(ts - startTangential) / startTangential;
    assert.ok(drift < 0.02, `step ${i}: tangential speed ${ts} is ${(drift * 100).toFixed(3)}% off`);
    const r = Math.hypot(p.x - anchors[0].x, p.y - anchors[0].y);
    minR = Math.min(minR, r);
    maxR = Math.max(maxR, r);
  }
  assert.ok(maxR - minR < 1e-6, 'rope length holds for the whole swing');
  assert.ok(Math.abs(maxR - 200) < 1e-6);
  assert.ok(Math.abs(speedOf(p) - startTangential) / startTangential < 1e-9, 'speed holds');
  assert.ok(p.x > 500, 'probe swung right around the anchor');
  assert.ok(p.vx < 399, 'velocity direction changed');
});

test('tangential speed holds across many radii and swing directions', () => {
  for (const [dx, dy, vx, vy] of [
    [200, 0, 0, 350], [0, -260, -480, 0], [-140, 140, 300, 180], [310, 90, -210, 420]
  ]) {
    const anchors = anchorAt(800, 450);
    const p = makeProbe(800 + dx, 450 + dy, vx, vy);
    assert.equal(tryAttach(p, anchors, 0), true);
    const before = tangentialSpeed(p, anchors[0]);
    const rope = p.rope;
    for (let i = 0; i < 60; i++) {
      stepProbe(p, anchors, DT);
      const ts = tangentialSpeed(p, anchors[0]);
      assert.ok(Math.abs(ts - before) / before < 0.02);
      assert.ok(Math.abs(Math.hypot(p.x - 800, p.y - 450) - rope) < 1e-6);
    }
  }
});

test('release keeps the current velocity', () => {
  const anchors = anchorAt(500, 400);
  const p = makeProbe(500, 200, 400, 0);
  tryAttach(p, anchors, 0);
  for (let i = 0; i < 25; i++) stepProbe(p, anchors, DT);
  const vx = p.vx;
  const vy = p.vy;
  const speed = speedOf(p);
  detach(p);
  assert.equal(p.anchor, -1);
  assert.equal(p.vx, vx);
  assert.equal(p.vy, vy);
  // Free flight is a straight line at constant velocity.
  for (let i = 0; i < 30; i++) stepProbe(p, anchors, DT);
  assert.equal(p.vx, vx);
  assert.equal(p.vy, vy);
  assert.ok(Math.abs(speedOf(p) - speed) < 1e-9);
});

test('sling catch keeps speed and picks the swing side from the pass', () => {
  const anchors = anchorAt(500, 400);
  // Glancing pass above the anchor, moving right: tangential part is positive, speed stays 400.
  const a = makeProbe(400, 260, 400, 0);
  assert.equal(tryAttach(a, anchors, 0), true);
  assert.ok(Math.abs(speedOf(a) - 400) < 1e-9);
  assert.ok(signedTangential(a, anchors[0]) > 0, 'passing above swings counter-clockwise');
  // Glancing pass below the anchor, moving right: opposite swing side, speed still 400.
  const b = makeProbe(400, 540, 400, 0);
  assert.equal(tryAttach(b, anchors, 0), true);
  assert.ok(Math.abs(speedOf(b) - 400) < 1e-9);
  assert.ok(signedTangential(b, anchors[0]) < 0, 'passing below swings clockwise');
  // Head-on shot: still no stall, full speed on the tangent.
  const c = makeProbe(500, 700, 0, -450);
  assert.equal(tryAttach(c, anchors, 0), true);
  assert.ok(Math.abs(speedOf(c) - 450) < 1e-9);
  assert.ok(Math.abs(tangentialSpeed(c, anchors[0]) - 450) < 1e-9);
});

test('tether only fires inside rope range', () => {
  const anchors = anchorAt(500, 400);
  const tooClose = makeProbe(500, 400 - (MIN_ROPE - 1), 100, 0);
  assert.equal(tryAttach(tooClose, anchors, 0), false);
  assert.equal(tooClose.anchor, -1);
  const tooFar = makeProbe(500, 400 + MAX_ROPE + 1, 100, 0);
  assert.equal(tryAttach(tooFar, anchors, 0), false);
  const edge = makeProbe(500, 400 + MAX_ROPE, 100, 0);
  assert.equal(tryAttach(edge, anchors, 0), true);
  assert.equal(edge.anchor, 0);
});

test('nearest anchor picks the closest one', () => {
  const anchors = [{ x: 100, y: 100 }, { x: 800, y: 300 }, { x: 400, y: 700 }];
  assert.equal(nearestAnchorToPoint(anchors, 700, 320), 1);
  assert.equal(nearestAnchorToPoint(anchors, 90, 140), 0);
  assert.equal(nearestAnchorToPoint(anchors, 420, 720), 2);
});

test('field bounds, hazards and gate checks', () => {
  const p = makeProbe(W - 5, 100, 300, 0);
  assert.equal(outOfField(p), false);
  stepProbe(p, [], DT); // 5 px step to x = W: still inside
  assert.equal(outOfField(p), false);
  stepProbe(p, [], DT);
  assert.equal(outOfField(p), true);

  const hazards = [{ x: 300, y: 300, r: 30 }, { x: 900, y: 500, r: 26, drift: { x: 60, y: 0 }, rate: 1, phase: 0 }];
  assert.equal(hitsHazard(makeProbe(300 + 37, 300, 0, 0), hazards, 0), true);
  assert.equal(hitsHazard(makeProbe(300 + 60, 300, 0, 0), hazards, 0), false);
  const moved = hazardPos(hazards[1], Math.PI / 2);
  assert.ok(Math.abs(moved.x - 960) < 1e-9 && Math.abs(moved.y - 500) < 1e-9, 'drifting hazard moves with level time');
  assert.equal(hitsHazard(makeProbe(960, 500, 0, 0), hazards, Math.PI / 2), true);

  const gate = { x: 1200, y: 450 };
  assert.equal(atGate(makeProbe(1245, 450, 0, 0), gate), true);
  assert.equal(atGate(makeProbe(1247, 450, 0, 0), gate), false);
});
