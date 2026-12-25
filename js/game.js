// Tetherfield game shell: input, screens, game loop and canvas rendering.

import {
  W, H, PROBE_R, GATE_R, MIN_ROPE, MAX_ROPE, makeProbe, stepProbe, tryAttach, detach,
  nearestAnchorToPoint, hazardPos, hitsHazard, outOfField, atGate
} from './physics.js';
import { LEVELS, LEVEL_COUNT, ENDLESS_UNLOCK_LEVEL } from './levels.js';
import { Sfx } from './audio.js';

const DT = 1 / 60;
const SAVE_KEY = 'tetherfield.save.v1';
const TAU = Math.PI * 2;
const COVER_W = 1260;
const COVER_H = 1000;

const COL = {
  bg0: '#040714',
  bg1: '#0b1538',
  cyan: '#67e8f9',
  cyanSoft: '#a5f3fc',
  white: '#f4f9ff',
  dim: '#8ea7cf',
  coral: '#ff5a4e',
  coralDeep: '#b3243a',
  coralLight: '#ff9d8f'
};

// ---------- small helpers ----------

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const $ = (id) => document.getElementById(id);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fmtSec(sec) { return `${sec.toFixed(2)}s`; }
function fmtMs(ms) { return `${(ms / 1000).toFixed(2)}s`; }
function pad2(n) { return String(n).padStart(2, '0'); }

// ---------- DOM ----------

const canvas = $('game');
const ctx = canvas.getContext('2d');
const hud = $('hud');
const el = {
  mode: $('hud-mode'), name: $('hud-name'), time: $('hud-time'), sub: $('hud-sub'),
  screens: {
    menu: $('screen-menu'), select: $('screen-select'), pause: $('screen-pause'),
    clear: $('screen-clear'), endlessOver: $('screen-endless-over')
  },
  play: $('btn-play'), selectBtn: $('btn-select'), endlessBtn: $('btn-endless'), menuNote: $('menu-note'),
  grid: $('level-grid'), endlessSelect: $('btn-endless-select'), selectBack: $('btn-select-back'), selectTitle: $('select-title'),
  pauseSub: $('pause-sub'), resume: $('btn-resume'), pauseRestart: $('btn-pause-restart'),
  pauseSelect: $('btn-pause-select'), pauseMenu: $('btn-pause-menu'),
  clearKicker: $('clear-kicker'), clearTitle: $('clear-title'), clearTime: $('clear-time'), clearPar: $('clear-par'),
  clearBest: $('clear-best'), clearNote: $('clear-note'), next: $('btn-next'), replay: $('btn-replay'), clearSelect: $('btn-clear-select'),
  overDistance: $('over-distance'), overBest: $('over-best'), overNote: $('over-note'),
  endlessRetry: $('btn-endless-retry'), overSelect: $('btn-over-select'), overMenu: $('btn-over-menu'),
  hudPause: $('btn-pause'), hudRestart: $('btn-restart'), hudMute: $('btn-mute'), sr: $('sr-live')
};

// ---------- save data ----------

function loadSave() {
  const base = { best: {}, endlessBest: 0, muted: false };
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return base;
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') {
      base.best = data.best && typeof data.best === 'object' ? data.best : {};
      base.endlessBest = Number.isFinite(data.endlessBest) ? data.endlessBest : 0;
      base.muted = !!data.muted;
    }
  } catch (err) { /* storage can be blocked; keep defaults */ }
  return base;
}

function writeSave() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(G.save)); } catch (err) { /* ignore */ }
}

const isLevelUnlocked = (id) => id === 1 || G.save.best[id - 1] != null || G.save.best[id] != null;
const isEndlessUnlocked = () => G.save.best[ENDLESS_UNLOCK_LEVEL] != null;

function highestUnlocked() {
  let top = 1;
  for (let i = 1; i <= LEVEL_COUNT; i++) if (isLevelUnlocked(i)) top = i;
  return top;
}

// ---------- game state ----------

const sfx = new Sfx();
const G = {
  screen: 'menu',        // menu | select | play | pause | clear | endless | endlessOver | cover
  pausedFrom: 'play',
  cover: false,
  levelIndex: 0,
  sim: null,             // level run
  endless: null,         // endless run
  save: loadSave(),
  input: { held: false, source: 'mouse', cursor: { x: W * 0.5, y: H * 0.5 }, pointerId: null },
  now: 0,
  attractSeed: 1
};

function announce(text) {
  if (!el.sr) return;
  el.sr.textContent = '';
  // A tiny delay makes screen readers announce repeated messages.
  setTimeout(() => { el.sr.textContent = text; }, 30);
}

// ---------- level run ----------

function makeLevelSim(index) {
  const level = LEVELS[index];
  const probe = makeProbe(level.start.x, level.start.y, level.start.vx, level.start.vy);
  return {
    kind: 'level',
    levelIndex: index,
    level,
    probe,
    time: 0,
    state: 'run',          // run | dead | clear
    deadT: 0,
    deadCause: '',
    clearT: 0,
    tetherAge: 0,
    trail: [{ x: probe.x, y: probe.y }],
    particles: [],
    shake: 0,
    burst: 0
  };
}

function restartLevel() {
  if (!G.sim) return;
  G.sim = makeLevelSim(G.sim.levelIndex);
  resetInput();
  G.screen = 'play';
  syncScreens();
  announce(levelIntro(G.sim.level));
}

function levelIntro(level) {
  return `Level ${level.id}, ${level.name}. Par ${level.par.toFixed(1)} seconds.`;
}

function spawnBurst(particles, x, y, count, colors, speedMax, lifeMax = 0.6, size = 3) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * TAU;
    const s = speedMax * (0.2 + Math.random() * 0.8);
    particles.push({
      x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      life: lifeMax * (0.5 + Math.random() * 0.5), max: lifeMax,
      size: size * (0.5 + Math.random() * 0.8),
      color: colors[Math.floor(Math.random() * colors.length)]
    });
  }
}

function updateParticles(list, dt) {
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i];
    p.life -= dt;
    if (p.life <= 0) { list.splice(i, 1); continue; }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.975;
    p.vy *= 0.975;
  }
}

function chooseAnchor(anchors, probe, input, camX) {
  if (input.source === 'mouse') {
    const cx = input.cursor.x + camX;
    const cy = input.cursor.y;
    const i = nearestAnchorToPoint(anchors, cx, cy);
    if (i < 0) return -1;
    const d = Math.hypot(probe.x - anchors[i].x, probe.y - anchors[i].y);
    return d >= MIN_ROPE && d <= MAX_ROPE ? i : -1;
  }
  // Keyboard and touch: nearest anchor to the probe, inside rope range.
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i < anchors.length; i++) {
    const d = Math.hypot(probe.x - anchors[i].x, probe.y - anchors[i].y);
    if (d >= MIN_ROPE && d <= MAX_ROPE && d < bd) { bd = d; best = i; }
  }
  return best;
}

function hintAnchor(anchors, probe, input, camX) {
  if (probe.anchor >= 0) return probe.anchor;
  if (input.source === 'mouse') {
    return nearestAnchorToPoint(anchors, input.cursor.x + camX, input.cursor.y);
  }
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i < anchors.length; i++) {
    const d = Math.hypot(probe.x - anchors[i].x, probe.y - anchors[i].y);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

function applyTetherInput(sim, anchors, input, camX) {
  const probe = sim.probe;
  if (input.held) {
    if (probe.anchor < 0) {
      const idx = chooseAnchor(anchors, probe, input, camX);
      if (idx >= 0 && tryAttach(probe, anchors, idx)) {
        sim.tetherAge = 0;
        sfx.fire();
        sfx.unlock();
      }
    }
  } else if (probe.anchor >= 0) {
    detach(probe);
    sfx.release();
  }
}

function killLevel(sim, x, y, cause) {
  sim.state = 'dead';
  sim.deadT = 0;
  sim.deadCause = cause;
  sim.shake = 1;
  const colors = cause === 'hazard' ? [COL.coral, COL.coralLight, COL.white, COL.coralDeep] : [COL.cyan, COL.white, COL.cyanSoft];
  spawnBurst(sim.particles, x ?? sim.probe.x, y ?? sim.probe.y, 34, colors, 420, 0.8, 3.4);
  detach(sim.probe);
  sfx.death();
  announce(cause === 'hazard' ? 'Hit a hazard. Restarting.' : 'Lost in space. Restarting.');
}

function stepLevel(sim, dt) {
  if (sim.state === 'dead') {
    sim.deadT += dt;
    sim.shake = Math.max(0, 0.9 - sim.deadT * 3);
    updateParticles(sim.particles, dt);
    if (sim.deadT >= 0.7) {
      if (G.sim === sim) restartLevel();
    }
    return;
  }
  if (sim.state === 'clear') {
    sim.clearT += dt;
    sim.burst = Math.max(0, sim.burst - dt * 1.6);
    sim.trail = []; // keep the probe still on screen after the clear
    sim.probe.x += sim.probe.vx * 0.12 * dt;
    sim.probe.y += sim.probe.vy * 0.12 * dt;
    updateParticles(sim.particles, dt);
    return;
  }

  const level = sim.level;
  applyTetherInput(sim, level.anchors, G.input, 0);
  stepProbe(sim.probe, level.anchors, dt);
  sim.time += dt;
  if (sim.probe.anchor >= 0) sim.tetherAge += dt;
  sim.shake = Math.max(0, sim.shake - dt * 3);

  const last = sim.trail[sim.trail.length - 1];
  if (!last || Math.hypot(sim.probe.x - last.x, sim.probe.y - last.y) > 2.5) {
    sim.trail.push({ x: sim.probe.x, y: sim.probe.y });
    if (sim.trail.length > 68) sim.trail.shift();
  }

  // Hazards first so a gate touch never hides a hit.
  if (hitsHazard(sim.probe, level.hazards, sim.time)) { killLevel(sim, sim.probe.x, sim.probe.y, 'hazard'); return; }
  if (outOfField(sim.probe)) { killLevel(sim, sim.probe.x, sim.probe.y, 'drift'); return; }

  if (atGate(sim.probe, level.gate)) {
    clearLevel(sim);
  }
}

function clearLevel(sim) {
  sim.state = 'clear';
  sim.burst = 1;
  detach(sim.probe);
  const timeMs = Math.round(sim.time * 1000);
  const level = sim.level;
  const prevBest = G.save.best[level.id];
  const wasEndlessLocked = !isEndlessUnlocked();
  const newBest = prevBest == null || timeMs < prevBest;
  if (newBest) G.save.best[level.id] = timeMs;
  writeSave();

  const best = G.save.best[level.id];
  const unlockedEndless = wasEndlessLocked && isEndlessUnlocked();

  el.clearKicker.textContent = `Level ${level.id} clear`;
  el.clearTitle.textContent = level.name;
  el.clearTime.textContent = `${(timeMs / 1000).toFixed(2)} s`;
  el.clearPar.textContent = `${level.par.toFixed(1)} s`;
  el.clearBest.textContent = `${(best / 1000).toFixed(2)} s`;
  let note = '';
  if (newBest) note = prevBest == null ? 'First clear time saved.' : 'New best time!';
  if (unlockedEndless) note = `${note ? note + ' ' : ''}Endless mode unlocked.`;
  el.clearNote.textContent = note;
  el.clearNote.hidden = !note;

  const isLast = sim.levelIndex >= LEVEL_COUNT - 1;
  el.next.textContent = isLast ? 'Endless Mode' : 'Next Level';

  spawnBurst(sim.particles, level.gate.x, level.gate.y, 46, [COL.cyan, COL.white, COL.cyanSoft], 360, 1.0, 3.2);
  sfx.gate();
  if (unlockedEndless) sfx.unlockJingle();

  G.screen = 'clear';
  resetInput();
  syncScreens();
  el.next.focus({ preventScroll: true });
  announce(`Level clear. Time ${(timeMs / 1000).toFixed(2)} seconds. Par ${level.par.toFixed(1)} seconds.${newBest ? ' New best time.' : ''}${unlockedEndless ? ' Endless mode unlocked.' : ''}`);
}

// ---------- endless run ----------

function generateEndless(sim, untilX) {
  const R = sim.rand;
  while (sim.nextAnchorX < untilX) {
    let y;
    if (sim.count === 0) y = H / 2 + (R() * 2 - 1) * 130;
    else y = clamp(sim.prevY + (R() * 2 - 1) * 220, 170, H - 170);
    const ax = Math.round(sim.nextAnchorX);
    const ay = Math.round(y);
    const prev = sim.anchors.length ? sim.anchors[sim.anchors.length - 1] : null;
    if (prev && R() < 0.55) {
      const mx = (prev.x + ax) / 2;
      const my = (prev.y + ay) / 2;
      const dx = ax - prev.x;
      const dy = ay - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      const side = R() < 0.5 ? 1 : -1;
      const off = 125 + R() * 85;
      const hx = Math.round(mx + (-dy / len) * off * side);
      const hy = Math.round(my + (dx / len) * off * side);
      if (hy > 130 && hy < H - 130) {
        const r = Math.round(24 + R() * 8);
        const clear = sim.hazards.every((h) => Math.hypot(h.x - hx, h.y - hy) > 230)
          && Math.hypot(hx - prev.x, hy - prev.y) > 155
          && Math.hypot(hx - ax, hy - ay) > 155;
        if (clear) sim.hazards.push({ x: hx, y: hy, r });
      }
    }
    sim.anchors.push({ x: ax, y: ay });
    sim.prevY = ay;
    sim.count++;
    sim.nextAnchorX = ax + 340 + R() * 210;
  }
}

function makeEndless(fixedSeed) {
  const seed = fixedSeed != null
    ? (Number(fixedSeed) >>> 0)
    : ((Date.now() & 0xffffffff) ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
  const startX = 260;
  const speed = 420;
  const probe = makeProbe(startX, H / 2, speed, 0);
  const sim = {
    kind: 'endless',
    probe,
    time: 0,
    camX: 0,
    anchors: [],
    hazards: [],
    trail: [{ x: probe.x, y: probe.y }],
    particles: [],
    state: 'run',       // run | dead
    deadT: 0,
    deadCause: '',
    maxX: startX,
    startX,
    prevY: H / 2,
    nextAnchorX: startX + 430,
    count: 0,
    rand: mulberry32(seed),
    shake: 0,
    tetherAge: 0,
    finished: false
  };
  generateEndless(sim, startX + W + 800);
  return sim;
}

function endlessMeters(sim) {
  return Math.max(0, Math.floor((sim.maxX - sim.startX) / 10));
}

function killEndless(sim, cause) {
  sim.state = 'dead';
  sim.deadT = 0;
  sim.deadCause = cause;
  sim.shake = 1;
  const colors = cause === 'hazard' ? [COL.coral, COL.coralLight, COL.white, COL.coralDeep] : [COL.cyan, COL.white, COL.cyanSoft];
  spawnBurst(sim.particles, sim.probe.x, sim.probe.y, 36, colors, 430, 0.8, 3.4);
  detach(sim.probe);
  sfx.death();
  announce('Run over.');
}

function stepEndless(sim, dt) {
  if (sim.state === 'dead') {
    sim.deadT += dt;
    sim.shake = Math.max(0, 0.9 - sim.deadT * 3);
    updateParticles(sim.particles, dt);
    if (sim.deadT >= 0.7 && !sim.finished) finishEndless(sim);
    return;
  }

  const probe = sim.probe;
  applyTetherInput(sim, sim.anchors, G.input, sim.camX);
  stepProbe(probe, sim.anchors, dt);
  sim.time += dt;
  if (probe.anchor >= 0) sim.tetherAge += dt;
  sim.shake = Math.max(0, sim.shake - dt * 3);
  if (probe.x > sim.maxX) sim.maxX = probe.x;

  // Camera only moves forward.
  const target = Math.max(0, probe.x - 580);
  if (target > sim.camX) sim.camX += (target - sim.camX) * 0.09;
  generateEndless(sim, sim.camX + W + 700);

  // Drop what is far behind the camera.
  while (sim.anchors.length && sim.anchors[0].x < sim.camX - 320) {
    const gone = sim.anchors.shift();
    if (probe.anchor >= 0) probe.anchor -= 1;
    if (probe.anchor < 0) detach(probe);
    void gone;
  }
  while (sim.hazards.length && sim.hazards[0].x < sim.camX - 200) sim.hazards.shift();

  const last = sim.trail[sim.trail.length - 1];
  if (!last || Math.hypot(probe.x - last.x, probe.y - last.y) > 2.5) {
    sim.trail.push({ x: probe.x, y: probe.y });
    if (sim.trail.length > 68) sim.trail.shift();
  }

  if (hitsHazard(probe, sim.hazards, 0)) { killEndless(sim, 'hazard'); return; }
  if (probe.y < 0 || probe.y > H || probe.x < sim.camX - 14) { killEndless(sim, 'drift'); return; }
}

function finishEndless(sim) {
  sim.finished = true;
  const meters = endlessMeters(sim);
  const prev = G.save.endlessBest || 0;
  const isBest = meters > prev;
  if (isBest) { G.save.endlessBest = meters; writeSave(); }
  el.overDistance.textContent = `${meters} m`;
  el.overBest.textContent = `${Math.max(prev, meters)} m`;
  el.overNote.textContent = isBest ? 'New best distance!' : '';
  el.overNote.hidden = !isBest;
  G.screen = 'endlessOver';
  resetInput();
  syncScreens();
  el.endlessRetry.focus({ preventScroll: true });
  announce(`Endless run over. Distance ${meters} metres.${isBest ? ' New best distance.' : ''}`);
  sfx.ui();
}

// ---------- screens ----------

function resetInput() {
  G.input.held = false;
  G.input.pointerId = null;
}

function syncScreens() {
  const s = G.screen;
  el.screens.menu.hidden = s !== 'menu';
  el.screens.select.hidden = s !== 'select';
  el.screens.pause.hidden = s !== 'pause';
  el.screens.clear.hidden = s !== 'clear';
  el.screens.endlessOver.hidden = s !== 'endlessOver';
  hud.hidden = !(s === 'play' || s === 'pause' || s === 'clear' || s === 'endless' || s === 'endlessOver');
  document.body.dataset.screen = s;
}

function refreshMenu() {
  const top = highestUnlocked();
  el.play.textContent = top > 1 ? `Play · Level ${top}` : 'Play';
  if (isEndlessUnlocked()) {
    el.endlessBtn.disabled = false;
    const best = G.save.endlessBest || 0;
    el.endlessBtn.textContent = best > 0 ? `Endless · Best ${best} m` : 'Endless';
    el.menuNote.hidden = true;
  } else {
    el.endlessBtn.disabled = true;
    el.endlessBtn.textContent = 'Endless (locked)';
    el.menuNote.hidden = false;
  }
  updateMuteButton();
}

function buildLevelGrid() {
  el.grid.textContent = '';
  for (const level of LEVELS) {
    const unlocked = isLevelUnlocked(level.id);
    const best = G.save.best[level.id];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tile';
    btn.dataset.level = String(level.id);
    btn.disabled = !unlocked;
    const num = document.createElement('span');
    num.className = 'tile-num';
    num.textContent = pad2(level.id);
    const name = document.createElement('span');
    name.className = 'tile-name';
    name.textContent = level.name;
    const bestEl = document.createElement('span');
    bestEl.className = 'tile-best';
    bestEl.textContent = !unlocked ? 'Locked' : best != null ? `Best ${fmtMs(best)}` : 'Not cleared';
    btn.append(num, name, bestEl);
    btn.setAttribute('aria-label', unlocked
      ? `Level ${level.id}, ${level.name}. Par ${level.par.toFixed(1)} seconds.${best != null ? ` Best ${(best / 1000).toFixed(2)} seconds.` : ' Not cleared yet.'}`
      : `Level ${level.id}, ${level.name}. Locked.`);
    el.grid.appendChild(btn);
  }
  const endlessOk = isEndlessUnlocked();
  const best = G.save.endlessBest || 0;
  el.endlessSelect.disabled = !endlessOk;
  el.endlessSelect.innerHTML = '';
  const k = document.createElement('span');
  k.className = 'tile-num';
  k.textContent = 'ENDLESS';
  const n = document.createElement('span');
  n.className = 'tile-name';
  n.textContent = 'Open Space · one life';
  const b = document.createElement('span');
  b.className = 'tile-best';
  b.textContent = !endlessOk ? 'Clear level 10 to unlock' : best > 0 ? `Best ${best} m` : 'Not flown yet';
  el.endlessSelect.append(k, n, b);
  el.endlessSelect.setAttribute('aria-label', endlessOk
    ? `Endless mode. Anchors appear ahead as you fly. One life.${best > 0 ? ` Best ${best} metres.` : ''}`
    : 'Endless mode. Locked. Clear level 10 to unlock.');
}

function updateMuteButton() {
  const muted = G.save.muted;
  el.hudMute.textContent = muted ? 'Sound: off' : 'Sound: on';
  el.hudMute.setAttribute('aria-pressed', muted ? 'true' : 'false');
  el.hudMute.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
}

function toggleMute() {
  G.save.muted = !G.save.muted;
  sfx.setMuted(G.save.muted);
  writeSave();
  updateMuteButton();
  if (!G.save.muted) { sfx.unlock(); sfx.ui(); }
  announce(G.save.muted ? 'Sound muted.' : 'Sound on.');
}

function goMenu() {
  G.screen = 'menu';
  G.sim = null;
  G.endless = null;
  resetInput();
  refreshMenu();
  syncScreens();
  announce('Main menu.');
}

function openSelect() {
  G.screen = 'select';
  G.sim = null;
  G.endless = null;
  resetInput();
  buildLevelGrid();
  syncScreens();
  el.selectTitle.focus({ preventScroll: true });
  announce('Level select.');
}

function startLevel(index, force = false) {
  const i = clamp(index, 0, LEVEL_COUNT - 1);
  const level = LEVELS[i];
  if (!force && !isLevelUnlocked(level.id)) return;
  G.levelIndex = i;
  G.sim = makeLevelSim(i);
  G.endless = null;
  resetInput();
  G.screen = 'play';
  sfx.unlock();
  sfx.ui();
  syncScreens();
  announce(levelIntro(level));
}

function startEndless(force = false, fixedSeed) {
  if (!force && !isEndlessUnlocked()) return;
  G.endless = makeEndless(fixedSeed);
  G.sim = null;
  resetInput();
  G.screen = 'endless';
  sfx.unlock();
  sfx.ui();
  syncScreens();
  announce('Endless mode. One life. Hold to tether and fly as far as you can.');
}

function pauseGame() {
  if (G.screen !== 'play' && G.screen !== 'endless') return;
  G.pausedFrom = G.screen;
  G.screen = 'pause';
  resetInput();
  if (G.pausedFrom === 'endless') {
    el.pauseSub.textContent = `Endless · ${endlessMeters(G.endless)} m`;
  } else if (G.sim) {
    el.pauseSub.textContent = `Level ${G.sim.level.id} · ${G.sim.level.name}`;
  }
  syncScreens();
  el.resume.focus({ preventScroll: true });
  announce('Paused.');
}

function resumeGame() {
  if (G.screen !== 'pause') return;
  G.screen = G.pausedFrom;
  resetInput();
  syncScreens();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  announce('Resumed.');
}

function nextFromClear() {
  if (G.screen !== 'clear' || !G.sim) return;
  const next = G.sim.levelIndex + 1;
  if (next < LEVEL_COUNT) startLevel(next, true);
  else startEndless(true);
}

// ---------- input ----------

function updateCursorFromEvent(e) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  if (G.cover) {
    G.input.cursor.x = (e.clientX - rect.left) / rect.width * COVER_W;
    G.input.cursor.y = (e.clientY - rect.top) / rect.height * COVER_H;
    return;
  }
  G.input.cursor.x = (e.clientX - rect.left) / rect.width * W;
  G.input.cursor.y = (e.clientY - rect.top) / rect.height * H;
}

function isPlaying() { return G.screen === 'play' || G.screen === 'endless'; }

canvas.addEventListener('pointerdown', (e) => {
  if (G.cover) return;
  sfx.unlock();
  if (!isPlaying()) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  G.input.held = true;
  G.input.source = e.pointerType === 'touch' ? 'touch' : 'mouse';
  G.input.pointerId = e.pointerId;
  updateCursorFromEvent(e);
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
});

window.addEventListener('pointermove', (e) => {
  if (G.cover) return;
  if (e.pointerType === 'mouse' || G.input.pointerId === e.pointerId) updateCursorFromEvent(e);
});

function releasePointer(e) {
  if (G.input.pointerId !== null && e.pointerId === G.input.pointerId) {
    G.input.held = false;
    G.input.pointerId = null;
  }
}
window.addEventListener('pointerup', releasePointer);
window.addEventListener('pointercancel', releasePointer);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('keydown', (e) => {
  if (G.cover) return;
  const code = e.code;
  if (code === 'Space' || code === 'ArrowLeft') {
    if (isPlaying()) {
      e.preventDefault();
      if (!e.repeat) {
        sfx.unlock();
        G.input.held = true;
        G.input.source = 'key';
      }
    }
    return;
  }
  if (code === 'KeyR' && !e.repeat) {
    if (G.screen === 'play' || G.screen === 'pause' || G.screen === 'clear') {
      if (G.sim) {
        e.preventDefault();
        sfx.unlock();
        restartLevel();
      }
    } else if (G.screen === 'endless' || G.screen === 'endlessOver') {
      e.preventDefault();
      startEndless(true);
    }
    return;
  }
  if (code === 'KeyP' || code === 'Escape') {
    if (G.screen === 'play' || G.screen === 'endless') { e.preventDefault(); pauseGame(); }
    else if (G.screen === 'pause') { e.preventDefault(); resumeGame(); }
    else if (code === 'Escape' && G.screen === 'select') { e.preventDefault(); goMenu(); }
    return;
  }
  if (code === 'KeyM' && !e.repeat) {
    if (G.screen !== 'menu' || true) toggleMute();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' || e.code === 'ArrowLeft') {
    if (G.input.source === 'key') {
      if (isPlaying()) e.preventDefault();
      G.input.held = false;
    }
  }
});

window.addEventListener('blur', () => {
  G.input.held = false;
  G.input.pointerId = null;
  // Losing focus (another window, an alt-tab) pauses a run so the probe is not lost.
  if (isPlaying()) pauseGame();
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && isPlaying()) pauseGame();
});

// ---------- button wiring ----------

function on(id, fn) {
  const node = $(id);
  if (node) node.addEventListener('click', (e) => {
    sfx.unlock();
    fn(e);
    if (e.currentTarget && e.currentTarget.blur) e.currentTarget.blur();
  });
}

on('btn-play', () => startLevel(highestUnlocked() - 1));
on('btn-select', () => { sfx.ui(); openSelect(); });
on('btn-endless', () => { if (isEndlessUnlocked()) startEndless(); });
on('btn-endless-select', () => { if (isEndlessUnlocked()) startEndless(); });
on('btn-select-back', () => { sfx.ui(); goMenu(); });
on('btn-resume', () => resumeGame());
on('btn-pause-restart', () => { sfx.ui(); if (G.pausedFrom === 'endless' || G.screen === 'endless') startEndless(true); else restartLevel(); });
on('btn-pause-select', () => { sfx.ui(); openSelect(); });
on('btn-pause-menu', () => { sfx.ui(); goMenu(); });
on('btn-next', () => { sfx.ui(); nextFromClear(); });
on('btn-replay', () => { sfx.ui(); restartLevel(); });
on('btn-clear-select', () => { sfx.ui(); openSelect(); });
on('btn-endless-retry', () => { sfx.ui(); startEndless(true); });
on('btn-over-select', () => { sfx.ui(); openSelect(); });
on('btn-over-menu', () => { sfx.ui(); goMenu(); });
on('btn-pause', () => pauseGame());
on('btn-restart', () => { if (G.screen === 'endless') startEndless(true); else restartLevel(); });
on('btn-mute', () => toggleMute());

el.grid.addEventListener('click', (e) => {
  const btn = e.target.closest('button.tile');
  if (!btn || btn.disabled) return;
  sfx.ui();
  startLevel(Number(btn.dataset.level) - 1);
});

// ---------- rendering ----------

const canvasSize = { cssW: W, cssH: H, scaleX: 1, scaleY: 1 };
let bgLayer = null;

const STARS = (() => {
  const r = mulberry32(20261224);
  const list = [];
  for (let i = 0; i < 150; i++) {
    const tint = r();
    list.push({
      x: r() * W, y: r() * H,
      r: 0.5 + r() * 1.6,
      a: 0.25 + r() * 0.65,
      tw: 0.6 + r() * 2.2,
      ph: r() * TAU,
      depth: 0.25 + r() * 0.75,
      drift: 1.5 + r() * 5,
      c: tint < 0.62 ? '#dff4ff' : tint < 0.86 ? COL.cyanSoft : '#8fb6ff'
    });
  }
  return list;
})();

function buildStaticBackground() {
  const bg = document.createElement('canvas');
  bg.width = W;
  bg.height = H;
  const c = bg.getContext('2d');
  const grad = c.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, COL.bg0);
  grad.addColorStop(0.55, '#071029');
  grad.addColorStop(1, '#0c1a44');
  c.fillStyle = grad;
  c.fillRect(0, 0, W, H);

  // Soft nebula clouds.
  const clouds = [
    [300, 760, 620, 'rgba(64, 120, 255, 0.16)'],
    [1250, 180, 560, 'rgba(70, 210, 245, 0.11)'],
    [820, 520, 520, 'rgba(50, 80, 200, 0.1)'],
    [1420, 820, 420, 'rgba(255, 90, 78, 0.05)']
  ];
  for (const [x, y, rad, col] of clouds) {
    const g = c.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    c.fillStyle = g;
    c.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }

  // Faint survey grid.
  c.strokeStyle = 'rgba(110, 160, 240, 0.045)';
  c.lineWidth = 1;
  c.beginPath();
  for (let x = 100; x < W; x += 100) { c.moveTo(x + 0.5, 0); c.lineTo(x + 0.5, H); }
  for (let y = 100; y < H; y += 100) { c.moveTo(0, y + 0.5); c.lineTo(W, y + 0.5); }
  c.stroke();
  return bg;
}

function drawSpace(c, t, camX = 0) {
  if (!bgLayer) bgLayer = buildStaticBackground();
  c.drawImage(bgLayer, 0, 0, W, H);
  for (const s of STARS) {
    const ox = (((s.x - camX * s.depth * 0.35 - t * s.drift) % W) + W) % W;
    const oy = (((s.y - camX * s.depth * 0.04) % H) + H) % H;
    const tw = 0.6 + 0.4 * Math.sin(t * s.tw + s.ph);
    c.globalAlpha = s.a * tw;
    c.fillStyle = s.c;
    c.beginPath();
    c.arc(ox, oy, s.r, 0, TAU);
    c.fill();
  }
  c.globalAlpha = 1;
}

function drawTrail(c, trail) {
  const n = trail.length;
  if (n < 2) return;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const buckets = 10;
  for (let b = 0; b < buckets; b++) {
    const i0 = Math.floor((n * b) / buckets);
    const i1 = Math.floor((n * (b + 1)) / buckets);
    if (i1 <= i0) continue;
    const k = (b + 1) / buckets;
    c.strokeStyle = `rgba(103, 232, 249, ${(0.04 + 0.44 * k * k).toFixed(3)})`;
    c.lineWidth = 1 + 4.6 * k;
    c.beginPath();
    c.moveTo(trail[i0].x, trail[i0].y);
    for (let i = i0 + 1; i < i1; i++) c.lineTo(trail[i].x, trail[i].y);
    if (i1 < n) c.lineTo(trail[i1].x, trail[i1].y);
    c.stroke();
  }
}

function drawAnchor(c, a, t, highlighted, attached, index) {
  const pulse = 0.5 + 0.5 * Math.sin(t * 2.1 + index * 1.7);
  const halo = c.createRadialGradient(a.x, a.y, 0, a.x, a.y, 54);
  halo.addColorStop(0, `rgba(103, 232, 249, ${(attached ? 0.34 : 0.18) + 0.08 * pulse})`);
  halo.addColorStop(1, 'rgba(103, 232, 249, 0)');
  c.fillStyle = halo;
  c.beginPath();
  c.arc(a.x, a.y, 54, 0, TAU);
  c.fill();

  c.save();
  c.translate(a.x, a.y);
  c.strokeStyle = attached ? 'rgba(165, 243, 252, 0.95)' : 'rgba(103, 232, 249, 0.55)';
  c.lineWidth = 2;
  c.setLineDash([5, 8]);
  c.lineDashOffset = -t * 22;
  c.beginPath();
  c.arc(0, 0, 27, 0, TAU);
  c.stroke();
  c.setLineDash([]);

  c.strokeStyle = attached ? COL.white : 'rgba(165, 243, 252, 0.9)';
  c.lineWidth = 2.4;
  c.beginPath();
  c.arc(0, 0, 14, 0, TAU);
  c.stroke();

  c.fillStyle = attached ? COL.white : COL.cyanSoft;
  c.beginPath();
  c.arc(0, 0, attached ? 5.5 : 4.5, 0, TAU);
  c.fill();

  if (highlighted) {
    c.strokeStyle = 'rgba(244, 249, 255, 0.85)';
    c.lineWidth = 2;
    c.setLineDash([3, 5]);
    c.lineDashOffset = t * 16;
    c.beginPath();
    c.arc(0, 0, 37 + pulse * 2, 0, TAU);
    c.stroke();
    c.setLineDash([]);
  }
  c.restore();
}

function drawAnchors(c, anchors, sim, t, hint) {
  for (let i = 0; i < anchors.length; i++) {
    drawAnchor(c, anchors[i], t, hint === i, sim.probe.anchor === i, i);
  }
}

function drawGate(c, gate, t, active) {
  const pulse = 0.5 + 0.5 * Math.sin(t * 3);
  const x = gate.x;
  const y = gate.y;
  const halo = c.createRadialGradient(x, y, 0, x, y, 105);
  halo.addColorStop(0, `rgba(103, 232, 249, ${0.16 + 0.07 * pulse})`);
  halo.addColorStop(1, 'rgba(103, 232, 249, 0)');
  c.fillStyle = halo;
  c.beginPath();
  c.arc(x, y, 105, 0, TAU);
  c.fill();

  c.save();
  c.translate(x, y);
  c.strokeStyle = 'rgba(165, 243, 252, 0.9)';
  c.lineWidth = 3;
  c.beginPath();
  c.arc(0, 0, GATE_R, 0, TAU);
  c.stroke();

  c.strokeStyle = 'rgba(244, 249, 255, 0.85)';
  c.lineWidth = 3;
  c.setLineDash([16, 12]);
  c.lineDashOffset = -t * 30;
  c.beginPath();
  c.arc(0, 0, GATE_R - 11, 0, TAU);
  c.stroke();
  c.setLineDash([]);

  // Four inward ticks.
  c.strokeStyle = 'rgba(103, 232, 249, 0.8)';
  c.lineWidth = 2;
  for (let i = 0; i < 4; i++) {
    const a = t * 0.8 + (i * Math.PI) / 2;
    c.beginPath();
    c.moveTo(Math.cos(a) * (GATE_R + 4), Math.sin(a) * (GATE_R + 4));
    c.lineTo(Math.cos(a) * (GATE_R + 14), Math.sin(a) * (GATE_R + 14));
    c.stroke();
  }

  const core = c.createRadialGradient(0, 0, 0, 0, 0, GATE_R - 16);
  core.addColorStop(0, `rgba(244, 249, 255, ${0.26 + 0.1 * pulse})`);
  core.addColorStop(0.6, 'rgba(103, 232, 249, 0.08)');
  core.addColorStop(1, 'rgba(103, 232, 249, 0)');
  c.fillStyle = core;
  c.beginPath();
  c.arc(0, 0, GATE_R - 16, 0, TAU);
  c.fill();
  c.restore();

  c.font = '700 15px ui-monospace, Menlo, Consolas, monospace';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = 'rgba(165, 243, 252, 0.85)';
  c.fillText('EXIT', x, y + GATE_R + 26);
}

function drawHazards(c, hazards, t) {
  for (let i = 0; i < hazards.length; i++) {
    const h = hazards[i];
    const p = hazardPos(h, t);
    const pulse = 0.5 + 0.5 * Math.sin(t * 4 + i * 1.9);

    if (h.drift) {
      c.strokeStyle = 'rgba(255, 90, 78, 0.18)';
      c.lineWidth = 2;
      c.setLineDash([4, 10]);
      c.beginPath();
      c.moveTo(h.x - (h.drift.x || 0), h.y - (h.drift.y || 0));
      c.lineTo(h.x + (h.drift.x || 0), h.y + (h.drift.y || 0));
      c.stroke();
      c.setLineDash([]);
    }

    const haloR = h.r * 2.3;
    const halo = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
    halo.addColorStop(0, `rgba(255, 90, 78, ${0.26 + 0.08 * pulse})`);
    halo.addColorStop(1, 'rgba(255, 90, 78, 0)');
    c.fillStyle = halo;
    c.beginPath();
    c.arc(p.x, p.y, haloR, 0, TAU);
    c.fill();

    c.save();
    c.translate(p.x, p.y);
    c.rotate(t * 0.7 + i);
    c.fillStyle = 'rgba(255, 90, 78, 0.85)';
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      const r0 = h.r + 4;
      const r1 = h.r + 11 + pulse * 3;
      c.beginPath();
      c.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      c.lineTo(Math.cos(a + 0.22) * r0, Math.sin(a + 0.22) * r0);
      c.lineTo(Math.cos(a + 0.11) * r1, Math.sin(a + 0.11) * r1);
      c.closePath();
      c.fill();
    }
    c.restore();

    const body = c.createRadialGradient(p.x - h.r * 0.32, p.y - h.r * 0.32, h.r * 0.1, p.x, p.y, h.r);
    body.addColorStop(0, COL.coralLight);
    body.addColorStop(0.45, COL.coral);
    body.addColorStop(1, COL.coralDeep);
    c.fillStyle = body;
    c.beginPath();
    c.arc(p.x, p.y, h.r, 0, TAU);
    c.fill();

    c.strokeStyle = 'rgba(255, 240, 235, 0.35)';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(p.x, p.y, h.r - 1, 0, TAU);
    c.stroke();

    c.fillStyle = `rgba(255, 240, 235, ${0.35 + 0.3 * pulse})`;
    c.beginPath();
    c.arc(p.x, p.y, h.r * 0.22, 0, TAU);
    c.fill();
  }
}

function drawProbe(c, probe, attached = false) {
  const halo = c.createRadialGradient(probe.x, probe.y, 0, probe.x, probe.y, 34);
  halo.addColorStop(0, 'rgba(103, 232, 249, 0.5)');
  halo.addColorStop(1, 'rgba(103, 232, 249, 0)');
  c.fillStyle = halo;
  c.beginPath();
  c.arc(probe.x, probe.y, 34, 0, TAU);
  c.fill();

  c.fillStyle = COL.white;
  c.beginPath();
  c.arc(probe.x, probe.y, 8.5, 0, TAU);
  c.fill();

  c.strokeStyle = COL.cyan;
  c.lineWidth = 2.4;
  c.beginPath();
  c.arc(probe.x, probe.y, attached ? 13 : 11.5, 0, TAU);
  c.stroke();

  c.fillStyle = 'rgba(103, 232, 249, 0.9)';
  c.beginPath();
  c.arc(probe.x, probe.y, 3.2, 0, TAU);
  c.fill();
}

function drawTether(c, probe, anchor, tetherAge, t) {
  if (probe.anchor < 0) return;
  const a = anchor;
  const x1 = probe.x;
  const y1 = probe.y;
  c.lineCap = 'round';
  c.strokeStyle = 'rgba(103, 232, 249, 0.2)';
  c.lineWidth = 10;
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(a.x, a.y);
  c.stroke();

  const line = c.createLinearGradient(x1, y1, a.x, a.y);
  line.addColorStop(0, 'rgba(244, 249, 255, 0.95)');
  line.addColorStop(0.5, 'rgba(103, 232, 249, 0.9)');
  line.addColorStop(1, 'rgba(165, 243, 252, 0.75)');
  c.strokeStyle = line;
  c.lineWidth = 2.6;
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(a.x, a.y);
  c.stroke();

  if (tetherAge < 0.16) {
    const k = 1 - tetherAge / 0.16;
    c.strokeStyle = `rgba(244, 249, 255, ${(k * 0.7).toFixed(3)})`;
    c.lineWidth = 6;
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(a.x, a.y);
    c.stroke();

    c.strokeStyle = `rgba(103, 232, 249, ${(k * 0.7).toFixed(3)})`;
    c.lineWidth = 2;
    c.beginPath();
    c.arc(a.x, a.y, 16 + (1 - k) * 26, 0, TAU);
    c.stroke();
  }

  // Pulses running along the rope.
  const dx = a.x - x1;
  const dy = a.y - y1;
  for (let k = 0; k < 2; k++) {
    const f = (t * 1.35 + k * 0.5) % 1;
    c.fillStyle = 'rgba(244, 249, 255, 0.75)';
    c.beginPath();
    c.arc(x1 + dx * f, y1 + dy * f, 2.4, 0, TAU);
    c.fill();
  }
}

function drawParticles(c, list) {
  for (const p of list) {
    const k = clamp(p.life / p.max, 0, 1);
    c.globalAlpha = k * k;
    c.fillStyle = p.color;
    c.beginPath();
    c.arc(p.x, p.y, p.size * (0.4 + k * 0.6), 0, TAU);
    c.fill();
  }
  c.globalAlpha = 1;
}

function drawFieldFrame(c, probe, t) {
  c.strokeStyle = 'rgba(103, 232, 249, 0.22)';
  c.lineWidth = 2;
  c.strokeRect(1, 1, W - 2, H - 2);

  // Edge warning glow when the probe gets close to the field edge.
  const margin = 110;
  const nearL = clamp(1 - probe.x / margin, 0, 1);
  const nearR = clamp(1 - (W - probe.x) / margin, 0, 1);
  const nearT = clamp(1 - probe.y / margin, 0, 1);
  const nearB = clamp(1 - (H - probe.y) / margin, 0, 1);
  const edges = [
    [nearL, 0, 0, 18, H, 'x'], [nearR, W, 0, W - 18, H, 'x'],
    [nearT, 0, 0, W, 18, 'y'], [nearB, 0, H, W, H - 18, 'y']
  ];
  for (const [k, x0, y0, x1, y1, dir] of edges) {
    if (k <= 0.02) continue;
    const g = dir === 'x'
      ? c.createLinearGradient(x0, 0, x1, 0)
      : c.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, `rgba(255, 90, 78, ${(k * 0.5).toFixed(3)})`);
    g.addColorStop(1, 'rgba(255, 90, 78, 0)');
    c.fillStyle = g;
    c.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
  }
}

function renderLevel(c, sim, t) {
  drawSpace(c, t, 0);
  c.save();
  if (sim.shake > 0.01) {
    c.translate((Math.random() - 0.5) * sim.shake * 16, (Math.random() - 0.5) * sim.shake * 16);
  }
  drawFieldFrame(c, sim.probe, t);
  drawGate(c, sim.level.gate, t, sim.state === 'clear');
  drawHazards(c, sim.level.hazards, sim.time);
  const hint = G.screen === 'play' ? hintAnchor(sim.level.anchors, sim.probe, G.input, 0) : -2;
  if (sim.state === 'dead') c.globalAlpha = 0.35;
  drawAnchors(c, sim.level.anchors, sim, t, hint);
  drawTrail(c, sim.trail);
  if (sim.probe.anchor >= 0) drawTether(c, sim.probe, sim.level.anchors[sim.probe.anchor], sim.tetherAge, t);
  if (sim.state !== 'dead') drawProbe(c, sim.probe, sim.probe.anchor >= 0);
  c.globalAlpha = 1;
  drawParticles(c, sim.particles);
  c.restore();
}

function renderEndless(c, sim, t) {
  drawSpace(c, t, sim.camX);
  c.save();
  if (sim.shake > 0.01) {
    c.translate((Math.random() - 0.5) * sim.shake * 16, (Math.random() - 0.5) * sim.shake * 16);
  }

  // Lethal top and bottom bounds.
  c.strokeStyle = 'rgba(255, 90, 78, 0.55)';
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(0, 1.5);
  c.lineTo(W, 1.5);
  c.moveTo(0, H - 1.5);
  c.lineTo(W, H - 1.5);
  c.stroke();
  const topGlow = c.createLinearGradient(0, 0, 0, 60);
  topGlow.addColorStop(0, 'rgba(255, 90, 78, 0.22)');
  topGlow.addColorStop(1, 'rgba(255, 90, 78, 0)');
  c.fillStyle = topGlow;
  c.fillRect(0, 0, W, 60);
  const botGlow = c.createLinearGradient(0, H, 0, H - 60);
  botGlow.addColorStop(0, 'rgba(255, 90, 78, 0.22)');
  botGlow.addColorStop(1, 'rgba(255, 90, 78, 0)');
  c.fillStyle = botGlow;
  c.fillRect(0, H - 60, W, 60);

  c.save();
  c.translate(-sim.camX, 0);

  // Start line marker.
  if (sim.startX > sim.camX - 100) {
    c.strokeStyle = 'rgba(103, 232, 249, 0.35)';
    c.lineWidth = 2;
    c.setLineDash([8, 10]);
    c.beginPath();
    c.moveTo(sim.startX - 60, 24);
    c.lineTo(sim.startX - 60, H - 24);
    c.stroke();
    c.setLineDash([]);
  }

  drawHazards(c, sim.hazards, 0);
  const hint = G.screen === 'endless' ? hintAnchor(sim.anchors, sim.probe, G.input, sim.camX) : -2;
  if (sim.state === 'dead') c.globalAlpha = 0.35;
  drawAnchors(c, sim.anchors, sim, t, hint);
  drawTrail(c, sim.trail);
  if (sim.probe.anchor >= 0) drawTether(c, sim.probe, sim.anchors[sim.probe.anchor], sim.tetherAge, t);
  if (sim.state !== 'dead') drawProbe(c, sim.probe, sim.probe.anchor >= 0);
  c.globalAlpha = 1;
  drawParticles(c, sim.particles);
  c.restore();
  c.restore();
}

function drawAttractBackdrop(c, t) {
  drawSpace(c, t, 0);
  const ghosts = [
    { x: 1080, y: 500 }, { x: 1390, y: 250 }, { x: 250, y: 240 }
  ];
  const fakeSim = { probe: { anchor: -1 } };
  drawAnchors(c, ghosts, fakeSim, t, -1);
  drawHazards(c, [{ x: 1220, y: 190, r: 34 }, { x: 760, y: 760, r: 28 }], t);
  drawGate(c, { x: 1420, y: 690 }, t, false);
  do {
    // One probe swinging around the first ghost anchor.
    const A = ghosts[0];
    const R = 240;
    const arc = [];
    for (let i = 0; i <= 46; i++) {
      const a = -2.45 + (i / 46) * 1.55;
      arc.push({ x: A.x + Math.cos(a) * R, y: A.y + Math.sin(a) * R });
    }
    drawTrail(c, arc);
    const end = arc[arc.length - 1];
    const line = c.createLinearGradient(end.x, end.y, A.x, A.y);
    line.addColorStop(0, 'rgba(244, 249, 255, 0.9)');
    line.addColorStop(1, 'rgba(103, 232, 249, 0.7)');
    c.strokeStyle = 'rgba(103, 232, 249, 0.2)';
    c.lineWidth = 9;
    c.beginPath(); c.moveTo(end.x, end.y); c.lineTo(A.x, A.y); c.stroke();
    c.strokeStyle = line;
    c.lineWidth = 2.6;
    c.beginPath(); c.moveTo(end.x, end.y); c.lineTo(A.x, A.y); c.stroke();
    drawProbe(c, { x: end.x, y: end.y }, true);
  } while (false);
}

// ---------- cover art (used only for the 630 x 500 cover screenshot) ----------

let coverLayer = null;

function buildCoverLayer() {
  const bg = document.createElement('canvas');
  bg.width = COVER_W;
  bg.height = COVER_H;
  const c = bg.getContext('2d');
  const grad = c.createLinearGradient(0, 0, 0, COVER_H);
  grad.addColorStop(0, '#030612');
  grad.addColorStop(0.5, '#071029');
  grad.addColorStop(1, '#0d1c48');
  c.fillStyle = grad;
  c.fillRect(0, 0, COVER_W, COVER_H);
  const clouds = [
    [240, 760, 620, 'rgba(64, 120, 255, 0.2)'],
    [1020, 360, 640, 'rgba(70, 210, 245, 0.13)'],
    [660, 900, 520, 'rgba(255, 90, 78, 0.07)']
  ];
  for (const [x, y, rad, col] of clouds) {
    const g = c.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    c.fillStyle = g;
    c.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  c.strokeStyle = 'rgba(110, 160, 240, 0.05)';
  c.lineWidth = 1;
  c.beginPath();
  for (let x = 70; x < COVER_W; x += 70) { c.moveTo(x + 0.5, 0); c.lineTo(x + 0.5, COVER_H); }
  for (let y = 70; y < COVER_H; y += 70) { c.moveTo(0, y + 0.5); c.lineTo(COVER_W, y + 0.5); }
  c.stroke();
  return bg;
}

function renderCover(c, t) {
  if (!coverLayer) coverLayer = buildCoverLayer();
  c.drawImage(coverLayer, 0, 0, COVER_W, COVER_H);

  const r = mulberry32(777);
  const stars = [];
  for (let i = 0; i < 120; i++) {
    stars.push({ x: r() * COVER_W, y: r() * COVER_H, rr: 0.6 + r() * 1.9, a: 0.25 + r() * 0.6, tw: 0.5 + r() * 2, ph: r() * TAU, c: r() < 0.7 ? '#dff4ff' : COL.cyanSoft });
  }
  for (const s of stars) {
    c.globalAlpha = s.a * (0.65 + 0.35 * Math.sin(t * s.tw + s.ph));
    c.fillStyle = s.c;
    c.beginPath();
    c.arc(s.x, s.y, s.rr, 0, TAU);
    c.fill();
  }
  c.globalAlpha = 1;

  // Title block.
  c.textBaseline = 'alphabetic';
  if ('letterSpacing' in c) c.letterSpacing = '5px';
  c.font = '800 104px ui-sans-serif, system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  const titleY = 176;
  const wTether = c.measureText('TETHER').width;
  const wField = c.measureText('FIELD').width;
  const titleX = COVER_W / 2 - (wTether + wField) / 2;
  c.textAlign = 'left';
  c.fillStyle = COL.white;
  c.fillText('TETHER', titleX, titleY);
  c.fillStyle = COL.cyan;
  c.fillText('FIELD', titleX + wTether, titleY);
  c.textAlign = 'center';
  if ('letterSpacing' in c) c.letterSpacing = '6px';
  c.font = '600 24px ui-monospace, Menlo, Consolas, monospace';
  c.fillStyle = 'rgba(165, 243, 252, 0.92)';
  c.fillText('SWING-PHYSICS ARCADE', COVER_W / 2 + 3, 230);
  if ('letterSpacing' in c) c.letterSpacing = '2px';
  c.font = '500 24px ui-sans-serif, system-ui, sans-serif';
  c.fillStyle = 'rgba(220, 234, 255, 0.82)';
  c.fillText('25 levels  ·  Endless mode  ·  one-button swings', COVER_W / 2, 270);
  if ('letterSpacing' in c) c.letterSpacing = '0px';

  // Art: probe swinging on a tether around an anchor, a gate, and hazards.
  const A = { x: 430, y: 690 };
  const R = 318;
  const arc = [];
  const a0 = -2.35;
  const a1 = -0.42;
  for (let i = 0; i <= 60; i++) {
    const a = a0 + ((a1 - a0) * i) / 60;
    arc.push({ x: A.x + Math.cos(a) * R, y: A.y + Math.sin(a) * R });
  }
  drawTrail(c, arc);
  const P = arc[arc.length - 1];
  c.strokeStyle = 'rgba(103, 232, 249, 0.22)';
  c.lineWidth = 12;
  c.lineCap = 'round';
  c.beginPath(); c.moveTo(P.x, P.y); c.lineTo(A.x, A.y); c.stroke();
  const line = c.createLinearGradient(P.x, P.y, A.x, A.y);
  line.addColorStop(0, 'rgba(244, 249, 255, 0.95)');
  line.addColorStop(1, 'rgba(103, 232, 249, 0.8)');
  c.strokeStyle = line;
  c.lineWidth = 4;
  c.beginPath(); c.moveTo(P.x, P.y); c.lineTo(A.x, A.y); c.stroke();

  // Second anchor with a short hop line from the probe toward the gate.
  drawAnchor(c, { x: 912, y: 392 }, t, true, false, 0);
  drawAnchor(c, A, t, false, true, 1);
  drawGate(c, { x: 1062, y: 702 }, t, false);
  drawHazards(c, [{ x: 700, y: 388, r: 42 }, { x: 1132, y: 372, r: 28 }], t);
  drawProbe(c, P, true);

  // Footer.
  if ('letterSpacing' in c) c.letterSpacing = '4px';
  c.font = '600 22px ui-monospace, Menlo, Consolas, monospace';
  c.fillStyle = 'rgba(142, 167, 207, 0.9)';
  c.fillText('HUDSON-DUKETTE.ITCH.IO', COVER_W / 2, COVER_H - 34);
  if ('letterSpacing' in c) c.letterSpacing = '0px';
}

// ---------- frame loop ----------

function updateHud() {
  if (G.screen === 'menu' || G.screen === 'select' || G.screen === 'cover') return;
  const endlessish = G.screen === 'endless' || G.screen === 'endlessOver' || (G.screen === 'pause' && G.pausedFrom === 'endless');
  if (endlessish && G.endless) {
    el.mode.textContent = 'ENDLESS';
    el.name.textContent = 'Open Space';
    el.time.textContent = `${endlessMeters(G.endless)} m`;
    el.sub.textContent = `BEST ${G.save.endlessBest || 0} m · ONE LIFE`;
    return;
  }
  if (G.sim) {
    const s = G.sim;
    el.mode.textContent = `LEVEL ${pad2(s.level.id)} / ${LEVEL_COUNT}`;
    el.name.textContent = s.level.name;
    el.time.textContent = s.time.toFixed(2);
    const best = G.save.best[s.level.id];
    el.sub.textContent = `PAR ${s.level.par.toFixed(1)}s · BEST ${best != null ? fmtMs(best) : '—'}`;
  }
}

let lastFrame = 0;
let accumulator = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const secs = now / 1000;
  const dt = lastFrame ? Math.min(0.1, secs - lastFrame) : 0;
  lastFrame = secs;
  G.now = secs;

  if (!G.cover) {
    if (isPlaying()) {
      accumulator += dt;
      let steps = 0;
      while (accumulator >= DT && steps < 5) {
        accumulator -= DT;
        steps++;
        if (G.screen === 'play' && G.sim) stepLevel(G.sim, DT);
        else if (G.screen === 'endless' && G.endless) stepEndless(G.endless, DT);
        if (!isPlaying()) { accumulator = 0; break; }
      }
      if (steps >= 5) accumulator = 0;
    } else {
      // Keep death / clear effects moving on overlay screens.
      if (G.sim && (G.sim.state === 'dead' || G.sim.state === 'clear') && G.screen !== 'select' && G.screen !== 'menu') {
        updateParticles(G.sim.particles, dt);
        if (G.sim.state === 'clear') G.sim.burst = Math.max(0, G.sim.burst - dt * 1.6);
      }
      if (G.endless && G.endless.state === 'dead' && G.screen === 'endlessOver') updateParticles(G.endless.particles, dt);
      accumulator = 0;
    }
    updateHud();
  }

  // Render.
  if (G.cover) {
    renderCover(ctx, secs);
  } else if (G.screen === 'menu' || G.screen === 'select') {
    drawAttractBackdrop(ctx, secs);
  } else if (G.screen === 'endless' || G.screen === 'endlessOver' || (G.screen === 'pause' && G.pausedFrom === 'endless')) {
    if (G.endless) renderEndless(ctx, G.endless, secs);
    else drawAttractBackdrop(ctx, secs);
  } else if (G.sim) {
    renderLevel(ctx, G.sim, secs);
  } else {
    drawAttractBackdrop(ctx, secs);
  }
}

function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (G.cover) {
    const cw = vw;
    const ch = vh;
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;
    canvas.width = Math.max(1, Math.round(cw * dpr));
    canvas.height = Math.max(1, Math.round(ch * dpr));
    ctx.setTransform(canvas.width / COVER_W, 0, 0, canvas.height / COVER_H, 0, 0);
    canvasSize.scaleX = canvas.width / COVER_W;
    canvasSize.scaleY = canvas.height / COVER_H;
    return;
  }
  const fit = Math.min(vw / W, vh / H);
  const cw = Math.max(1, Math.floor(W * fit));
  const ch = Math.max(1, Math.floor(H * fit));
  canvas.style.width = `${cw}px`;
  canvas.style.height = `${ch}px`;
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
  canvasSize.cssW = cw;
  canvasSize.cssH = ch;
  canvasSize.scaleX = canvas.width / W;
  canvasSize.scaleY = canvas.height / H;
}

// ---------- debug / test hooks ----------

function stateSnapshot() {
  const out = {
    screen: G.screen,
    saved: JSON.parse(JSON.stringify(G.save)),
    best: { ...G.save.best },
    endlessBest: G.save.endlessBest,
    unlockedEndless: isEndlessUnlocked(),
    maxUnlocked: highestUnlocked(),
    level: null,
    endless: null
  };
  if (G.sim) {
    const p = G.sim.probe;
    out.level = {
      id: G.sim.level.id, index: G.sim.levelIndex, name: G.sim.level.name, par: G.sim.level.par,
      state: G.sim.state, time: G.sim.time, deadCause: G.sim.deadCause,
      probe: { x: p.x, y: p.y, vx: p.vx, vy: p.vy, anchor: p.anchor, rope: p.rope, omega: p.omega, speed: Math.hypot(p.vx, p.vy) }
    };
  }
  if (G.endless) {
    const p = G.endless.probe;
    out.endless = {
      state: G.endless.state, time: G.endless.time, camX: G.endless.camX,
      meters: endlessMeters(G.endless), anchors: G.endless.anchors.length,
      probe: { x: p.x, y: p.y, vx: p.vx, vy: p.vy, anchor: p.anchor, rope: p.rope, omega: p.omega, speed: Math.hypot(p.vx, p.vy) }
    };
  }
  return out;
}

window.Tetherfield = {
  version: '1.1.0',
  W, H, LEVEL_COUNT,
  state: stateSnapshot,
  startLevel(id) { startLevel(Number(id) - 1, true); },
  startEndless(seed) { startEndless(true, seed); },
  clearSave() { G.save = { best: {}, endlessBest: 0, muted: G.save.muted }; writeSave(); },
  debugSetBest(id, ms) { G.save.best[Number(id)] = Math.max(1, Math.round(ms)); writeSave(); buildLevelGrid(); refreshMenu(); },
  debugSetEndlessBest(m) { G.save.endlessBest = Math.max(0, Math.round(m)); writeSave(); buildLevelGrid(); refreshMenu(); },
  debugWin() { if (G.sim && G.sim.state === 'run') { G.sim.probe.x = G.sim.level.gate.x; G.sim.probe.y = G.sim.level.gate.y; stepLevel(G.sim, 0); } },
  debugEndEndless() { if (G.endless && G.endless.state === 'run') killEndless(G.endless, 'hazard'); },
  resetInput,
  get input() { return G.input; }
};

// ---------- boot ----------

function boot() {
  if (new URLSearchParams(location.search).get('cover') === '1') {
    G.cover = true;
    document.body.classList.add('cover');
    G.screen = 'cover';
    syncScreens();
    window.addEventListener('resize', resize);
    resize();
    requestAnimationFrame(frame);
    return;
  }

  sfx.setMuted(G.save.muted);
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  resize();
  refreshMenu();
  syncScreens();
  requestAnimationFrame(frame);
}

boot();
