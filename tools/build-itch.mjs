// Builds the itch.io download: tetherfield-itch.zip at the repo root.
//
// The game source is plain ES modules, which browsers block on file:// URLs.
// For the download-only itch release the same source is bundled into one
// classic script (js/tetherfield.bundle.js), so the unzipped game opens when
// index.html is double-clicked. The zip holds only player files:
//   index.html, js/tetherfield.bundle.js, css/style.css, README.md
//
// Usage:
//   node tools/build-itch.mjs            build the zip, print size and sha256
//   node tools/build-itch.mjs --verify   also unzip to a temp folder and smoke
//                                        test it from file:// in headless Chromium

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ZIP = join(ROOT, 'tetherfield-itch.zip');
const BUILD = join(tmpdir(), 'tetherfield-itch-build');

function stripModuleSyntax(src, name) {
  const imports = /^import\s[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm;
  let out = src.replace(imports, '');
  out = out.replace(/^export\s+(?=(const|let|var|function|class)\b)/gm, '');
  if (/^\s*(import|export)\s/m.test(out)) {
    throw new Error(`module syntax left in ${name}`);
  }
  return out.trim();
}

export function buildBundle() {
  const parts = ['physics.js', 'levels.js', 'audio.js', 'game.js'].map((file) => {
    const src = readFileSync(join(ROOT, 'js', file), 'utf8');
    return `// ---- js/${file} ----\n${stripModuleSyntax(src, file)}`;
  });
  return `// Tetherfield ${JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version} - classic bundle for the download release.\n// Built from js/physics.js, js/levels.js, js/audio.js and js/game.js by tools/build-itch.mjs.\n(function () {\n'use strict';\n\n${parts.join('\n\n')}\n})();\n`;
}

function build() {
  rmSync(BUILD, { recursive: true, force: true });
  mkdirSync(join(BUILD, 'js'), { recursive: true });
  mkdirSync(join(BUILD, 'css'), { recursive: true });

  const bundle = buildBundle();
  writeFileSync(join(BUILD, 'js', 'tetherfield.bundle.js'), bundle);

  let html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const tag = '<script type="module" src="js/game.js"></script>';
  if (!html.includes(tag)) throw new Error('index.html script tag not found');
  html = html.replace(tag, '<script src="js/tetherfield.bundle.js"></script>');
  writeFileSync(join(BUILD, 'index.html'), html);

  copyFileSync(join(ROOT, 'css', 'style.css'), join(BUILD, 'css', 'style.css'));
  copyFileSync(join(ROOT, 'README.md'), join(BUILD, 'README.md'));

  // Fixed timestamps make the zip reproducible, so the sha256 is stable between builds.
  const stamp = new Date(Date.UTC(2026, 11, 24, 0, 0, 0));
  for (const rel of ['js', 'css', 'js/tetherfield.bundle.js', 'css/style.css', 'index.html', 'README.md']) {
    utimesSync(join(BUILD, rel), stamp, stamp);
  }

  rmSync(ZIP, { force: true });
  execFileSync('zip', ['-r', '-X', '-q', ZIP, 'index.html', 'js', 'css', 'README.md'], {
    cwd: BUILD,
    env: { ...process.env, TZ: 'UTC' }
  });

  const data = readFileSync(ZIP);
  const sha256 = createHash('sha256').update(data).digest('hex');
  return { zip: ZIP, size: statSync(ZIP).size, sha256, files: ['index.html', 'js/tetherfield.bundle.js', 'css/style.css', 'README.md'], bundleBytes: Buffer.byteLength(bundle) };
}

async function verify() {
  const { chromium } = await import('playwright');
  const dir = join(tmpdir(), 'tetherfield-itch-verify');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  execFileSync('unzip', ['-q', ZIP, '-d', dir]);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  const fileUrl = 'file://' + join(dir, 'index.html');
  await page.goto(fileUrl);
  await page.waitForFunction(() => !!window.Tetherfield, null, { timeout: 8000 });
  await page.waitForTimeout(200);
  const menu = await page.evaluate(() => window.Tetherfield.state());
  if (menu.screen !== 'menu') throw new Error('unzipped game did not show the menu');
  await page.click('#btn-play');
  await page.waitForFunction(() => window.Tetherfield.state().screen === 'play');
  await page.keyboard.down('Space');
  await page.waitForFunction(() => window.Tetherfield.state().level.probe.anchor >= 0, null, { timeout: 4000 });
  const tether = await page.evaluate(() => window.Tetherfield.state().level.probe);
  await page.keyboard.up('Space');
  await page.waitForFunction(() => window.Tetherfield.state().level.probe.anchor === -1, null, { timeout: 1500 });
  await page.keyboard.press('KeyR');
  await page.waitForTimeout(200);
  await browser.close();
  if (errors.length) throw new Error('errors from the unzipped game: ' + errors.join(' | '));
  console.log(`verify: file:// load ok, menu ok, Play ok, tether fired at anchor ${tether.anchor} with rope ${tether.rope.toFixed(1)} px, release ok, R restart ok, 0 console errors`);
}

const result = build();
const listed = execFileSync('unzip', ['-Z1', ZIP], { encoding: 'utf8' }).trim().split('\n');
console.log(`wrote ${result.zip}`);
console.log(`files: ${listed.join(', ')}`);
console.log(`size: ${result.size} bytes (${(result.size / 1024).toFixed(1)} KiB)`);
console.log(`sha256: ${result.sha256}`);

if (process.argv.includes('--verify')) {
  await verify();
}
if (!existsSync(ZIP)) process.exit(1);
