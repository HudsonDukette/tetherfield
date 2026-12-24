// Offline level designer for Tetherfield.
// Builds 25 levels, finds a flying route for each one with the autopilot, places
// hazards clear of that route, and writes js/levels.js plus tools/routes.json.
//
// Usage: node tools/design-levels.mjs

import { writeFileSync } from 'node:fs';
import { W, H, HIT_R } from '../js/physics.js';
import { searchRoute, replayRoute } from './lib/pilot.mjs';

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SPECS = [
  { name: 'First Light',      n: 2, hz: 0, drift: 0, speed: 300, ad: 150, b: 56, parMin: 10, parMax: 13, kb: true },
  { name: 'Drift Start',      n: 2, hz: 0, drift: 0, speed: 310, ad: 150, b: 56, parMin: 10, parMax: 13, kb: true },
  { name: 'Low Orbit',        n: 3, hz: 0, drift: 0, speed: 320, ad: 150, b: 56, parMin: 11, parMax: 15, kb: true },
  { name: 'Red Buoys',        n: 3, hz: 1, drift: 0, speed: 330, ad: 150, b: 56, parMin: 12, parMax: 15 },
  { name: 'Pendulum',         n: 3, hz: 1, drift: 0, speed: 340, ad: 150, b: 56, parMin: 12, parMax: 16 },
  { name: 'Crosswind',        n: 4, hz: 1, drift: 0, speed: 350, ad: 150, b: 56, parMin: 13, parMax: 17 },
  { name: 'Slingshot',        n: 4, hz: 2, drift: 0, speed: 360, ad: 150, b: 56, parMin: 13, parMax: 18 },
  { name: 'Coral Field',      n: 4, hz: 2, drift: 0, speed: 370, ad: 150, b: 56, parMin: 14, parMax: 18 },
  { name: 'Night Relay',      n: 4, hz: 2, drift: 1, speed: 380, ad: 150, b: 56, parMin: 14, parMax: 19 },
  { name: 'Midway Gate',      n: 5, hz: 2, drift: 0, speed: 390, ad: 150, b: 56, parMin: 15, parMax: 20 },
  { name: 'Tide Line',        n: 4, hz: 2, drift: 1, speed: 400, ad: 150, b: 56, parMin: 14, parMax: 19 },
  { name: 'Red Shift',        n: 4, hz: 3, drift: 1, speed: 410, ad: 150, b: 56, parMin: 15, parMax: 20 },
  { name: 'Arc Runner',       n: 5, hz: 2, drift: 0, speed: 420, ad: 150, b: 56, parMin: 16, parMax: 21 },
  { name: 'Drifters',         n: 5, hz: 3, drift: 1, speed: 420, ad: 150, b: 56, parMin: 16, parMax: 22 },
  { name: 'Deep Current',     n: 5, hz: 3, drift: 1, speed: 430, ad: 150, b: 56, parMin: 16, parMax: 21 },
  { name: 'Pinwheel',         n: 4, hz: 3, drift: 1, speed: 440, ad: 140, b: 52, parMin: 14, parMax: 18 },
  { name: 'Long Way Round',   n: 5, hz: 3, drift: 1, speed: 440, ad: 150, b: 56, parMin: 17, parMax: 22 },
  { name: 'Hazard Lane',      n: 5, hz: 4, drift: 0, speed: 450, ad: 150, b: 56, parMin: 17, parMax: 23 },
  { name: 'Six Anchors',      n: 6, hz: 3, drift: 0, speed: 460, ad: 150, b: 56, parMin: 18, parMax: 24 },
  { name: 'Swing State',      n: 5, hz: 4, drift: 1, speed: 460, ad: 150, b: 56, parMin: 17, parMax: 23 },
  { name: 'Ion Web',          n: 6, hz: 3, drift: 0, speed: 470, ad: 150, b: 56, parMin: 19, parMax: 25 },
  { name: 'Coral Maze',       n: 5, hz: 4, drift: 1, speed: 470, ad: 150, b: 56, parMin: 17, parMax: 23 },
  { name: 'Overdrive',        n: 6, hz: 4, drift: 1, speed: 480, ad: 150, b: 56, parMin: 20, parMax: 27 },
  { name: 'Last Arc',         n: 6, hz: 4, drift: 0, speed: 480, ad: 150, b: 56, parMin: 20, parMax: 27 },
  { name: 'Event Horizon',    n: 6, hz: 5, drift: 1, speed: 500, ad: 150, b: 56, parMin: 18, parMax: 25 }
];

function randRange(rng, a, b) { return a + rng() * (b - a); }
function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

function randomLayout(rng, spec) {
  const startY = randRange(rng, 260, 640);
  const ang = randRange(rng, -0.5, 0.5); // launch angle in radians, mostly to the right
  const start = {
    x: randRange(rng, 80, 130),
    y: startY,
    vx: Math.round(spec.speed * Math.cos(ang)),
    vy: Math.round(spec.speed * Math.sin(ang))
  };
  const gate = { x: Math.round(randRange(rng, 1270, 1500)), y: Math.round(randRange(rng, 140, 760)) };
  // Anchors are spread in left-to-right slots, so levels read left to right
  // and usually chain in slot order.
  const anchors = [];
  const x0 = 250, x1 = 1345;
  const slot = (x1 - x0) / spec.n;
  for (let i = 0; i < spec.n; i++) {
    let placed = false;
    for (let tries = 0; tries < 250 && !placed; tries++) {
      const a = {
        x: Math.round(randRange(rng, x0 + i * slot + 12, x0 + (i + 1) * slot - 12)),
        y: Math.round(randRange(rng, 180, 720))
      };
      if (dist(a, { x: 100, y: startY }) < 280) continue;
      if (dist(a, gate) < 205) continue;
      if (anchors.some((o) => dist(o, a) < 190)) continue;
      anchors.push(a);
      placed = true;
    }
    if (!placed) return null;
  }
  if (anchors.length < spec.n) return null;
  return { start, gate, anchors };
}

function placeHazards(rng, spec, level, samples) {
  const hazards = [];
  const clearance = 58;
  let guard = 0;
  while (hazards.length < spec.hz && guard++ < 900) {
    const wantDrift = hazards.length < spec.drift;
    const r = Math.round(randRange(rng, 24, 36));
    const h = { x: Math.round(randRange(rng, 150, 1450)), y: Math.round(randRange(rng, 130, 770)), r };
    let ampX = 0, ampY = 0;
    if (wantDrift) {
      ampX = Math.round(randRange(rng, 50, 120));
      ampY = Math.round(randRange(rng, 30, 90));
      // keep the whole drift path inside the field
      if (h.x + ampX > W - 90 || h.x - ampX < 90 || h.y + ampY > H - 90 || h.y - ampY < 90) continue;
      h.rate = Math.round(randRange(rng, 0.6, 1.3) * 100) / 100;
      h.phase = Math.round(randRange(rng, 0, Math.PI * 2) * 100) / 100;
    }
    if (dist(h, { x: 100, y: level.start.y }) < 230) continue;
    if (dist(h, level.gate) < 210) continue;
    if (level.anchors.some((a) => dist(a, h) < 120)) continue;
    if (hazards.some((o) => dist(o, h) < 190)) continue;
    let ok = true;
    for (const s of samples) {
      const ddx = s.x - h.x;
      const ddy = s.y - h.y;
      const d = Math.hypot(ddx, ddy);
      const amp = Math.hypot(ampX, ampY);
      if (d - amp < r + HIT_R + clearance) { ok = false; break; }
    }
    if (!ok) continue;
    if (wantDrift) h.drift = { x: ampX, y: ampY };
    hazards.push(h);
  }
  return hazards;
}

function parFor(time) {
  const p = Math.ceil(time * 1.25 * 2) / 2;
  return Math.min(30, Math.max(10, p));
}

const levels = [];
const routes = {};
const stats = [];

for (let li = 0; li < SPECS.length; li++) {
  const spec = SPECS[li];
  const seed = 0x7e7e2f00 + li * 977;
  let found = null;
  const hardMaxTime = Math.min(23.2, spec.parMax / 1.25);
  const dbg = { layout: 0, search: 0, par: 0, replay: 0, hz: 0 };
  for (let attempt = 0; attempt < 3000 && !found; attempt++) {
    const rng = mulberry32(seed + attempt * 7919);
    const layout = randomLayout(rng, spec);
    if (!layout) { dbg.layout++; continue; }
    const params = { attachDist: spec.ad, b: spec.b, maxTotal: 24.5 };
    const level = { id: li + 1, name: spec.name, par: 0, start: layout.start, anchors: layout.anchors, gate: layout.gate, hazards: [] };
    const res = searchRoute(level, params, { mustUseAll: true, maxTime: hardMaxTime, solutions: 3, maxNodes: 900 });
    if (!res) { dbg.search++; continue; }
    const replay = replayRoute(level, res.route, params);
    if (!replay) { dbg.replay++; continue; }
    const parTry = parFor(replay.time);
    if (parTry < spec.parMin || parTry > spec.parMax) { dbg.par++; continue; }
    if (spec.kb && !replay.keyboardOk) { dbg.par++; continue; }
    // place hazards and re-verify the route with hazards live
    let placed = [];
    for (let htry = 0; htry < 6; htry++) {
      placed = placeHazards(rng, spec, level, replay.samples);
      if (placed.length === spec.hz) break;
    }
    if (placed.length < spec.hz) { dbg.hz++; continue; }
    level.hazards = placed;
    const replay2 = replayRoute(level, res.route, params);
    if (!replay2) { dbg.hz++; continue; }
    const par = parFor(replay2.time);
    if (par < spec.parMin || par > spec.parMax) continue;
    level.par = par;
    found = { level, route: res.route, params: { attachDist: params.attachDist, b: params.b }, replay: replay2, par };
  }
  if (!found) {
    console.error(`FAILED to design level ${li + 1} (${spec.name})`, dbg);
    process.exit(1);
  }
  const { level, route, params, replay } = found;
  levels.push(level);
  routes[level.id] = { route, params, pilotTime: Math.round(replay.time * 100) / 100, keyboardOk: replay.keyboardOk };
  stats.push(`${String(level.id).padStart(2)} ${level.name.padEnd(15)} anchors=${level.anchors.length} hazards=${level.hazards.length} t=${replay.time.toFixed(2)}s par=${level.par.toFixed(1)}s kb=${replay.keyboardOk} route=${route.map((r) => `${r.anchor}${r.sideOut > 0 ? '+' : r.sideOut < 0 ? '-' : ''}`).join(' ')}`);
  console.log(stats[stats.length - 1]);
}

// Write js/levels.js
const header = `// Tetherfield levels. Generated and verified by tools/design-levels.mjs.
// Coordinates are in the 1600 x 900 play field. Each level has 2 to 6 anchors,
// an exit gate, optional hazards, and a par time in seconds.
`;
const body = `\nexport const LEVELS = ${JSON.stringify(levels, null, 2)};\n\nexport const LEVEL_COUNT = LEVELS.length;\nexport const ENDLESS_UNLOCK_LEVEL = 10;\n`;
writeFileSync(new URL('../js/levels.js', import.meta.url), header + body);
writeFileSync(new URL('./routes.json', import.meta.url), JSON.stringify(routes, null, 2) + '\n');
console.log('\nWrote js/levels.js and tools/routes.json');
