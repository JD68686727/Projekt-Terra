# Progress

## 2026-11-23 — Environment art direction overhaul
- Replaced procedural/geometric backdrop (polygon mountains, round bushes, block cliffs) with an illustrated rock + foliage kit and clear depth layers; terrain stone matches the backdrop rock language.
- Perf: progressive sliced chunk painting → terrain p95 4.5 ms (was 24.5 ms after the richer stone art).
- Tests: 104 unit, 15 e2e green. Known limits: procedural (not hand-painted); ores unchanged (next); Firefox/WebKit/real GPUs untested.

## 2026-11-23 — HD art pass + fog of war
- Terrain drawn at 4×4 art pixels per cell (2×2 on low quality); chunk textures pooled (max 72, LRU) so GPU memory is independent of world size; newly visible chunks painted closest-first (3/frame), dirty rows partially re-uploaded.
- Organic eroded edges with outlines and rounded corners, mossy lips, grass blades, ceiling drips, glowing cave fungi, HD cave back-wall with props.
- Fog of war (FogMap, 4-cell texels, linear-filtered cloudy fog), persisted in save v3 (+ v2→v3 migration). Revealed around rig (46), emitters, nano area.
- HD backdrop: dithered 4-stop sky, colour nebula, 420 stars incl. cross stars, gas giant (bands, storm, terminator, ring with gap), cratered moon, three tileable parallax ridges with crests, strata and glowing alien plants.
- Camera default zoom 4 (phones 3) = 1 screen px per art px; particles halved; lighting milder (fog now does the hiding); nano deploy range 130.
- Tests: 104 unit, 15 e2e. Bench 1024×2048: terrain 0.6 ms, render 1.25 ms, heap 52 MB.

## 2026-11-23 — Art pass ("indie detail")
- Terrain palettes/patterns per material, moss, rims, AO; depth darkness + rig light; bloom; parallax pixel sky with gas giant; natural cave back-wall with props; dust motes; pixel sprites for rig/emitters; pixel font + framed UI.
- Fixed during review: stretched sky dither, off-screen planet/stars, brick-like back-wall, bloom filterArea clipping half the screen, messy planet ring, noisy stone dithering.
- Tests: 100 unit, 15 e2e still green. Terrain repaint cost ~1 ms avg/frame (was 0.06 ms) due to richer per-cell shading.

## 2026-11-23 — M6 complete (release candidate 0.9.0)
- Pacing: per-core resonance shields ×1/×3/×6 (damage divisor on Core Material) → bot cores at 18.4 / 29.3 / 43.3 min (gaps 11 / 14 min, pinned by test). Scanner shows core index and shield.
- Touch: virtual joystick (coarse pointers / first touch), merged into Input; phones start at zoom 5.
- Renderer upload budget (≤48 chunks/frame, visible first, rest re-queued).
- Polish: pulsing core shield rings, ending text.
- Release: `npm run package` → validated zip (13 files, 0.59 MB raw, 0.18 MB zip), README, RELEASE_NOTES, integration doc (iframe sandbox notes).
- Tests: 100 unit, 15 e2e (Chromium, incl. emulated mobile touch). Bench 1024×2048: sim 0.35 ms avg / 0.7 p95, render 0.72 ms.

## 2026-11-23 — M5 complete (full game loop)
- Weapons: Drill Missile (tunnels, too-hard stop, splitting children, wide head), Nano Swarm (deterministic leashed miners, ≤8 searches/tick), Fracture Charge (fuse, energy-limited 8-connected crack front with deterministic jitter, crystal conducts, ≤350 cells/tick, safety cap).
- 13 new upgrades (drill/nano/fracture families), weapon bar 1–5 + Q cycling; locked weapons hidden.
- World 1024×2048, 3 cores staggered shallow→deep, deeper cores larger with thicker shells. Toast per core; final screen after all cores.
- Replayability: "Neue Welt" after victory → new seed, Echo/prestige level (+50 % MP per level, persisted).
- Secrets: hidden vaults (titanium rooms with crystal floors) → +30 RF and MP bonus once each.
- Save format v2 (prestige, vaults, nano anchor) with v1→v2 migration + tests.
- Bug found by e2e: taps shorter than a frame never reached the simulation → clicks are now latched in Input (fixes nano/fracture on touch).
- Pacing probe (bot, all weapons): cores at ~18 / 22.5 / 25.5 min; humans estimated 45–60 min. Later cores still close together → M6 tuning.
- Delegation: DrillMissile/NanoSwarm + 12 tests by sonnet-engineer, reviewed and integrated unchanged.
- Tests: 98 unit, 14 e2e (Chromium). Bench 1024×2048: boot 0.9 s, sim 0.56 ms avg, heap 32 MB.

## 2026-11-23 — M4 complete (playable MVP)
- World 1024² by default, generated in a Web Worker (`src/workers/worldgen.worker.ts`, main-thread fallback), loading bar.
- Generation is a pure function (`generateMaterials`) → saves store only modified chunks.
- Resonance core: Core Material sphere (20 000 hp/cell) in a Titanium shell (2 500 hp) with crystal halo, placed deterministically deep underground. HUD scanner (direction + distance) and core progress bar. Victory screen with stats, continue playing afterwards.
- Saves (`src/storage/`): IndexedDB, versioned format, RLE chunk encoding + sparse hp overrides, main+backup rotated in one transaction, strict validation, recovery from backup, memory fallback when storage is blocked, explicit error toasts. Autosave every 30 s, on pause, tab hide, pagehide, after start; manual save; reset with in-page confirmation.
- Menus: Continue / New game (confirm when overwriting) / Settings (volume, graphics quality: particles + DPR cap, persisted in localStorage with guards); pause menu with save, settings, reset.
- Balance: late-game cost curves steepened after a time-to-victory probe showed the core falling in 3.4 min. Now: bot victory ~9.7 min; auto-targeting ~1:40, emitter ~2:50, pulse ~3:45.
- Delegation: save layer by sonnet-engineer (36 tests); lead review fixed backup rotation (corrupted main could have overwritten the last good backup) + regression test.
- Tests: 79 unit, 12 e2e (Chromium).

## 2026-11-23 — M3 complete
- Reactions (`src/world/Reactions.ts`): resonance spreads through 4-connected crystal cells, one BFS layer per tick (visible wave), depth-limited, ≤400 cells/tick, queue cap 32k, per-cell charged flags (no duplicates/loops). Unstable ore detonates on destruction (deterministic chance), blasts queued (≤24/tick, cap 512), chains through ore without recursion.
- Resonance Fragments (RF): 0.25 RF per resonated crystal cell; RF-priced upgrades.
- Automation: auto-targeting (T, 48-ray scan every 8 ticks, material-aware upgrade), stationary laser emitters (E, slots upgradeable, 32-ray retarget).
- New upgrades: resonance depth, ore volatility, auto-targeting, material recognition, emitter unlock/slots/power.
- FX/SFX: resonance sparks + chime, blast debris + shake + boom; HUD RF, emitter count; touch buttons T/E.
- Camera looks slightly below the rig.
- Delegation: `targeting.ts`, `Emitter.ts` + tests by sonnet-engineer subagent; lead review found idle emitters rescanning every tick (fixed), then integrated.
- Pacing (bot): first upgrade 7 s, auto-targeting ~1:50, emitter ~2:50, pulse ~2:50.
- Tests: 41 unit, 8 e2e (Chromium). Bench unchanged (sim 0.5-0.7 ms/frame).

## 2026-11-23 — M2 complete
- Progression: 10 upgrades (laser damage/width/range/pierce, MP multiplier, drive, pulse unlock/damage/radius/cooldown), exponential costs, prerequisites, stat derivation.
- Upgrade panel (U / button), weapon bar (1/2/Q, touch buttons), affordable-upgrade glow.
- Pulse Cannon: detonates at first solid cell, expanding shockwave damages only the annulus crossed per tick (bounded), cooldown.
- Feedback: screen shake on pulses and mass destruction, ring FX, adaptive debris density.
- Audio: synthesised WebAudio SFX (laser hum, crumble, pulse boom, purchase/denied), unlocked on Play, suspended on pause/hidden tab, volume slider in pause menu, M = mute.
- Balance: bot simulation (tests/unit/balance.test.ts) — first upgrade ~7 s, 9 upgrades in 2 min, pulse at ~3.5 min.
- Tests: 27 unit, 6 e2e (Chromium). Delegation: none (tightly coupled changes).
- Note: progress is not saved yet (IndexedDB in M4).

## 2026-11-23 — M0 + M1 complete
- Scaffold: Vite 8 / TS 7 / PixiJS 8 / Vitest 5 / Playwright 1.65; relative base; agent definitions.
- World: 64×64 chunks, typed arrays, seeded generation (surface, caves, crystal veins, ore pockets, dense rock, titanium bands).
- Renderer: per-chunk buffer textures with partial row uploads, culling, nearest sampling, edge shading, damage cracks, backdrop.
- Player rig with terrain collision; Cutting Laser (DDA, bounded); pooled particles; smooth camera + zoom.
- UI: main menu, pause (Esc/P), HUD (MP, destroyed, depth), perf overlay (F3).
- Tests: 16 unit, 5 e2e (Chromium only). Bench in docs/TESTING.md.
- Delegation: none in M1 — tasks were tightly coupled and small; subagent overhead exceeded benefit.

Next: M2 (see docs/TASKS.md).

## HUD redesign (post RC)
- Hand-drawn 12×12 pixel icons (`src/ui/icons.ts`, char maps → data URLs).
- Resource panel (MP/RF with icons, depth/destroyed/emitter stats), core compass (8-dir arrow, progress ring, distance, shield).
- Action bar with square slots: icon, key badge, conic cooldown, lock state, affordable-upgrade badge.
- Upgrade panel: wallet, category tabs, cards with icon, level pips and currency-coded buy buttons. All test IDs unchanged.

## Controls and automation pass (post RC)
- Laser auto-aims from the start (48-ray scan every 8 ticks, biased toward the flight direction); holding mouse/Space takes over manual aim. Other weapons still use the cursor.
- Upgrade `autoTarget` is now **Autopilot** (T): flies to the nearest core and tunnels (3×3 footprint probe, laser digs the blocking cell). Manual WASD input pauses it.
- New automation upgrades: **Auto-Pulse** (needs Pulse) and **Auto-Bohrer** (needs Drill), both only active while the autopilot is on.
- Pacing bots unchanged (they never modelled aim). Tests: +3 e2e (auto laser, autopilot tunnelling, auto pulse/drill); save test now pauses before snapshotting.
- Pages workflow re-triggered after enabling Pages (Source: GitHub Actions).
- Autopilot rework (feedback: it dove straight at the core): now strip-mines layer by layer — sweeps horizontally along the terrain contour in 7-row bands, goes one band deeper per pass, the ±90-cell window drifts toward the nearest core, dives straight in within 45 cells. Laser slows the sweep while chewing.
- Planet rotation smoothed: sub-column linear sampling of the band/ring maps (map 512×96, ring 1024), redraw at 25 Hz (~1 ms), so palette steps shift pixel by pixel instead of jumping.
- Parallax smoothness: backdrop layers now use the exact (un-snapped) camera position (Camera.fracX/Y compensation) and distant layers (sky, nebula, far mountains, moon, planet) use linear filtering so slow parallax moves sub-pixel; near layers stay crisp/nearest.

## Endgame pass — Echo loop + clear goal
- HUD goal line (`#hud-goal`): "ZIEL: i/n KERNE ZERSTÖREN" (+ Echo level); turns into a button after victory to reopen the final screen. Start toast states the goal.
- Each Echo adds one core (`coreCountFor`: 3 → max 6) with extra shield tiers `[1,3,6,9,12,16]`; core radius/shell capped. Saves store `cores` (absent = 3).
- Victory awards Echo fragments (`2 × cores + prestige`). New group ECHO in the upgrade panel (currency `echo`): Echo-Raffinerie (+20 % MP), Echo-Laser (+20 % dmg), Echo-Vorrat (start MP), Echo-Antrieb (+10 % speed), Echo-Resonanz (+25 % RF). Levels + fragments carry into each new world (`Game opts.carry`); saved via `progression.echo` (optional field, no version bump).
- Tests: 111 unit, 19 e2e (victory test extended: award, shop, carry-over, 4 cores). Not validated: real play balance of 4–6 core worlds (no pacing bot for Echo worlds yet).

## Echo biomes
- `src/rendering/biome.ts`: 5 biomes cycling by Echo level (ERDE, ROTE WÜSTE, DSCHUNGEL, EISWELT, GOLDENE KRUSTE). Underground palettes (stone, dense rock, moss, cave wall) via HSL ramps (`applyBiome` in materialArt); sky/nebula/ridges/planet hue-rotated (`shiftPixels` in Backdrop `tex()`, planet palette). Ores, crystals, titanium, cores keep their colours. Echo 0 = original look.
- Biome name shown in goal line, start toast and next-world button. `?echo=N` URL param starts a new game at that Echo (testing). Loaded saves now start with their saved Echo level (biome + core count).
- Verified visually in Chrome (SwiftShader) for biomes 0–4; 116 unit, 20 e2e green. Not verified: Echo-world loading from a real save (no dedicated test), other browsers/GPUs.

## Echo depth
- New worlds are 512 cells deeper per Echo (`worldHeightFor`: 2048 → 4096 cap), width stays 1024; victory button shows the next depth. Loaded saves keep their stored size.
- Bench (headless SwiftShader, indicative only): 1024×2048 / 3072 / 4096 → boot ≈1.2–1.4 s, sim ≈0.3 ms, terrain ≈8–11 ms, heap ≈52 MB — no measurable growth with depth (chunks are lazy). Real GPU/mobile untested; save size of a deep, heavily dug world untested.

## Biome ores
- New materials (ids appended): `Glutstein` (7, Rote Wüste: fewer crystals, red ember veins; sparks a blast with higher chance than Unstable Ore) and `GoldVein` (8, Goldene Kruste: hard, 45 MP, more dense rock). Dschungel/Eiswelt have no biome ore yet (planned after a pacing bot for Echo worlds exists).
- Generator: `WorldSpec.echo` selects the biome (`echo % BIOME_COUNT`); Echo 0 output is byte-identical. Saves of Echo worlds are stamped generator 3; older Echo saves (generator < 3) regenerate untouched terrain the old way (`Game.legacyGenerator`).
- Verified visually (Chrome/SwiftShader screenshots), 123 unit tests. Not verified: balance (value/durability/vein density vs pacing), real devices.

## Echo pacing bot + calibration
- `tests/helpers/pacing.ts` (shared bot; supports Echo level, carry-over and separate generator echo) + `tests/unit/pacing-echo.test.ts`: regression guard for Echo 0–2 (always runs, ~10 s) and the long campaign (`PACING_ECHO=6 npx vitest run tests/unit/pacing-echo.test.ts`).
- First measurement showed Echo worlds got *shorter* (Echo 1: 13 min vs 39): prestige +50 % MP compounded, and Glutstein added on top of Unstable Ore (blast chains). Fixes: prestige MP +25 %/Echo; Glutstein *replaces* Unstable Ore in the Rote Wüste (chance ×1.2); Gold value 28; core shields scale +50 % per Echo (`SHIELD_PER_ECHO`) with tiers `[1,3,6,10,16,26]`.
- Bot minutes (seed 1337, greedy upgrades, spends Echo fragments): Echo 0–5 = 39, 40, 59, 77, 62, 77. Bot = manual-style play, not the Autopilot; real playtime will differ.
- `Game` now takes `opts.echo` (terrain/shield generation level); older saves (generator < 3) keep the old terrain.

## Biome ores, part 2
- `Emerald` (9, Dschungel): replaces crystal veins, conducts resonance chains (`isResonant`, also for fracture charge), 55 durability / 16 MP, tougher rock (dense threshold 0.28). `FrostCrystal` (10, Eiswelt): replaces Unstable Ore, 25 durability / 9 MP, shatters in a 1.5× wider, 0.55× weaker blast (`Reactions` blast kind).
- Bot minutes Echo 0–5 (seed 1337): 39, 40, 55, 69, 62, 77 (Echo 4 / Gold dips slightly below Echo 3; not tuned further). Guard test windows still hold.
- Not done: biome-specific vision/scanner effects (Eiswelt idea), per-biome Echo upgrade, Autopilot time per Echo world.

## Autopilot per-Echo measurement
- New `scripts/pacing-auto.mjs [worlds] [seed]` (needs `npm run build`): real-browser Autopilot probe per Echo world.
- Found a real bug: Autopilot stalled on the last core cell when the drone sat in the hollowed core cavity (steered at the core centre, gave up at dist < 3). Fix: steer at the nearest remaining core cell (`nearestCoreCell`). Regression e2e test fails without the fix.
- GoldVein tweaked to durability 130 / value 24.
- Autopilot minutes Echo 0-5 (ideal buying, granted at t=0, optimistic): 25.1, 29.6, 43, 56.8, 49.7, 58.2. Real play is slower (~1 h reported for Echo 0).

## World transition
- New world: fade to black (0.65 s) -> generate in the dark -> title card "ECHO n · BIOME" + cores/depth -> fade in. `#world-fade` in `index.html`, logic in `main.ts`; respects `prefers-reduced-motion`. e2e covers the title card.

## Finale + warp (spectacle pass)
- Last core: 2.6 s slow-motion finale (x0.3), 5 shockwave rings, white flash, boom/glass SFX, then the final screen (`Game.updateFinale`, `onFinale`).
- New world: warp streaks in the next biome's accent colour (`ui/Warp.ts`, canvas/flash elements exist in the DOM only while running), arrival flash + chord, glowing title card. Reduced motion: no animation.

## More automation
- New Auto upgrades (group Auto): `autoNano` (4200 MP, needs Nano), `autoFracture` (7000, needs Fracture), `autoEmitter` (2500, needs Emitter). Logic in `Game.autoSystems` (every 0.5 s, bounded: <= 20 candidate spots x 81 cells).
  - Auto-Schwarm: deploys on the densest spot 6-46 cells below / +-50 beside the rig; re-deploys when idle >= 1.5 s or the rig is > 100 cells away.
  - Auto-Fracture: places a charge at the beam hit when >= 4 resonant and >= 50 solid cells lie within 5 cells.
  - Auto-Emitter: places a free emitter at the rig if >= 70 solid cells around and no emitter within 25 cells.
- e2e: swarm + emitter placed by the autopilot; control test without the upgrades. Auto-Fracture has no e2e (needs a resonance setup).
- Autopilot minutes Echo 0-2 with them: 26 / 29.7 / 43.8 (before 25.1 / 29.6 / 43) - pacing unchanged. Gold per pixel not changed.

## Echo save test + late-Echo calibration + cross-browser hook
- e2e: Echo-3 world survives save + Continue (reload without `?echo`, everything from the save).
- Calibration: GoldVein value 24 -> 18; core shield factor = 1 + 0.5*echo + 0.8*max(0, echo-3) (`shieldFactor`). Autopilot minutes Echo 0-5: 26.1 / 29.7 / 45 / 56 / 59.6 / 70.8 (monotonic).
- `npm run test:e2e:cross` (CROSS_BROWSER=1) adds Firefox + WebKit. NOT run: browsers cannot be downloaded in the sandbox.

## Core fights per biome (`src/world/CoreBehavior.ts`)
Each biome has its own core behaviour; the player gets a toast when first approaching a core, and the core ring shows the state.
- Erde: **Puls-Schild** - 8 s cycle, 3 s open window (damage x1.8), otherwise x0.45 (mean ~1).
- Rote Wüste: **Überhitzung** - sustained fire fills heat (6 s); at 100 % the core vents (3 s, x0.25); pauses cool it; x1.25 while heating.
- Dschungel: **Regeneration** - 3 cells/s regrow after 2 s without damage.
- Eiswelt: **Phasenwechsel** - frost nova at 2/3 and 1/3 core mass: 4 s lock (x1/6) + shockwave.
- Goldwelt: **Rotierende Lücke** - 70 deg arc rotating 25 deg/s: x3 inside, x0.5 outside.
- Hook: `World.onCoreDamage`, shield = site.shield / `behavior.multAt`. State is not saved (pattern restarts after load). The Echo-0/pacing bot helper does not use behaviours (means ~1).
- Autopilot minutes Echo 0-5: 26.3 / 31.6 / 45 / 56.4 / 59 / 76.9. Echo 5 (second pulse world) jumps +18 min.

## Autopilot rework (tester feedback) + Waffenverbund
- Autopilot now mines **flat absolute layers** (grid starts at the highest terrain point, band = 7 rows, 1 row overlap), skips bands that are already empty, and cuts each band with a systematic nearest-first, forward-biased target (`bandTarget`) instead of the scattered ray target. (smartTarget no longer steers the autopilot sweep; it still applies to manual play and emitters.)
- Auto-Emitter bug: placement required >= 70 solid cells in a 15x15 box around the rig, but the rig sits in an already cleared layer -> rarely placed. Now checks the area below the rig (>= 80 cells) and spacing 20.
- New upgrade **Waffenverbund** (`multiWeapon`, 25000 MP, needs Pulse Cannon): manual - laser, pulse, drill fire together while firing, click also deploys swarm / places fracture charge regardless of selected weapon; autopilot - uses pulse, drill, swarm, fracture and emitters without the single Auto upgrades.
- e2e: Waffenverbund (autopilot swarm+emitter, manual pulse with/without upgrade). Layer test band bound relaxed (grid starts at global top).
- Autopilot minutes Echo 0-5 (probe, ideal buying; the probe places emitters by itself): 20.6 / 32.5 / 39.3 / 49.5 / 52.8 / 71.3. Gap core mult inside arc 3 -> 2.6 to keep Echo 4 above Echo 3.

## Autopilot respects core mechanics + Nano vs cores
- Nano swarm: core cells take x6 damage (applied in chunks so the shield's integer division wastes little), nanos prefer Core Material in reach and spread over neighbouring cells (hash jitter). Before: ~65 HP/s per cell on 20000 HP cells = ineffective.
- Autopilot near a core (< shell+40) no longer dives into it: it keeps a stand-off distance, aims at one core cell (`pickCoreCell`), and parks Auto-Schwarm on the core.
  - Gap core: rides the ring around the core to the weak arc, only where the way is open (no ring tunnel through armour).
  - Heat core: stops continuous fire (and recalls the swarm) above 85 % heat until < 40 %, so it never vents.
  - Pulse / phases / gap: burst weapons (Auto-Fracture) wait for the open window; laser and pulse keep firing (holding them would lower total damage).
- Gold-world cores get x2.8 shield (`biomeShield`) because the chased weak arc made Echo 4 too short.
- Autopilot minutes Echo 0-5 (seed 1337, ideal buying): 22.3 / 34.8 / 41.6 / 55.8 / 62.4 / 75.6 (monotonic).
- Tests: unit 133 passed (+1 skipped), e2e 32 passed (Chrome/SwiftShader). New: nano vs core unit test, gap-core e2e (distance + weak-arc share), last-cell e2e now checks stand-off + aim cell.

## Autopilot: clean layers over the full width
- Screen recording showed the Autopilot digging a shaft and leaving large rock islands in "cleared" bands. Cause: ±90 sweep window drifting towards the core, bands counted as done after one pass.
- Now: sweep over the whole width; the rig always heads for the nearest leftover in the current band (`bandNearestX`), a band is done when < 5 % of its cells are left (`bandSolid`) or after a 45 s budget (unreachable leftovers). No drift towards the core until the core fight starts (< shell+40).
- Gap-core fight: rig orbits along the ring (max ~30 deg ahead) instead of cutting across the core.
- Consequence: Autopilot time per world roughly doubled. Minutes Echo 0-5 (seed 1337, ideal buying): 40.8 / 47.6 / 53.2 / 61.3 / 62.8 / 67.7 (monotonic). Gold-world shield factor retuned to x2.1.
- Tests: unit 133 passed (+1 skipped), e2e 32 passed. Fracture e2e assertion now waits (was flaky); layer test waits 12 s (first band can be a distant peak).

## Autopilot: rescan after core fights, Auto-Fracture fix
- Leftovers in the top bands were caused by the core fight interrupting the sweep (core near the surface); after a fight the Autopilot now rescans from the top (`apWasFight`). Measured after 400 s: all 15 bands at 2-5 % leftover (before: 12 % / 21 % in bands 0/1).
- Real bug found by the new e2e test: Auto-Fracture almost never fired (the beam end can lie on the edge of the first solid cell, so `fracture.place` found nothing). The charge is now aimed 2 cells past the beam end.
- Autopilot minutes Echo 0-5 (seed 1337): 42.3 / 48.7 / 52.8 / 55.6 / 62.9 / 70.8 (monotonic).
- Tests: unit 133 passed (+1 skipped), e2e 33 passed (new: Auto-Fracture places charges by itself).

## Sound overhaul
- `Sfx` rewritten (still pure WebAudio): compressor + generated-impulse reverb send; layered detuned laser with filter wobble and hit crackle; material-specific break sounds (`BreakKind`: rock thud, pentatonic crystal/gold chimes, ore crackle, metal clank, core boom, fire, frost, root); new `vent`/`nova` core sounds; per-biome ambient bed (`setBiome`, drone + wind, jungle chirps, ice/gold bells via `tickAmbient`); `dispose()` closes the context when a world ends.
- Verified only technically (not by ear): e2e plays every voice in all 5 biomes without errors and keeps the master peak <= 1. Levels measured in Chrome: ambient bed far below effects. Taste needs a listening pass by the user.

## Offline progress + larger worlds
- Offline progress (`src/world/offline.ts`, `Game.applyOffline`): `Game.income` is a smoothed MP/s (5 s windows, idle windows ignored), saved as optional `income` (old saves: 0.5 x totalMp/playTime). On load, absence >= 5 min grants `min(away, 2 h) x income x 0.4` MP, realised as terrain cleared top-down row by row (like the Autopilot layers), stats updated, "Willkommen zurück" toast.
- Cores are never attacked: Core Material, Titanium armour and every cell within `shell + 12` of any core (also destroyed ones) are skipped; nothing is done once all cores are gone. No effects/sound fire (`world.onDestroy` suspended during the clear).
- Worlds: default 1536 x 2560 (was 1024 x 2048), +512 per Echo, cap 5120 (was 4096). Existing saves keep their own size. Bench (Chrome/SwiftShader): boot 1.7 s, heap ~62 MB at default size.
- Autopilot minutes Echo 0-5 (seed 1337, ideal buying): 64 / 76.5 / 85.4 / 96 / 101.7 / 135.6 (monotonic; Echo 5 jump is the known open item).
- Tests: unit +5 (offline budget/cap, top-down clear, multiplier, cores+armour+zone untouched); e2e: offline after 90 min away (cores intact, toast), deeper-world test updated.

## Autopilot: revisit unfinished layers
- Screenshots + probe (default 1536 wide, 400 s): bands 2/3 were left at 8 % / 27 % because the 45 s per-band budget is too short for the wider world and the sweep never returned. Now `apAdvance`: a band left with > 2 % (was 5 %) leftovers is queued and revisited (max 2 retries) once the sweep is 3 bands deeper. Probe after the change: bands 0-2 at 0.1-2.7 %.
- Autopilot minutes Echo 0-5 (seed 1337): 79.9 / 97.2 / 105.4 / 114.1 / 125.8 / 142.6 (monotonic, Echo 5 jump now +17).

## Autopilot: strict layers (no time limit)
- The Autopilot only goes to the next band when the current one is completely empty (no time budget, no crumb tolerance, no revisit queue). Cells inside the zone of a still-living core (shell + 8) are ignored; the core fight handles them.
- Probe (400 s, 1536 wide): bands 0-3 at 0 leftover cells.
- Cost: Autopilot minutes (ideal buying, seed 1337) Echo 0-2: 112 / 134 / 148; Echo 3-5 did not finish within the 150 min probe limit. World size/width is the lever if this is too long.

## World width 1280
- Default world 1280 x 2560 (was 1536) so strict layers stay playable. Autopilot minutes Echo 0-4 (seed 1337, ideal buying): 92 / 108 / 119 / 144 / 150; Echo 5 did not finish within the 150 min probe limit (5 of 6 cores at 135 min).
