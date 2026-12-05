# EarSketch Performance Benchmark Setup

A benchmark setup for EarSketch's main audio features. The [focus](#focus-the-main-audio-features) section is the
scope we chose; the [full list](#what-to-observe) below it is the original brainstorm, kept for later. Builds on
the audio performance work in `process.md` (experiments 1-14).

Contents:

- [Focus: the main audio features](#focus-the-main-audio-features)
  - [A. Script running](#a-script-running)
  - [B. Audio preparation](#b-audio-preparation)
  - [C. Audio rendering and playback](#c-audio-rendering-and-playback)
  - [D. DAW rendering during playback](#d-daw-rendering-during-playback)
  - [E. What interrupts the audio](#e-what-interrupts-the-audio)
  - [Reference scripts](#reference-scripts)
- [What to observe](#what-to-observe) (full brainstorm)
- [Open questions for the design](#open-questions-for-the-design)

Units used below: **audio-thread ms per second of audio** (10 ms/s = 1% of one core) for render cost, and
**main-thread busy %** and **longest task** for page responsiveness, as in `daw-measurements.md`.

---

## Focus: the main audio features

Five areas, from pressing Run to hearing the song while the DAW plays along. "Audio processing" is split in two:
preparing audio on the main thread after a run (B), and rendering it on the audio thread (C).

### A. Script running

| Measure | How |
|---|---|
| Execution time (Skulpt for Python, JS-Interpreter for JavaScript) vs. number of API calls | `es:execute` performance measure; CPU profile of one Run (`scripts/profile-run.js`) |
| Time in the API layer (`passthrough.ts`) vs. the interpreter | same profile, by file |
| Longest main-thread task during the run | trace (as in `scripts/daw-scenarios.js`, "run") |

Scripts: the reference set, plus a generated series with 100 / 1,000 / 10,000 API calls, in Python and JavaScript.

### B. Audio preparation

What `postRun` does between the script finishing and the song being playable, by step:

| Step | Measure | Known so far |
|---|---|---|
| Sound loading and decoding | time, cold (first run) vs. cached | not measured |
| Slicing | time, buffers made | ~10 ms per 500 slices (experiment 5) |
| Time-stretching | time per clip and per second of audio; main thread vs. worker | ~1 ms per slice, 43% of a slice-heavy run (experiment 5); worker branch exists |
| `checkOverlap` | time vs. clip count | O(n²) when clips don't overlap: 738 ms for 25,600 (experiment 13) |
| Waveform preparation | time | 35-51 ms per run (experiment 14); ~15x faster possible |

Needs per-step `performance.measure` marks inside `postRun` (today there's one total, `es:postRun`).

### C. Audio rendering and playback

Audio-thread cost, measured two ways that check each other:

| Measure | How |
|---|---|
| Render cost of a whole song, in ms per second of audio | offline render of the reference scripts through the real player code (deterministic, CI-friendly) |
| Dropouts in real time | `AudioContext.playbackStats` (Chrome) while playing each reference script for 30 s: dropouts per second, % of time |
| Headroom | largest track count (or song copies) each script plays without dropouts |
| Cost by part | clip sources alone (`bench/clip-bench.html`), each effect (`bench/effect-bench.html`), looping (`bench/loop-bench.html`) |
| Looping | the same song looped vs. played once: cost while looping, gaps or doubles at the loop point |

### D. DAW rendering during playback

| Measure | How |
|---|---|
| Main-thread busy %, longest task, frames per second while playing | `scripts/daw-scenarios.js` ("playing") |
| Where the time goes: `Clip` and other components, `t()`, React itself, style/layout/paint | same, CPU profile and trace |
| The same while the user hovers, scrolls or edits during playback | add combined scenarios: playing + hover, playing + scroll, playing + typing in the editor |

Known so far (experiment 14): `Clip` re-renders dominate; 25% busy for a typical song, 66% for ~1,000 clips,
saturated at 25,600.

### E. What interrupts the audio

Web Audio renders on its own real-time thread, so a busy page doesn't stop the audio directly. These can still
cause dropouts, gaps or late notes, and each needs its own test:

| Way the audio can be interrupted | Test | Status |
|---|---|---|
| **CPU contention.** On 2-4 core devices the main thread, compositor and GPU process compete with the audio thread for cores. | Play a song that loads the audio thread to ~50-70%, then add heavy main-thread work (DAW interactions from D, a re-run, a synthetic busy loop); compare dropouts with and without it. On a Chromebook; the Mac's many cores hide it. | untested |
| **Graph changes on the main thread.** Building or tearing down big graphs (thousands of `connect`/`start` calls at Play, seek, re-run) takes the audio graph lock. Whether that stalls the audio thread in Chromium is unknown. | Count dropouts in the second around Play, seek and re-run, for small vs. large graphs (`heavy_song`, `visual_load`). | untested |
| **Late timers.** Loop handovers (and, with the proposed lookahead scheduler, clip starts) run on main-thread timers, which a long task delays. | Block the main thread for 0.5 / 1 / 2 s right before a loop point or re-run; check the output for gaps or doubles (offline-recorded output or a `MediaStreamDestination` tap). | untested; today's up-front scheduling protects clips but not handovers |
| **Work moved onto the audio thread.** Clip sources waiting to start cost ~0.07 ms/s each; the pitchshift worklet runs there too. | Covered by C. | measured (experiments 9, 11, 13) |

The output of this section is a table per device: which main-thread activities cause dropouts at which audio load.

### Reference scripts

| Script | Size | Exercises |
|---|---|---|
| `typical_song.py` | 237 clips, 10 tracks, VOLUME + one REVERB + one DELAY | the common case |
| `heavy_song.py` | ~1,000 clips, two REVERBs | DAW rendering, waiting sources |
| `visual_load.py` | 25,600 clips | extremes |
| `slice_stress.py` (seeded) | 500 slices, time-stretched | audio preparation, live coding |
| `stress.py` (seeded, N tracks of REVERB) | adjustable | audio-thread load for E |
| a JavaScript version of `typical_song` | | script running in JS-Interpreter |

They have to be deterministic: `selectRandomFile` uses JS `Math.random()` and ignores Python's `seed()`, so
`stress.py` and `slice_stress.py` need fixed sound choices first.

---

## What to observe

The original brainstorm. The focus above takes the core items (1-9, 11, 17 as a guardrail) and leaves the rest for later.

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
