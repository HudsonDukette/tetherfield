# Tetherfield

A small swing-physics arcade game for the browser. Fire a tether at an anchor, swing the arc, let go, and chain anchors to reach the exit gate.

Everything is drawn in canvas code and every sound is generated with WebAudio. There are no image files, no audio files, no libraries and no CDN calls.

![Tetherfield cover](screenshots/cover.png)

## Play

From the itch.io download: unzip `tetherfield-itch.zip` and open `index.html` in a browser. That build uses one classic script file, so it runs straight from disk.

From this source folder: the source uses ES modules, which browsers only load over HTTP. Start the small static server:

```
npm run serve
```

Then open the address it prints (default `http://localhost:3003`). Any other static file server works too.

## Controls

| Input | Fire the tether | Let go |
| --- | --- | --- |
| Mouse | Hold the left button. The tether goes to the anchor nearest the cursor. | Release the button. |
| Keyboard | Hold Space or Left Arrow. The tether goes to the nearest anchor. | Release the key. |
| Touch | Hold anywhere on the field. The tether goes to the nearest anchor. | Lift your finger. |

Other keys: **P** or **Esc** pause, **R** restart the level, **M** mute sound. The Pause, Restart and Sound buttons are in the top bar.

If you switch tabs or another window takes focus, the run pauses by itself. Resume from the pause menu when you come back.

## How it plays

- A free probe keeps its speed. Space has no drag and no gravity.
- While a tether holds, the probe moves on a circle around its anchor. Rope length holds and tangential speed holds.
- When the tether fires, the probe keeps its full speed and turns onto the tangent of the new swing. The side of the anchor you fly past picks the swing direction.
- When you let go, you keep your current velocity.
- Touch a coral hazard body or drift off the field and the probe is lost. Press **R** or the Restart button to try again at once. If you do nothing, the level restarts by itself after a short beat.
- Each level has a par time. Your best time for each level is saved in the browser (localStorage).
- Levels unlock in order. Level Select shows the full grid of 25 levels with locks and best times.

## Modes

- **Levels:** 25 single-screen levels with 2 to 6 anchors, an exit gate, optional coral hazards and a par time of 10 to 30 seconds.
- **Endless:** unlocks after you clear level 10. Anchors and hazards appear ahead as you fly, the camera scrolls, you have one life, and your score is the distance in metres. The best distance is saved.

## Accessibility

- All menus are real buttons with visible keyboard focus rings. Tab and Enter work everywhere.
- A screen reader live region announces level starts, deaths, clear times and unlocks. The canvas has a text label, and there is hidden text that explains the game.
- Sound can be muted with the Sound button or the **M** key, and the setting is saved.
- The field keeps a 16:9 shape on desktop and on phones. In portrait the field sits in the middle of the screen and a short tip suggests turning the phone sideways for a larger field.

## Screenshots

| | |
| --- | --- |
| ![Level 1](screenshots/gameplay-01.png) | ![Level 9](screenshots/gameplay-09.png) |
| ![Level 17](screenshots/gameplay-17.png) | ![Endless](screenshots/gameplay-05-endless.png) |

All screenshots were captured with headless Chromium by `tools/screenshots.mjs`.

## Project layout

```
index.html          page shell, HUD and menu screens
css/style.css       all styling
js/physics.js       pure physics functions (shared by the game and the tests)
js/levels.js        25 level definitions
js/audio.js         WebAudio blip synth
js/game.js          game loop, input, screens, canvas rendering, save data
tools/              tests, level designer, screenshot capture, static server
screenshots/        cover (630x500) and four gameplay shots (1280x720)
```

## Development

Install the dev dependency and the headless browser once:

```
npm install
npx playwright install chromium
```

On a fresh Linux machine you may also need the browser system libraries (`npx playwright install-deps chromium`).

Run the tests:

```
npm run test:physics    # physics + level data unit tests (node --test)
npm run test:browser    # headless Chromium test (Playwright)
npm test                # both
```

The browser test loads `index.html`, checks for zero console errors and zero requests outside the game folder, fires and releases a tether on level 1 with key events, checks that the swing keeps rope length and speed, plays level 1 to the gate with a scripted keyboard route, checks that the level advances, checks the pause menu, mute button, level select grid, a mouse-aimed clear of level 10 that unlocks Endless, Endless mode, and a drift death with automatic restart.

Other tools:

```
npm run shots                  # rebuild screenshots/ with headless Chromium
npm run zip                    # rebuild tetherfield-itch.zip (bundle + zip)
npm run verify:zip             # rebuild the zip, unzip it to a temp folder, smoke test it from file://
node tools/design-levels.mjs   # rebuild js/levels.js and tools/routes.json
```

`tools/build-itch.mjs` bundles the four source files into `js/tetherfield.bundle.js` for the download zip, swaps the script tag in a copy of `index.html`, and zips only the player files (`index.html`, the bundle, `css/style.css`, `README.md`).

`tools/design-levels.mjs` and `tools/lib/pilot.mjs` contain the autopilot that designs levels and proves each one can be cleared under par using the same physics module as the game. `tools/routes.json` holds one verified route per level.
