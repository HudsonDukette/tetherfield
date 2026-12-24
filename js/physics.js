// Tetherfield physics. Pure functions, no DOM. Shared by the game and the tests.
//
// Rules:
// - A free probe keeps its velocity (no drag, no gravity in open space).
// - A tethered probe moves on a circle around its anchor. Rope length holds.
//   The tangential speed holds for the whole swing.
// - Release keeps the current velocity.
// - The sling catch: when the tether fires, the probe keeps its speed and its
//   velocity turns to the tangent of the new swing. The side of the anchor the
//   probe flies past picks the swing direction. Momentum is never lost, so a
//   clean chain of anchors keeps full speed.

export const W = 1600;
export const H = 900;
export const PROBE_R = 10;
export const GATE_R = 46;
export const MIN_ROPE = 70;
export const MAX_ROPE = 680;
export const HIT_R = 8;

export function makeProbe(x, y, vx, vy) {
  return { x, y, vx, vy, anchor: -1, rope: 0, omega: 0 };
}

export function cloneProbe(p) {
  return { x: p.x, y: p.y, vx: p.vx, vy: p.vy, anchor: p.anchor, rope: p.rope, omega: p.omega };
}

export function speedOf(p) {
  return Math.hypot(p.vx, p.vy);
}

// Tangential speed of a tethered probe (signed, along perp(n)).
export function signedTangential(p, anchor) {
  const dx = p.x - anchor.x;
  const dy = p.y - anchor.y;
  const r = Math.hypot(dx, dy) || 1;
  const nx = dx / r;
  const ny = dy / r;
  return nx * p.vy - ny * p.vx;
}

export function tangentialSpeed(p, anchor) {
  return Math.abs(signedTangential(p, anchor));
}

export function nearestAnchorToPoint(anchors, x, y) {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < anchors.length; i++) {
    const d = Math.hypot(anchors[i].x - x, anchors[i].y - y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// Attach the probe to anchor `index` if the anchor is in rope range.
// Returns true when the tether fired.
export function tryAttach(probe, anchors, index) {
  const a = anchors[index];
  if (!a) return false;
  const dx = probe.x - a.x;
  const dy = probe.y - a.y;
  const r = Math.hypot(dx, dy);
  if (r < MIN_ROPE || r > MAX_ROPE) return false;
  const nx = dx / r;
  const ny = dy / r;
  const speed = speedOf(probe);
  const tangential = nx * probe.vy - ny * probe.vx; // velocity along perp(n) = (-ny, nx)
  // Keep the full speed. Pick the swing side from the tangential part; a
  // perfectly head-on shot swings counter-clockwise.
  const signed = (Math.abs(tangential) > 1e-6 ? Math.sign(tangential) : 1) * speed;
  probe.anchor = index;
  probe.rope = r;
  probe.omega = signed / r; // radians per second, constant while the rope holds
  probe.vx = -ny * signed;
  probe.vy = nx * signed;
  return true;
}

export function detach(probe) {
  probe.anchor = -1;
  probe.rope = 0;
  probe.omega = 0;
}

// Advance the probe by dt seconds.
export function stepProbe(probe, anchors, dt) {
  if (probe.anchor < 0) {
    probe.x += probe.vx * dt;
    probe.y += probe.vy * dt;
    return;
  }
  const a = anchors[probe.anchor];
  const ang = Math.atan2(probe.y - a.y, probe.x - a.x) + probe.omega * dt;
  const nx = Math.cos(ang);
  const ny = Math.sin(ang);
  probe.x = a.x + nx * probe.rope;
  probe.y = a.y + ny * probe.rope;
  const vt = probe.omega * probe.rope;
  probe.vx = -ny * vt;
  probe.vy = nx * vt;
}

export function outOfField(probe) {
  return probe.x < 0 || probe.x > W || probe.y < 0 || probe.y > H;
}

// Hazard centre at level time t (hazards can drift on a slow sine path).
export function hazardPos(h, t) {
  if (!h.drift) return { x: h.x, y: h.y };
  const s = Math.sin((h.phase || 0) + t * (h.rate || 1));
  return { x: h.x + (h.drift.x || 0) * s, y: h.y + (h.drift.y || 0) * s };
}

export function hitsHazard(probe, hazards, t) {
  for (let i = 0; i < hazards.length; i++) {
    const h = hazards[i];
    const p = hazardPos(h, t);
    const dx = probe.x - p.x;
    const dy = probe.y - p.y;
    const rr = h.r + HIT_R;
    if (dx * dx + dy * dy < rr * rr) return true;
  }
  return false;
}

export function atGate(probe, gate, radius = GATE_R) {
  const dx = probe.x - gate.x;
  const dy = probe.y - gate.y;
  return dx * dx + dy * dy <= radius * radius;
}

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Angle between the probe velocity and the direction from the probe to (x, y).
export function aimError(probe, x, y) {
  const va = Math.atan2(probe.vy, probe.vx);
  const ta = Math.atan2(y - probe.y, x - probe.x);
  return Math.abs(wrapAngle(va - ta));
}
