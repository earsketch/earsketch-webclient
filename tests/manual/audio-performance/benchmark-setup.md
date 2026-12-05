# EarSketch Performance Benchmark Setup: What to Observe

A brainstorm for a general performance benchmark setup for EarSketch: the things we want to observe, the metric
for each, and what already exists from the audio performance work (`process.md`, experiments 1-14). This is the
first step; the design (which tools, what runs in CI vs. on devices, the reference scripts) comes next.

Contents:

- [What to observe](#what-to-observe)
  - [Core](#core): Web Audio, playback, effects, looping, rendering, script execution
  - [Between Run and sound](#between-run-and-sound)
  - [Over time](#over-time)
  - [Other features](#other-features)
  - [Guardrails](#guardrails)
  - [Across the matrix](#across-the-matrix)
- [Open questions for the design](#open-questions-for-the-design)

Units used below: **audio-thread ms per second of audio** (10 ms/s = 1% of one core) for render cost, and
**main-thread busy %** and **longest task** for page responsiveness, as in `daw-measurements.md`.

---

## What to observe

### Core

| # | What | Metric | Existing tools |
|---|---|---|---|
| 1 | **Web Audio as a whole**: real scripts, played in real time | Dropouts per second and % of time in underrun (`AudioContext.playbackStats`, Chrome); the largest track count each script plays without dropouts | Debug panel (`src/debug/`), `scripts/stress.py`, `scripts/audio-underruns.js` |
| 2 | **Playback without effects**: clip sources only | Audio-thread ms/s vs. clip count, for sources waiting to start vs. playing; main-thread time to build sources at Play | `bench/clip-bench.html` (experiment 11) |
| 3 | **Each effect on its own** | Audio-thread ms/s per instance; cost per node type | `bench/effect-bench.html` (experiment 9) |
| 4 | **Looping** | Cost while looping vs. a single pass; gaps or doubles at the loop point; live graph count | `bench/loop-bench.html` (experiment 12), the loop-graph branch's scenario harness |
| 5 | **React and DAW rendering**, especially clips and their canvases | Main-thread busy %, longest task and frames per interaction; time per component (`Clip`, `Track`, ...); style/layout/paint/layerize | `scripts/daw-scenarios.js`, `bench/vite.measure.config.ts` (experiment 14) |
| 6 | **Script execution** | Skulpt / JS-Interpreter time vs. number of API calls; time from Run to the start of execution | `es:execute` performance measures, `scripts/profile-run.js` |

### Between Run and sound

| # | What | Metric | Why |
|---|---|---|---|
| 7 | **Audio preparation (`postRun`), by step** | Time for sound loading and decoding (cold vs. cached), slicing, time-stretching, `checkOverlap`, waveform preparation | `es:postRun` gives only the total. Experiment 5 found time-stretching dominates slice-heavy runs; experiment 13 found `checkOverlap` is O(n²) for 25,600 clips. |
| 8 | **Time from clicking Run to hearing sound** | Wall time: execution + `postRun` + DAW render + graph build | What users actually feel. |
| 9 | **The live-coding loop**: re-running while playing or looping | Handover gaps; graphs ringing out at once; leaks across 10-20 re-runs | The original report ("garbles, then goes silent") came from this. |

### Over time

| # | What | Metric | Why |
|---|---|---|---|
| 10 | **Memory over a long session** | JS heap, live AudioBuffers, clip cache and sound cache size, running source nodes, after N runs or 30 minutes | The slice-cache crash (experiment 8) and the effect graph leak (experiment 1) were both this kind. |
| 11 | **Leftover background load** | Main-thread busy % at idle, after stopping | Idle isn't always idle: 25,600 clip canvases saturated the page at idle through canvas context churn (experiment 14). |

### Other features

| # | What | Metric | Notes |
|---|---|---|---|
| 12 | **Export** | Offline render time for WAV/MP3/FLAC vs. song length; encoding time; peak memory | `src/audio/renderer.ts` |
| 13 | **Page load** | Bundle size; time until the page is usable; standard sound list fetch | In an unminified measurement build, the index and vendor chunks are 5.3 MB and 6.7 MB (1.1 MB and 1.3 MB gzipped). |
| 14 | **The editor** | Delay between a keypress and the update in large scripts; autocomplete; blocks mode (Droplet) | The editor shares the main thread with the DAW, so DAW cost shows up as typing lag. |
| 15 | **The sound browser** | Rendering and filtering ~5,000 sounds; time to start a preview | |
| 16 | **The CAI assistant** (if shipped) | Cost of analyzing scripts after each run | Behind `ES_WEB_SHOW_CAI`. |

### Guardrails

| # | What | Metric | Why |
|---|---|---|---|
| 17 | **Output correctness** | Offline render of fixed scripts compared with reference audio: no clipping, NaN or silence; difference from the reference within a tolerance | Every performance fix has to show it didn't change the sound. The effect refactors (`effect-refactors.md`) need this most. |
| 18 | **Accessibility cost** | Screen reader and tab order with thousands of clips; cost of building aria labels | Aria strings were ~70% of each `Clip` render (experiment 14), so accessibility and performance are linked. |

### Across the matrix

| # | What | Notes |
|---|---|---|
| 19 | **Devices and browsers** | Chromebook (the main target device), a mid-range Windows laptop, Safari, Firefox. So far everything was measured on an Apple Silicon Mac in Chromium. |
| 20 | **Background tabs** | Timers are throttled to 1 s; checks that a lookahead clip scheduler (`clip-playback.md`, finding 1) still keeps up. |
| 21 | **Development vs. production builds** | React development mode inflated the numbers in experiment 13. Benchmarks should use a production build (non-minified for profiling). |

---

## Open questions for the design

- **What is it for?** A one-off ranking (as in experiments 9-14), a regression check in CI, or both. CI suits
  offline, deterministic measurements (offline render time, component time in a fixed build). Real-time dropouts
  need real hardware.
- **Which baseline?** `main`, or a fixed release, so results from different branches can be compared.
- **Which reference scripts?** A small fixed set, for example: `typical_song.py`, `heavy_song.py`,
  `visual_load.py`, one live-coding slice script, and one effect-heavy script. They need to be deterministic;
  `selectRandomFile` currently ignores Python's `seed()` (it uses JS `Math.random()`).
- **Where do results go?** One JSON file per run (as in `bench/*-results-*.json`), plus a comparison table or a
  dashboard over time.
