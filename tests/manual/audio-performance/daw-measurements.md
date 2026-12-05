# DAW Measurements: What Each Interaction Costs, and Where

Measurements of every DAW interaction in `plan-daw-redraw.md`, on three songs, plus a prototype of the waveform
canvas threshold. The aim is to rank the plan's changes by measured cost. Branch `audio-perf-daw-measure`
(from `audio-perf-clip-playback`), 2026-12-05.

Contents:

- [Setup](#setup)
- [Results](#results): how busy each interaction keeps the page, and what the time is spent on
- [Prototype: no canvas for clips under 8 px](#prototype-no-canvas-for-clips-under-8-px)
- [What this means for the plan](#what-this-means-for-the-plan)

---

## Setup

**Songs** (in `scripts/`, saved in the test account too):

| Song | Clips | Canvases | DOM elements | Notes |
|---|---|---|---|---|
| `typical_song.py` | 237 | 237 | 3,330 | 10 tracks, 32 measures, `fitMedia` loops and `makeBeat` drums, VOLUME + one REVERB + one DELAY, two fades |
| `heavy_song.py` | 1,028 | 1,028 | 6,490 | 10 tracks, 64 measures, mostly `makeBeat` 8th and 16th notes, two REVERBs |
| `visual_load.py` | 25,600 | 25,600 | 111,844 | one `makeBeat` with 25,600 hits (experiment 13) |

**Build.** A production build (React production mode) that isn't minified, so component names survive in CPU
profiles: `bench/vite.measure.config.ts`. It points at the local API on :8080, and it replaces this branch's Debug
panel with `bench/DebugStub.tsx`: the panel's frame counter requests an animation frame every vsync, which `main`
doesn't do, and that inflated paint numbers in experiment 13.

```sh
MEASURE_DIR=$TMPDIR MEASURE_OUT=$TMPDIR/dist-measure npx vite build --config tests/manual/audio-performance/bench/vite.measure.config.ts
MEASURE_DIR=$TMPDIR MEASURE_OUT=$TMPDIR/dist-measure npx vite preview --config tests/manual/audio-performance/bench/vite.measure.config.ts
```

**Harness.** `scripts/daw-scenarios.js`, a `playwright-cli run-code` routine, in a headed session logged in to the
test account, with the song open in the editor. It runs the song, then performs each interaction while recording a
Chrome trace and a CPU profile (250 µs sampling):

| Scenario | What it does | What it exercises |
|---|---|---|
| run | click Run, wait until the DAW is drawn and quiet | first render, `setDAWData`, waveforms |
| idle 3 s | nothing | background work |
| playing 5 s | Play | `playPosition` on the root, every 60 ms; play arrows |
| cursor: 5 line changes | arrow keys in the editor | `selectEditorCursorLine` in every `Clip` |
| hover: 40 moves | mouse sweep across the DAW | `cursorPosition` on the root |
| solo on/off, mute on/off | 4 clicks | `soloMute` in every `Clip` |
| metronome on/off | 2 clicks | `metronome` in every `Clip` |
| zoom in, 3 steps | zoom button | `xScale` in every `Clip`, canvas redraws |
| scroll right, 20 steps | horizontal scrollbar | `xScroll` on the root |
| loop drag, 20 moves | drag a loop selection | local `loop` state on the root |

Per scenario it reports main-thread **busy %** (union of top-level tasks over wall time), the **longest task**
(the worst freeze), frames, style/layout/paint/layerize time, JavaScript vs native time, and the inclusive time
of DAW components and known hot spots (`fixedT` is i18next's `t()`; the DAW's `Clip` is bundled as `Clip$1` and
reported as `DAWClip`).

**Caveats.** Apple Silicon Mac, Playwright's Chromium 147, one run per cell. Three runs of the typical song
(two baseline, one prototype, which doesn't change it) differed by up to 5 percentage points of busy % per cell
(the run itself varied more: 32-68% busy, with `postRun` at 604-925 ms). Busy % is capped at 100;
"100%" means saturated. A Chromebook is slower; the ranking should hold, the absolute numbers won't.

Raw results: `bench/daw-results-2026-12-05/{baseline,canvas8}-{song}.json`.

---

## Results

### How busy each interaction keeps the page

Baseline (today's code). Each cell: main-thread busy % / longest task.

| Scenario | typical (237 clips) | heavy (1,028) | visual_load (25,600) |
|---|---|---|---|
| run | 32% / 563 ms | 33% / 281 ms | 94% / 4,081 ms |
| idle 3 s | 4% / 110 ms | 5% / 141 ms | 100% / 838 ms |
| playing 5 s | 25% / 109 ms | **66%** / 133 ms | 100% / 866 ms |
| cursor: 5 line changes | 11% / 203 ms | 14% / 177 ms | 100% / 1,961 ms |
| hover: 40 moves | 13% / 120 ms | **46%** / 187 ms | 100% / 1,048 ms |
| solo on/off, mute on/off | 12% / 186 ms | 23% / 367 ms | 100% / 1,977 ms |
| metronome on/off | 11% / 135 ms | 31% / 409 ms | 100% / 1,332 ms |
| zoom in, 3 steps | 9% / 107 ms | 28% / 429 ms | 100% / 1,704 ms |
| scroll right, 20 steps | 22% / 140 ms | **45%** / 156 ms | 100% / 1,424 ms |
| loop drag, 20 moves | 26% / 178 ms | **50%** / 282 ms | 100% / 2,197 ms |

- **A typical song is fine on this Mac**: nothing above 26% busy, no freeze over ~200 ms after the run.
- **At ~1,000 clips, every continuous interaction costs half the main thread**: playing, hovering, scrolling,
  loop dragging. Toggles (solo/mute, metronome, zoom) freeze the page for 0.4 s each.
- **At 25,600 clips everything is saturated**, including idle (see the prototype below for why).

### Where the time goes

JavaScript total / inside `Clip` / inside `t()` (ms):

| Scenario | typical | heavy | visual_load |
|---|---|---|---|
| playing 5 s | 799 / 510 / 371 | 2,547 / 1,998 / 1,368 | 3,961 / 2,569 / 1,741 |
| cursor: 5 line changes | 46 / 28 / 18 | 178 / 132 / 92 | 3,323 / 2,598 / 1,773 |
| hover: 40 moves | 145 / 95 / 68 | 846 / 665 / 477 | 25,506 / 22,086 / 14,911 |
| solo on/off, mute on/off | 58 / 26 / 18 | 189 / 106 / 75 | 5,125 / 3,037 / 1,966 |
| metronome on/off | 26 / 13 / 9 | 77 / 51 / 35 | 2,326 / 1,537 / 953 |
| zoom in, 3 steps | 67 / 20 / 16 | 209 / 87 / 62 | 4,558 / 2,092 / 1,389 |
| scroll right, 20 steps | 188 / 117 / 88 | 602 / 470 / 326 | 13,804 / 11,849 / 8,361 |
| loop drag, 20 moves | 225 / 138 / 97 | 713 / 554 / 393 | 16,706 / 14,139 / 9,790 |

1. **Re-rendering `Clip` is the largest JavaScript cost in every interaction**: 60-87% of it for playing, hovering,
   scrolling, loop dragging and cursor moves, and 30-66% for toggles and zoom (where React's own reconciliation
   and the Redux dispatch take a bigger share). The same component, re-rendered because of state it doesn't need,
   through every path: `playPosition`, `cursorPosition`, `xScroll`, the loop drag, the cursor line, solo/mute,
   metronome, zoom.
2. **`t()` is ~70% of each `Clip` render** (73% typical, 68% heavy and visual_load). Each render builds five
   translated strings for aria labels, and they only change when the clip, its family or the language changes.
3. **A `Clip` render costs ~24 µs.** During playback (one render per 60 ms tick, ~83 in 5 s): 510 ms / 83 / 237
   clips = 26 µs (typical), 1,998 / 83 / 1,028 = 23 µs (heavy). So one DAW re-render costs about **6 ms for a
   typical song, 25 ms for a heavy one, and 600 ms for visual_load**, before React's own work and painting.
4. **The other items in the plan are small.** During 5 s of playback on the heavy song:

   | Item (plan-daw-redraw.md) | ms in 5 s |
   |---|---|
   | `Measureline` (incl. its d3 axis effect) | 1 |
   | `Timeline` | 6 |
   | `Automation` | 11 (20 on the typical song, which has two fades) |
   | `updatePlayArrows` | 15 |
   | `updatePlayPositionAndScroll` (incl. play arrows) | 33 |
   | `Track` | 37 |
   | Layout (incl. the scroll-sync "HACK" effect's reads) | 57 |
   | Paint + layerize | 201 |
   | `Clip` | **1,998** |

   The d3 axis rebuild that `Measureline`'s effect does on every render costs ~1 ms in 5 s: d3's data join
   leaves unchanged ticks alone.
5. **Paint is secondary at normal sizes** (~1.5 ms per frame on the heavy song), but at 25,600 clips it isn't: see
   below.

---

## Prototype: no canvas for clips under 8 px

Commit `7935f0cc`: `Clip` renders its `<canvas>` (and draws the waveform) only when it's at least
`MIN_WAVEFORM_WIDTH = 8` px wide. Below that the waveform (30 bins per measure) is sub-pixel anyway; the clip
keeps its colored box, border, name and aria label.

Canvases left: typical 237 → 45, heavy 1,028 → 132, visual_load 25,600 → 0. Screenshots of the typical song showed
wide clips unchanged and 16th-note hits as the same 2 px bars as before.

### Why it matters at 25,600 clips: canvas contexts are evicted and restored nonstop

With the clips drawn and nothing happening, a 3 s trace of `visual_load.py` showed ~25,000 timer tasks, each
doing GPU command-buffer work (`RasterCHROMIUM`, `WaitForGetOffset`). Listening on the canvases for 3 s counted
**25,600 `contextlost` and 32,069 `contextrestored` events**: Chrome caps live canvas contexts, so it keeps evicting
and restoring them, and each restore re-rasterizes the canvas. That alone saturates the main thread at idle. The
heavy song's 1,028 canvases didn't trigger it (5% busy at idle).

### Results

`visual_load.py`, baseline vs threshold:

| Scenario | Baseline: wall / busy / longest / native | Threshold: wall / busy / longest / native |
|---|---|---|
| run | 10.8 s / 94% / 4,081 ms / 2,631 ms | **6.9 s / 73% / 1,793 ms / 397 ms** |
| idle 3 s | 3.0 s / 100% / 838 ms / 3,349 ms | **3.0 s / 22% / 644 ms / 647 ms** |
| playing 5 s | 7.2 s / 100% / 866 ms / 3,729 ms | 6.8 s / 100% / 869 ms / 1,488 ms |
| cursor: 5 line changes | 6.9 s / 100% / 1,961 ms / 4,568 ms | 5.9 s / 73% / 1,110 ms / 1,267 ms |
| hover: 40 moves | 36.1 s / 100% / 1,048 ms / 8,849 ms | 34.9 s / 100% / 1,840 ms / 6,120 ms |
| solo on/off, mute on/off | 12.1 s / 100% / 1,977 ms / 7,633 ms | **7.6 s / 85% / 1,702 ms / 2,211 ms** |
| metronome on/off | 5.2 s / 100% / 1,332 ms / 3,395 ms | 3.8 s / 75% / 1,002 ms / 971 ms |
| zoom in, 3 steps | 8.8 s / 100% / 1,704 ms / 4,196 ms | 6.3 s / 79% / 1,243 ms / 1,408 ms |
| scroll right, 20 steps | 17.1 s / 100% / 1,424 ms / 2,960 ms | 16.4 s / 100% / 1,392 ms / 2,875 ms |
| loop drag, 20 moves | 22.7 s / 100% / 2,197 ms / 6,346 ms | 19.3 s / 100% / 1,858 ms / 4,168 ms |

- **The idle drain is gone** (100% → 22% busy), the run is 36% shorter, and toggles take 25-37% less wall time.
  Native time (style, layout, paint, raster) falls 60-85% in the run, idle, playback and the toggles, and
  3-34% in hover, scroll and loop drag.
- **The JavaScript doesn't change**, so playing, hovering, scrolling and dragging stay saturated: they're limited by
  `Clip` re-renders (finding 1). During playback JS even rose (2,569 → 4,741 ms in `Clip`) because the freed time
  went into more 60 ms ticks.
- **Typical and heavy songs: no measurable change** (all cells within run-to-run noise). They're under Chrome's
  canvas limit, and their cost is JavaScript.

So the threshold is a cheap fix for very large scripts and harmless otherwise. It doesn't help typical or heavy
songs.

---

## What this means for the plan

Ranked by measured cost, with the scenario each fixes:

| # | Change | Measured cost it removes | Effort |
|---|---|---|---|
| 1 | **Build `Clip`'s aria strings once** (`useMemo` on clip, family props and language), not five `t()` calls per render | ~70% of every `Clip` render, in every scenario: ~1.4 s per 5 s of playback on the heavy song | small |
| 2 | **Stop re-rendering clips on root state**: `playPosition` (plan step 1), `cursorPosition`, `xScroll` and loop dragging out of the root `DAW`; `React.memo` on `Track`/`Clip` with stable props (step 2) | nearly all of playing (66% busy on heavy), hover (46%), scroll (45%), loop drag (50%) | medium |
| 3 | **Narrow `Clip`'s subscriptions**: cursor line and `scriptMatchesDAW` lifted to `Track`; `tracks`, `soloMute`, `metronome` read in the handlers | cursor moves, solo/mute, metronome (0.2-0.4 s freezes on heavy, 1-2 s on visual_load) | small |
| 4 | **No canvas under 8 px** (prototyped, `7935f0cc`) | idle saturation and ~1/3 of toggle time at 25,600 clips; nothing at normal sizes | done |
| 5 | Shared waveform images, level of detail, virtualization | zoom redraws, the remaining native cost for huge scripts | medium-large |
| 6 | `Measureline`/`Timeline`/`Automation` memo and effect dependencies, play arrows only on change, scroll-sync effect | ~1-3% of playback cost combined | small, low value |

Items 1 and 3 are small and independent of the larger memo work, and item 1 roughly halves the cost of
everything that item 2 doesn't reach yet. Item 6 was in the plan's step 3; the measurements say it can wait.

Next measurements worth doing: the same harness after items 1-3 (to see what React's own reconciliation costs
once `Clip` is cheap), and the heavy song on a Chromebook.
