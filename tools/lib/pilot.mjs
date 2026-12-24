// Autopilot and route search for Tetherfield levels. Runs on the same physics
// module as the game, so a route found here is a route a player can fly.

import {
  W, H, MIN_ROPE, GATE_R, makeProbe, cloneProbe, tryAttach, detach,
  stepProbe, outOfField, hitsHazard, atGate, aimError
} from '../../js/physics.js';

export const DT = 1 / 60;
export const TOL = 0.04; // radians: release when the velocity points this close to the aim point
export const MIN_SWING = 0.8; // radians: every tether must swing at least this far before release

export const DEFAULT_PARAMS = {
  attachDist: 130,
  b: 48,
  minSwing: MIN_SWING,
  tol: TOL,
  maxFree: 6,
  maxOrbit: 12,
  maxTotal: 60
};

// Point the pilot aims at when it lets go of `fromAnchor` to head for `targetIdx`
// (-1 = the exit gate). The point is pushed `b` px sideways from an anchor so
// the flight line passes the next anchor at a right angle, not head on.
export function aimPoint(level, fromAnchorIdx, targetIdx, side, b) {
  if (targetIdx < 0) return { x: level.gate.x, y: level.gate.y };
  const A = level.anchors[fromAnchorIdx];
  const G = level.anchors[targetIdx];
  const dx = G.x - A.x;
  const dy = G.y - A.y;
  const d = Math.hypot(dx, dy) || 1;
  return { x: G.x + (-dy / d) * side * b, y: G.y + (dx / d) * side * b };
}

function dead(level, probe, t) {
  return outOfField(probe) || hitsHazard(probe, level.hazards || [], t);
}

// Fly free to anchor `anchorIdx`, tether it, swing, and let go toward
// `targetIdx` (an anchor index, or -1 for the gate). Returns the new free
// state, or null if the stage fails.
export function advance(state, level, anchorIdx, targetIdx, side, params, record = false) {
  const P = { ...DEFAULT_PARAMS, ...params };
  const probe = cloneProbe(state.probe);
  const anchors = level.anchors;
  let t = state.time;
  const samples = record ? state.samples.slice() : null;
  const events = record ? state.events.slice() : null;

  // 1. Free flight until the target anchor is in tether reach.
  let attached = false;
  const freeSteps = Math.floor(P.maxFree / DT);
  for (let i = 0; i < freeSteps; i++) {
    stepProbe(probe, anchors, DT);
    t += DT;
    if (record && i % 2 === 0) samples.push({ x: probe.x, y: probe.y, t });
    if (t > P.maxTotal) return null;
    if (dead(level, probe, t)) return null;
    if (atGate(probe, level.gate)) return null; // drifted through the gate too early (should not happen)
    const d = Math.hypot(probe.x - anchors[anchorIdx].x, probe.y - anchors[anchorIdx].y);
    if (d < MIN_ROPE) return null;
    if (d <= P.attachDist) {
      const nearest = nearestIndex(anchors, probe.x, probe.y);
      if (!tryAttach(probe, anchors, anchorIdx)) return null;
      if (record) events.push({ type: 'attach', anchor: anchorIdx, x: probe.x, y: probe.y, t, nearestOk: nearest === anchorIdx });
      attached = true;
      break;
    }
  }
  if (!attached) return null;

  // 2. Orbit until the tangent points at the aim point, then let go.
  const aim = aimPoint(level, anchorIdx, targetIdx, side, P.b);
  const orbitSteps = Math.floor(P.maxOrbit / DT);
  let swung = 0;
  for (let i = 0; i < orbitSteps; i++) {
    if (swung >= P.minSwing && aimError(probe, aim.x, aim.y) <= P.tol) {
      if (record) events.push({ type: 'release', anchor: anchorIdx, x: probe.x, y: probe.y, t });
      detach(probe);
      return { probe, time: t, samples, events };
    }
    stepProbe(probe, anchors, DT);
    swung += Math.abs(probe.omega) * DT;
    t += DT;
    if (record && i % 2 === 0) samples.push({ x: probe.x, y: probe.y, t });
    if (t > P.maxTotal) return null;
    if (dead(level, probe, t)) return null;
    if (atGate(probe, level.gate)) return null;
  }
  return null;
}

function nearestIndex(anchors, x, y) {
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i < anchors.length; i++) {
    const d = Math.hypot(anchors[i].x - x, anchors[i].y - y);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

// After the last release the probe flies free to the gate.
export function finishToGate(state, level, params, record = false) {
  const P = { ...DEFAULT_PARAMS, ...params };
  const probe = cloneProbe(state.probe);
  let t = state.time;
  const samples = record ? state.samples.slice() : null;
  const events = record ? state.events.slice() : null;
  const steps = Math.floor(Math.min(P.maxFree + 1, P.maxTotal) / DT);
  for (let i = 0; i < steps; i++) {
    stepProbe(probe, level.anchors, DT);
    t += DT;
    if (record && i % 2 === 0) samples.push({ x: probe.x, y: probe.y, t });
    if (t > P.maxTotal) return null;
    if (dead(level, probe, t)) return null;
    if (atGate(probe, level.gate)) {
      if (record) events.push({ type: 'gate', x: probe.x, y: probe.y, t });
      return { probe, time: t, samples, events };
    }
  }
  return null;
}

export function startState(level) {
  return {
    probe: makeProbe(level.start.x, level.start.y, level.start.vx, level.start.vy),
    time: 0,
    samples: [],
    events: []
  };
}

// Depth-first search for anchor routes. `mustUseAll` requires the route to use
// every anchor in the level. Returns { route, time, params } or null.
// route = [{ anchor, sideOut }, ...]
export function searchRoute(level, params = {}, opts = {}) {
  const P = { ...DEFAULT_PARAMS, ...params };
  const mustUseAll = opts.mustUseAll !== false;
  const maxNodes = opts.maxNodes || 2500;
  const want = opts.solutions || 1;
  const maxTime = opts.maxTime || P.maxTotal;
  const n = level.anchors.length;
  const found = [];
  let nodes = 0;
  let aborted = false;

  function dfs(state, anchorIdx, route, used) {
    if (aborted || nodes > maxNodes || found.length >= want) return;
    nodes++;
    if (state.time > maxTime) return;
    // Option: let go of this anchor and fly to the gate.
    if (route.length === n || !mustUseAll) {
      let st = null;
      try { st = advance(state, level, anchorIdx, -1, 0, P); } catch { st = null; }
      if (st) {
        const fin = finishToGate(st, level, P);
        if (fin && fin.time <= maxTime) {
          found.push({ route: route.map((r) => ({ ...r })), time: fin.time });
        }
      }
    }
    for (let next = 0; next < n; next++) {
      if (used[next]) continue;
      for (const side of [1, -1]) {
        if (aborted || nodes > maxNodes || found.length >= want) return;
        let st = null;
        try { st = advance(state, level, anchorIdx, next, side, P); } catch { st = null; }
        if (!st) continue;
        used[next] = true;
        const prev = route[route.length - 1];
        const prevSide = prev.sideOut;
        prev.sideOut = side; // side used when releasing from the current anchor toward `next`
        route.push({ anchor: next, sideOut: 0 });
        dfs(st, next, route, used);
        route.pop();
        prev.sideOut = prevSide;
        used[next] = false;
      }
    }
  }

  for (let first = 0; first < n; first++) {
    if (found.length >= want) break;
    const used = new Array(n).fill(false);
    used[first] = true;
    dfs(startState(level), first, [{ anchor: first, sideOut: 0 }], used);
  }
  found.sort((a, b) => a.time - b.time);
  if (!found.length) return null;
  const best = found[0];
  return { route: best.route, time: best.time, params: P, nodes };
}

// Replay a route with recording, so tests and screenshots can inspect it.
export function replayRoute(level, route, params = {}) {
  const P = { ...DEFAULT_PARAMS, ...params };
  let state = startState(level);
  for (let k = 0; k < route.length; k++) {
    const cur = route[k];
    const next = k + 1 < route.length ? route[k + 1].anchor : -1;
    state = advance(state, level, cur.anchor, next, cur.sideOut, P, true);
    if (!state) return null;
  }
  const fin = finishToGate(state, level, P, true);
  if (!fin) return null;
  return {
    time: fin.time,
    samples: fin.samples,
    events: fin.events,
    keyboardOk: fin.events.filter((e) => e.type === 'attach').every((e) => e.nearestOk)
  };
}
