# Audio Playback Performance: Process Log

Chronological log of steps, measurements, and results. See `plan.md` for hypotheses and plan.

## 2026-11-30: Setup

- Created branch `audio-playback-perf` off `main`.
- Moved the coworker's `tests/performance_test.py` to `scripts/performance_test.py`.
- Added `scripts/instrument.js` (Playwright init script) and `scripts/stress.py` (seeded stress script).
- Added `scripts/pw.sh`, shell helpers (`es_open`, `es_load`, `es_run`, `es_play`, `es_probe`, ...)
  for driving the app from a headed `playwright-cli` session (`-s=claude-earsketch`).
- Environment: `main`'s dev server on :8889 (`port=8889 npx vite --port 8889`, dev API), Chrome 158 on
  macOS. Chrome exposes `AudioContext.playbackStats`, so underruns (audible dropouts) are measured directly.

## 2026-11-30: Experiment 1, live-coding leak (CONFIRMED)

Setup: `stress.py` with `TRACKS=20`, `EFFECT="REVERB"`, `SOUNDS=100`. Loop on, play, then re-run every ~4 s
for 12 runs, probing after each run.

| after | running ConstantSourceNodes | DelayNodes created | Biquads created | underrun events | underrun duration (s) |
|---|---|---|---|---|---|
| first play | 320 | 320 | 680 | 0 | 0 |
| run 1 | 640 | 640 | 1360 | 703 | 3.8 |
| run 3 | 1440 | 1440 | 3060 | 2879 | 15.4 |
| run 6 | 2560 | 2560 | 5440 | 6443 | 34.5 |
| run 9 | 3680 | 3680 | 7820 | 9815 | 52.5 |
| run 12 | 4800 | 4800 | 10200 | 13382 | 71.6 |

- Running `ConstantSourceNode`s grow by 320-480 per re-run and **never decrease**. Clip
  `AudioBufferSourceNode`s do end normally (they never show up as running).
- One graph with 20 reverbs plays cleanly (0 underruns). The first re-run (2 live graphs) already underruns.
- The output tap showed **no NaN/Infinity samples** at any point, and `context.state` stayed `"running"`.

Pause test (after the runs above): pausing leaves **all 5120 ConstantSourceNodes running**, and the
context keeps underrunning at ~137 events/s with nothing playing (~187/s while playing).

Conclusions:
- Hypothesis 1 (graphs leak) is confirmed. `clearAudioGraph` and `pause()` don't release effect graphs.
  Leaked graphs keep rendering on the audio thread indefinitely.
- The silence comes from sustained audio-thread overload (hypothesis 4a), not NaN poisoning (4b) or a
  broken context state (4c). This explains "only a reload helps" and why later scripts are affected too.
- On a slower Chromebook the same leak reaches overload after fewer re-runs.
- Note: `currentTime` is not a reliable load metric here (it jumps during underruns). Use the underrun rate.

## 2026-11-30: Experiment 2, per-effect cost

### 2a. Real-time single play (fresh page per measurement, no loop)

`es_measure TRACKS=n EFFECT=...`: reload, run once, play, measure underruns over 5 s.
`underrun fraction` is the share of wall time spent in underrun (1.0 = no audio).

| effect | 20 | 40 | 60 | 80 |
|---|---|---|---|---|
| NONE | 0 | 0 | 0 | 0 |
| DELAY | 0 | 0 | 0 | 0 |
| CHORUS | 0 | 0 | 0 | 0 |
| REVERB | 0 | 0 | 0.31 (58 underruns/s) | 1.00 (187/s) |

Reverb's limit on this machine is between 40 and 60 tracks, which matches the coworker's 60-65 result.
Chorus didn't fail at 80 here. The coworker's chorus failures were likely on a slower machine or affected
by leaked graphs from earlier runs.

### 2b. Offline render cost per effect instance

`es_offline TRACKS=40 EFFECT=...` imports `src/app/runner.ts` and `src/audio/renderer.ts` from the Vite
dev server, runs `stress.py`, and times `renderBuffer` (12.76 s of audio). The baseline with no effects
is 144 ms. Cost per instance = (render ms - 144) / 12760 / 40, expressed as the share of the real-time
audio budget one effect instance uses on this machine. One render each, so treat as roughly +/-10%.

| effect | render ms (40 tracks) | cost per instance | instances to saturate |
|---|---|---|---|
| REVERB | 6770 | 1.30% | 77 |
| PITCHSHIFT | 6535 | 1.25% | 80 |
| PHASER | 5133 | 0.98% | 102 |
| CHORUS | 3158 | 0.59% | 169 |
| FLANGER | 1682 | 0.30% | 332 |
| RINGMOD | 1394 | 0.24% | 408 |
| TREMOLO | 1387 | 0.24% | 411 |
| EQ3BAND | 1299 | 0.23% | 442 |
| DELAY | 1089 | 0.19% | 540 |
| COMPRESSOR | 1048 | 0.18% | 565 |
| FILTER | 844 | 0.14% | 729 |
| BANDPASS | 844 | 0.14% | 729 |
| DISTORTION | 813 | 0.13% | 763 |
| WAH | 775 | 0.12% | 809 |
| PAN | 681 | 0.11% | 950 |
| VOLUME | 466 | 0.06% | 1585 |

Observations:
- The offline estimate for REVERB (77 to saturate) is consistent with the real-time failure at 60-80.
  Real-time fails earlier because it has hard deadlines.
- Fixed overhead is large. VOLUME is a single `GainNode` doing useful work, but each instance costs about
  3x the entire 40-track no-effect baseline. The ~16 wrapper nodes (BYPASS/GAIN params with
  `ConstantSourceNode`s, inverters, bypass gains) dominate.
- REVERB, PHASER, and CHORUS are the heaviest of the built-in effects. Their cost lines up with biquads
  and delays whose params are driven at audio rate (hypothesis 2, not yet isolated).
  PITCHSHIFT is an AudioWorklet and is a separate case.
- Chromebook estimate: these numbers are from an Apple Silicon Mac. A low-end Chromebook CPU is plausibly
  3-5x slower on this single-threaded workload, so 20 reverbs (26% here) could be 80-130% there.
  Combined with the leak, a Chromebook could fail on the first or second re-run. Not verified yet.

## 2026-11-30: Experiment 3, slices during live coding

Instrumentation additions (`instrument.js`): every `AudioBuffer` created (constructor, `createBuffer`,
`decodeAudioData`) is counted with its byte size. Live buffers are tracked with a `FinalizationRegistry`,
read after a forced GC (`es_gc`, CDP `HeapProfiler.collectGarbage`). Main-thread long tasks (>50 ms) come
from a `PerformanceObserver`.

New script `scripts/slice_stress.py`, **unseeded** so every re-run makes new slice points, as live coding does.
Run in the browser as the new script `slicestress.py` (user `claude20261130`, saved).

### 3a. `insertMediaSection`: 500 random sections over 4 measures (loop = 12 s), loop on, 10 re-runs

| after | buffers created | live buffers (after GC) | live MB | JS heap MB | run ms | main-thread long tasks during run |
|---|---|---|---|---|---|---|
| run 0 | 1008 | 508 | 96 | 212 | 1500 | 991 ms max |
| run 1 | 2008 | 1008 | 185 | 316 | 1437 | 1018 ms |
| run 5 | 6008 | 3008 | 540 | 670 | 1395 | 979 ms |
| run 10 | 11008 | 5508 | 990 | 1141 | 1407 | 985 ms |

### 3b. `makeBeatSlice`: 8 tracks x 16 measures with random beat strings and slice starts, loop on, 6 re-runs

| after | buffers created | live buffers | live MB | JS heap MB | run ms |
|---|---|---|---|---|---|
| run 0 | 1741 | 874 | 74 | 343 | 1291 |
| run 3 | 7044 | 3526 | 284 | 584 | 1842 |
| run 6 | 12304 | 6156 | 495 | 796 | 1973 |

Findings:
- **Slice buffers leak (CONFIRMED).** Every slice with a new start/end creates a new `AudioBuffer` that is
  never released: ~93 MB per re-run for 3a and ~71 MB for 3b, with no plateau. The likely holder is
  `clipCache` in `src/app/postRun.ts`, a module-level `Map` that is never cleared. Both 3a and 3b go through
  it, because `makeBeatSlice` calls `insertMediaSection` (corrected: an earlier note attributed 3b to
  `audioLibrary.cache.sounds`; a console check found no `|SLICE` keys there after 3b). The other slice cache,
  transformed clips in `audioLibrary.cache.sounds` (`createAudioSlice`/`createAudioStretch`), is also only
  cleared on login/sound upload, but it wasn't measured. 3a creates 2 buffers per slice (slice, then
  time-stretched copy) and keeps 1.
  On a 4 GB Chromebook, ~1 GB after 10 re-runs is likely enough for memory pressure or a tab crash.
  `stress.py` didn't show this because it's seeded: identical slice points hit the cache every run.
- **No underruns and no running `ConstantSourceNode`s** in either variant (no effects). Slices don't load
  the audio thread. Clip `AudioBufferSourceNode`s end normally.
- **Each run blocks the main thread ~1 s** (slicing + time stretching in `postRun`). Loop passes themselves
  add no long tasks.

### 3c. DAW re-renders every clip on every frame (NEW finding)

During 3b the main thread was nearly saturated even between runs. Measured with ~1700 clips in the DAW:

| state | long tasks in 10 s | total long-task ms |
|---|---|---|
| playing | 117 | 8501 (85% of the time) |
| paused | 0 | 0 |

A 3 s CDP CPU profile during playback attributes ~1.77 s (50%) inclusive to `Clip` in `src/daw/DAW.tsx`.
Self time is spread across React (`jsxDEV`, `diffProperties`), `useSelector`, and i18next `t()` calls.

Cause: `playPosition` is React state on the root `DAW` component (`useState`, updated every animation frame
via `updatePlayPositionAndScroll`). Every update re-renders all `Track`s and `Clip`s, none of which is
memoized, and each `Clip` runs 7 `useSelector`s and several `t()` calls.

Impact: during playback, main-thread cost scales with clip count. This makes the editor sluggish while
live coding (typing, running) and would be much worse on a Chromebook. It doesn't directly cause audio
dropouts (audio renders on its own thread). Caveat: measured on the Vite dev build (React development mode);
production React is faster, but the per-frame O(clips) re-render remains.

### Updated fix list

1. Release effect graphs on stop/re-run (experiment 1).
2. Bound or clear the slice caches per run (`clipCache`; likely also transformed clips in `audioLibrary.cache.sounds`).
3. Stop per-frame re-rendering of the whole DAW: move `playPosition` out of `DAW` root state (e.g. into
   `Playhead`/`Header` via a subscription or ref), and/or memoize `Track`/`Clip`.
4. Reduce per-effect overhead (experiment 2).
5. The remaining items in `plan.md`.

## 2026-11-30: Experiment 4, loop mode doubles the effect graph (NEW)

Prompted by experiment 1: the first looped play already had 320 running `ConstantSourceNode`s, while
the same script without loop had 160.

`player.play()` pre-builds the next loop pass's entire graph as soon as the current pass starts
(`play(loopStart, ...)` inside the `playStart` timer), so in loop mode **two full graphs are live all
the time**: the playing one and the "upcoming" one, which waits up to a full loop length to start.

Setup: fresh page, `stress.py` with `TRACKS=40`, `EFFECT="REVERB"`, single run (no re-runs), 5 s of playback.

| loop | running ConstantSourceNodes | underruns/s | underrun fraction |
|---|---|---|---|
| off | 320 | 0 | 0 |
| on | 640 | 187 | 1.00 (silent) |

The idle upcoming graph costs about as much audio-thread time as the playing one, so loop mode halves the
effect capacity even before any leak. This is separate from the leak and would remain after a
`destroy()`-only fix. It supports reusing effect chains across loop passes instead of rebuilding them.

## 2026-11-30: Experiment 5, where run time goes (time-stretch vs. slicing)

### 5a. CPU profile of one Run

`scripts/profile-run.js` (run with `playwright-cli run-code --filename=...`) CPU-profiles one click of Run via
CDP at 100 us sampling and attributes samples to categories by call stack (inclusive, so categories nest).
Script: `slice_stress.py`, `MODE="SECTION"`, `SECTIONS=500`, `MEASURES=4`, unseeded (every run is a cold
`clipCache`), sound cache warm. `TEMPO=140` matches the `DUBSTEP_140` sounds, so nothing is time-stretched.
Three runs each:

| per run (ms) | TEMPO=80 (stretching) | TEMPO=140 (no stretching) |
|---|---|---|
| main thread busy | 1118-1246 (avg ~1170) | 602-633 (avg ~613) |
| time-stretch (`timestretch*`) | 469-563 (avg ~503) | 0 |
| of which Kali (WSOLA) | 373-447 | 0 |
| of which tempo map lookups | ~10 | 0 |
| slicing (`sliceAudioBuffer`) | 10-13 | 8-10 |
| fades (`applyEnvelope`) | 2 | 1-2 |
| Skulpt (script execution, incl. API calls) | ~321 | ~323 |
| DAW components / React | ~89 / ~169 | ~86 / ~164 |

(One 80 BPM profile reported `fixClips` = 0 while `postRun` and the stretch numbers were normal. Probably
a sampling or inlining artifact, so ignore that column for that run.)

- **Time-stretching is ~43% of a run's CPU and ~1 ms per slice, about 50x the cost of slicing.**
  Slicing and fades are negligible.
- Without stretching, script execution (Skulpt) is the largest cost (~320 ms for 1000 API calls) and
  React/DAW rendering is next.

### 5b. Whole-sound vs. per-slice stretching (option 4 estimate)

Console micro-benchmark with `timestretchBuffer` (`src/app/timestretch.ts`): the 6 distinct source sounds
from the run vs. 500 slices drawn with `slice_stress.py`'s distribution (start in [1, 3) measures, length
0.0625-0.3125 measures), target tempo 80, three alternating rounds:

| | audio stretched | time |
|---|---|---|
| per-slice (today) | 500 slices, 161.9 s total | 499-564 ms |
| whole sounds (option 4) | 6 sounds, 20.6 s total | 166-176 ms |
| slice copies alone | | 6-10 ms |

- With option 4, the first run would stretch ~170 ms instead of ~520 ms. Re-runs with new random
  slice points would hit the cache (keyed by sound + tempo), leaving only ~10 ms of copying. Estimated run
  CPU drops from ~1170 ms to ~620 ms per re-run (the 140 BPM figure).
- Per second of audio, whole-sound stretching costs ~2.6x more (~8.3 vs ~3.2 ms/s). Not investigated;
  possibly Kali scales worse than linearly with input length. So for scripts that take a short slice from
  each of many long sounds, a whole-sound stretch could cost more on the first run. A hybrid (stretch the
  whole sound only when its slices cover enough of it, or on second use) avoids that.
- Stretched whole sounds are small: these 6 at 80 BPM are ~12 MB total.

### Notes

- Open: the DAW showed 138 clips after this script, while buffer counts in experiment 3 imply all 500
  sections are sliced and stretched. Check whether clips that end up overlapped are processed for nothing.
- Console `import()` gotcha found here: after Vite hot-reloads a module (any `src` save), the app imports
  it as `/src/...?t=<timestamp>`, even after a page reload, until the dev server restarts. A console
  `import("/src/app/runner.ts")` then loads a **second copy**, and `runner.run` fails with
  "Called getSourceLines() outside of script execution". 5b read clips from the Redux store instead.
  Documented in the testing guide.

## 2026-11-30: Debug panel, and a correction to clip-source counting

Added a live **Debug** panel in the east pane (`src/debug/Debug.tsx`, replacing `<Curriculum />` in
`src/ide/IDE.tsx` on this branch). It polls once per second and shows:
- **Audio thread:** context state, underruns/s, time in underrun, latency (`playbackStats`).
- **Audio graph:** running `ConstantSourceNode`/`OscillatorNode`/clip sources, the player's live graphs
  (tracks/effects/clips), nodes created.
- **Memory:** live AudioBuffers, `clipCache`, sound cache, JS heap.
- **Main thread:** long-task busy %, FPS.
- **Last run:** execute vs. post-run time.

The instrumentation lives in `src/debug/debugStats.ts` (installed on import). `runner.run` now records
`performance.measure` entries `es:execute`/`es:postRun`, and `postRun.ts` exports `getClipCacheStats()`.

**Correction.** `AudioBufferSourceNode` declares its own `start(when, offset, duration)`, which shadows
`AudioScheduledSourceNode.prototype.start`. Both `instrument.js` and the first version of `debugStats.ts`
only patched the base class, so **clip sources were never counted**. The earlier statements in experiments
1 and 3 ("clip `AudioBufferSourceNode`s end normally / never show up as running") were an artifact of that,
not a measurement. Both files now patch every prototype that owns `start`.

Re-measured with the fix (`stress.py`, 20 reverb tracks, loop on, 3 re-runs):

| after | running clip sources | running ConstantSourceNodes | player graphs: tracks / effects / clips |
|---|---|---|---|
| play | 293 | 320 | 42 / 40 / 346 |
| re-run 1 | 210 | 640 | 42 / 40 / 259 |
| re-run 2 | 324 | 1120 | 42 / 40 / 346 |
| re-run 3 | 284 | 1440 | 42 / 40 / 304 |
| paused | 0 | 1440 | 0 / 0 / 0 |

Clip sources stay bounded (about the clips in the current + upcoming graphs) and drop to 0 on pause:
**they don't leak**, so the original conclusion holds and is now measured. Only effect sources leak. The
player itself references just 2 graphs (42 tracks = 2 x 21); the leaked graphs are unreferenced but still
running.

## 2026-11-30: Simplified Debug panel; instrumentation overhead; corrections

### Panel reduced to five stats

Each stat has a status color and a one-line explanation; raw counters moved into a collapsed "Details":

| Stat | What it means | Problem it tracks |
|---|---|---|
| **Audio**: OK / Crackling / Silent, with dropouts/s and % of time | underruns from `playbackStats` | audio-thread overload |
| **Effect graphs running** vs. "player needs N" | live effect graphs, counted by grouping `ConstantSourceNode`s started in the same task (each `player.play()` builds a graph synchronously); N = graphs the player references | 1 (leak), 4 (loop doubling) |
| **Slice cache** MB / slices | `clipCache` size | 3 |
| **Page busy** % | main-thread long tasks over the last 5 s | 5 |
| **Last run** s, with script vs. audio prep | `es:execute` / `es:postRun` measures | 4 |

Verified in a dedicated session (`claude-earsketch-perf`, no `instrument.js`), `stress.py` 20 reverb tracks,
loop on, re-run every ~4 s:

| after | Audio | Effect graphs running (needed) | Slice cache |
|---|---|---|---|
| play | OK, 0 dropouts/s | 2 (2) | 19 MB, 186 slices |
| re-run 1 | Silent, 187/s | 4 (2) | 35 MB |
| re-run 4 | Silent, 193/s | 10 (2) | 72 MB, 701 slices |
| paused | Silent, 185/s | 10 (0) | 72 MB |

Each re-run leaks **two** graphs (the new current pass plus its pre-built next pass), and four live graphs of 20
reverbs (80 reverbs) is past the single-play limit, so the first re-run already goes silent.

### Instrumentation overhead

- **Audio thread:** `debugStats.ts` adds no audio nodes; it only wraps constructors and `start()` on the
  main thread, so it adds no audio-thread work. (`instrument.js`, Playwright only, adds one `AnalyserNode` tap.)
- **Main thread:** CPU profile, 10 s of looping playback with the panel open: everything under
  `src/debug/` (sampling, rendering, frame counter, counter bumps in wrapped `start()`) = **40 ms, ~0.4%**.
- Underruns seen in the panel come from the leaked graphs, not from the instrumentation.

### Corrections and environment notes

- **Seeded `stress.py` is not deterministic.** `selectRandomFile` uses JS `Math.random()`
  (`src/api/passthrough.ts`), which Python's `seed()` doesn't affect, so each run picks different sounds. The
  slice cache grows with `stress.py` too (186 -> 701 slices over 4 re-runs). The earlier statement that
  "`stress.py` didn't show this because it's seeded" was wrong. The per-effect measurements are
  unaffected in kind but carry some run-to-run variation from sound choice. Separately, students may expect
  `seed()` to make `selectRandomFile` repeatable.
- **Session collision (results discarded).** From ~2:03 PM another Claude session drove the same
  `playwright-cli` session (`claude-earsketch`) and ran its own dev server on :8890 from a worktree under
  `.claude/worktrees/`. That worktree also made Vite (watching the whole repo) clear its dependency cache
  and serve mismatched React chunks. An attempted A/B of 60-reverb dropouts with/without `instrument.js` and a
  first panel profile from that window were invalid and are not reported. Mitigations: dedicated
  session name, check `location.href`, and run Vite with `.claude/` excluded from watching
  (a wrapper config with `server.watch.ignored: ["**/.claude/**"]`).

## 2026-12-01: Experiment 6, leak demo/benchmark script; leaked graphs only cost CPU while ringing

Setup: worktree `../earsketch-webclient-audio-perf` on this branch, dev server :8891, `playwright-cli` session
`claude-earsketch-perf` (guarded helper), logged in as `claude20261130` (script saved as `leakdemo.py`).

`scripts/leak_demo.py`: 1 measure at 200 BPM, `TRACKS` tracks each with VOLUME + REVERB, fixed sound, no randomness.
Loop on + Play, no re-runs. **Every loop pass leaks one graph** (the player builds the next pass and clearAudioGraph
doesn't release the old one), so the leak happens without any user action.

| TRACKS | first dropouts | Silent | leaked graphs by then | recovered after Pause |
|---|---|---|---|---|
| 8 | never in 30 s | never | 27 | n/a |
| 15 | 5 s | 6 s | 6 | 22 s |
| 20 | 4 s | 5 s | 5 | 23 s |
| 25 | 3 s | 4 s | 4 | ~15 s |

**Correction: leaked graphs don't cost CPU forever.** Their nodes are never released (the
ConstantSourceNodes keep running, so the panel still counts them), but their audio-thread cost lasts only while
their effect tails ring. After that Chrome stops processing nodes whose input has stayed silent. Evidence: 27 leaked
8-reverb graphs (216 reverbs) caused no dropouts, and after Pause the 15-25 track runs recovered **on their own**
after ~15-23 s while still counting 4-8 leaked graphs. Recovery is slow because while overloaded the audio thread
renders less audio per wall-clock second, so tails take longer to decay.

Revised mechanism for "garbles, pops, then silence": during looping/live coding a graph leaks on every pass and
re-run, and their ringing tails overlap. Once the overlap passes the audio budget, rendering slows, which stretches
the tails further, so it stays overloaded as long as the user keeps playing. Earlier statements that pause
"changes nothing" and "only a reload helps" were based on measurements taken within seconds of pausing. Waiting
~20 s paused also recovers, but users who keep looping or re-running never reach that point.

Benchmark: with `TRACKS = 15`, seconds from Play until Silent (6 s today). Fixed = never Silent, graphs stay at 2,
and Pause goes quiet immediately. Updated the Debug panel's "Effect graphs running" help text accordingly.

## 2026-12-01: Experiment 7, what constant parameters would save

Question: how much do the control-signal nodes (2 `ConstantSourceNode`s + 1 gate per parameter, from `makeParam`)
and the bypass/wet-dry wrappers cost, compared with setting parameters as plain values?

Node breakdown per `leak_demo.py` track (counted from `effectlibrary.ts`/`common.ts`):

| | real DSP | wrapper gains | control nodes (CSN + gates) |
|---|---|---|---|
| VOLUME | 1 | 5 | 6 (2 params) |
| REVERB | 37 (8 combs x delay/lowpass/feedback, 8 allpass, routing) | 8 | 12 (4 params) |
| track gain | 1 | | |
| total ~70 | 39 | 13 | 18 (12 of them always-running sources) |

Swapping control nodes for plain values removes ~26% of nodes and all 12 always-running sources per track;
also slimming the wrappers gets to ~40 nodes (~40% fewer).

CPU: offline render in the page (no app changes), 15 instances, 10 s of stereo noise each, 3 rounds. The app's
`ReverbEffect`/`VolumeEffect` (imported from `src/audio/effectlibrary.ts`) vs hand-built equivalents with plain
parameter values (Freeverb copied from the app with the same defaults, plain 0.5/0.5 wet/dry):

| variant | render ms (3 rounds) | minus baseline |
|---|---|---|
| baseline (sources only) | 24, 20, 21 | 0 |
| app VolumeEffect | 131, 131, 128 | ~108 |
| plain GainNode | 24, 19, 21 | ~0 |
| app ReverbEffect | 1949, 1878, 1758 | ~1840 |
| plain-parameter reverb | 1395, 1338, 1277 | ~1315 |

- VOLUME's entire cost is plumbing: ~100% saved.
- REVERB: ~28% saved. Most of its cost is real DSP (8 feedback comb filters + 8 allpass filters), so a cheaper
  reverb needs a different algorithm (e.g. `ConvolverNode` or a single AudioWorklet), not just constant parameters.
- Per instance: reverb ~1.23% -> ~0.88% of the real-time budget; a leak_demo track (VOLUME + REVERB) ~1.3% -> ~0.9%.
- Constant parameters only cover unautomated parameters. Automated ones can schedule directly on the real
  `AudioParam` (see "Design: effect chain reuse" in plan.md), and live bypass then needs a different mechanism.

## 2026-12-01: Experiment 8, slice-leak crash script

`scripts/slice_crash.py` (saved to `claude20261130` as `slicecrash.py`): unseeded random `insertMediaSection`
slices of one 2-measure 140 BPM loop, re-run repeatedly without playback.

| setting | per run | run time |
|---|---|---|
| TEMPO 45 (every slice time-stretched ~3x), 400 slices | ~0.7 GB | ~9 s (audio prep ~8.5-9 s) |
| TEMPO 140 (slices only copied), 2000 slices | ~1.15 GB | ~4-7 s (mostly Skulpt: ~3.2 s for 2000 API calls) |

With TEMPO 140 / 2000 slices, 8 runs (~55 s) reached a 9,263 MB slice cache and 9,442 MB JS heap (16,000 slices).
Chrome on this Mac had **not** crashed, so the stop was deliberate. Reloading freed it (heap back to 271 MB).
A 4 GB Chromebook should run out within a few runs, which still needs checking on a device.

Side observations:
- Time-stretching long slices is slow: ~13 ms per second of input audio, vs ~3 ms for short slices in
  experiment 5. This is consistent with stretch cost growing faster than input length.
- 2000 `insertMediaSection` calls took ~3.2 s of script execution vs ~0.32 s for 1000 calls in experiment 5,
  so the API calls may cost more than linearly in the number of clips (not investigated).

## 2026-12-01: Experiment 9, effect and node cost benchmark

New page `bench/effect-bench.html`, served by the dev server at
`/tests/manual/audio-performance/bench/effect-bench.html` (options `?n=20&seconds=20&reps=5&nodes=1&effects=1`).
Unlike 2b it skips the runner and the script: it builds the effect classes from `effectlibrary.ts` directly,
the way `buildEffectGraph` does for a script that sets the default parameter once. Each case puts N = 20 copies
in parallel behind one looping stereo noise source in an OfflineAudioContext, renders 20 s of 44.1 kHz audio,
and reports the median of 5 renders (after a warm-up), minus a source-only baseline (~6 ms), divided by N.
The unit is **render-thread ms per second of audio for one copy**, so 10 ms/s = 1% of one core.
Raw numbers: `bench/results-2026-12-01-mac.json`, plus `bench/results-2026-12-01-mac-nodes-lfo.json` for a
nodes-only rerun that added the LFO-driven cases (Apple Silicon Mac, Chrome 158). A 4-copy, 2 s smoke
run gave the same ranking within ~5%.

### 9a. Effects

| Effect | Nodes | ms per audio second | Copies per core | 2b (share of budget) |
|---|---|---|---|---|
| PITCHSHIFT | 18 | 18.2 | 55 | 1.25% |
| REVERB | 57 | 11.7 | 85 | 1.30% |
| PHASER | 34 | 9.3 | 108 | 0.98% |
| CHORUS | 65 | 7.4 | 135 | 0.59% |
| EQ3BAND | 35 | 4.2 | 237 | 0.23% |
| FLANGER | 27 | 2.9 | 348 | 0.30% |
| RINGMOD | 25 | 2.6 | 392 | 0.24% |
| TREMOLO | 25 | 2.5 | 404 | 0.24% |
| COMPRESSOR | 15 | 2.4 | 414 | 0.18% |
| BANDPASS | 24 | 2.2 | 459 | 0.14% |
| FILTER | 21 | 2.1 | 477 | 0.14% |
| WAH | 18 | 1.9 | 523 | 0.12% |
| DELAY | 22 | 1.8 | 560 | 0.19% |
| DISTORTION | 17 | 1.4 | 721 | 0.13% |
| PAN | 16 | 1.1 | 913 | 0.11% |
| VOLUME | 12 | 0.8 | 1296 | 0.06% |

### 9b. Single node types

Processing nodes run as N parallel copies fed by the source. The "audio-rate" cases share one
`ConstantSourceNode` driving that parameter on every copy (a constant signal, as `makeParam` produces). The
"LFO-driven" cases share one oscillator, so the value changes every sample (as in PHASER, CHORUS, FLANGER, TREMOLO).
LFO rows are from the rerun; the other rows agreed with the first run within 3%.

| Node | ms per audio second | Copies per core |
|---|---|---|
| AudioWorkletNode (pitchshifter) | 17.0 | 59 |
| BiquadFilterNode, LFO-driven frequency | 1.98 | 506 |
| DynamicsCompressorNode | 1.97 | 509 |
| BiquadFilterNode, audio-rate frequency | 0.77 | 1296 |
| BiquadFilterNode, fixed | 0.59 | 1686 |
| OscillatorNode | 0.35 | 2903 |
| DelayNode, LFO-driven delayTime | 0.30 | 3289 |
| DelayNode, audio-rate delayTime | 0.26 | 3842 |
| DelayNode, fixed | 0.22 | 4577 |
| WaveShaperNode | 0.20 | 5025 |
| GainNode, LFO-driven gain | 0.11 | 8772 |
| ChannelMergerNode (2 in) | 0.11 | 9112 |
| GainNode, audio-rate gain | 0.09 | 10870 |
| GainNode, fixed | 0.055 | 18100 |
| ConstantSourceNode | 0.05 | 19900 |
| AudioBufferSourceNode (stereo) | 0.05 | 19802 |

### Observations

- **PITCHSHIFT is the most expensive effect per copy**, slightly ahead of REVERB (2b, a single render each,
  had them in the other order, within its +/-10%). Almost all of it is the worklet: one pitchshifter node alone
  costs 17.0 of PITCHSHIFT's 18.2 ms/s.
- The ranking otherwise matches 2b: PITCHSHIFT and REVERB, then PHASER and CHORUS, then everything else at
  under a quarter of REVERB. The absolute numbers are about 0.9-1.3x 2b's, except **EQ3BAND, which is ~1.8x**
  here. That's not explained yet; 2b set EQ3BAND through `stress.py`, here only its default param is set.
- **Node costs add up.** VOLUME (8 gains + 4 constant sources) predicts 8 × 0.07 + 4 × 0.05 = 0.76 ms/s against
  0.77 measured. The cheap effects (VOLUME through FILTER) are mostly this plumbing.
- **A biquad whose frequency changes every sample costs 3.3x a fixed one** (1.98 vs 0.59 ms/s), because
  Chrome recomputes the filter coefficients per sample. With that, PHASER adds up: 4 LFO-driven allpass
  filters (7.9) + delay, LFO, 12 constant sources and ~16 gains (~2.3) ≈ 10.2, against 9.3 measured.
  PHASER is expensive because its LFO really does sweep 4 filters, not because of the wrapper.
- **A constant audio-rate signal is cheap.** Driving a biquad with a `ConstantSourceNode` adds only ~30%
  (0.59 → 0.77), not the 3.3x of a changing signal. Chrome appears to detect a signal that is constant
  across the 128-sample block and compute the coefficients once. So `makeParam`'s constant sources mostly cost
  their own **extra nodes** (sources, gates, inverters), not per-sample parameter math. Automation ramps, which
  change every sample, would pay the full per-sample price while they run. This revises hypothesis 2 and the
  "expensive" note on biquad params in effect-graph.md section 4.
- A compressor node is ~3x a biquad, so COMPRESSOR (15 nodes) costs more than FILTER (21).
- Caveat: offline rendering has no deadlines. Real-time playback fails before 100% of a core
  (REVERB failed at 60-80 copies in real time, vs. 85 per core here).
- Harness note: each OfflineAudioContext loads its own copy of the pitchshift WASM worklet. After many contexts,
  Chrome sometimes failed to register the processor and the node constructor threw. The page now loads the
  worklet only for the pitchshift cases and retries on a fresh context.

## 2026-12-01: Experiment 10, amplitude: what happens when many loud tracks are summed

Question: many sounds (e.g. the `DUBSTEP_BASS_WOBBLE_` folder) are mastered close to full scale. What does
Web Audio do when a script stacks several of them at full volume?

Tool: `bench/amplitude.js`, imported into the running app (`await import("/tests/manual/audio-performance/bench/amplitude.js")`).
`soundLevels(prefix)` and `librarySample(n)` decode sounds and report peak/RMS. `mixSweep` runs a generated
script (N tracks, one `fitMedia` each, 4 measures at 140 BPM) and renders it twice:
- **live**: the real-time playback graph (`playTrack` as `player.ts` wires it, master volume at its default 0 dB), rendered offline;
- **export**: `renderBuffer`, which is what WAV/MP3/FLAC export uses.

Results JSON: `bench/amplitude-results-2026-12-01.json`.

### How the code handles level

- **Inside the graph nothing clips.** Web Audio sums in 32-bit float. Track gains, the mix gain and the master
  gain are all 1 (the DAW volume slider maxes out at 0 dB), so N tracks peak at up to N times a single sound.
  The live renders below reached +22 dBFS (12.6x full scale) with no error and no warning.
- **Live playback has no limiter.** `player.ts` connects the master `out` gain straight to `context.destination`.
  Anything over +/-1 is clipped at the output. In Blink's realtime destination code, samples are passed to the
  device unclamped (`audio_destination.cc`, `realtime_audio_destination_handler.cc`). The hard clip happens
  in the platform output layer or the DAC, and full scale can't be exceeded either way. I modeled live playback
  as a hard clip at +/-1. The exact clip point (Chrome media layer vs. CoreAudio) wasn't verified.
- **Exports get a "limiter" that playback doesn't.** `renderBuffer` passes `useLimiter = true` to `playTrack`,
  which inserts a `DynamicsCompressorNode` on the mix (threshold -1 dB, knee 0, attack 0, release 0.1 s,
  `ratio = 10000`). The spec caps ratio at 20 (verified: Chrome reads back 20), so it's a 20:1 compressor, not a
  brick wall. Its output can still exceed full scale, and the export encoders then hard-clip
  (`floatToInt16` clamps to +/-1). It sits before the mix track's (track 0) effects (there's a TODO about this),
  so master effects can push the level up again after it.

### 10a. Source levels

`DUBSTEP_BASS_WOBBLE_001`-`046`: peaks -0.3 to -6.8 dBFS (not exactly 1.0, but most within 4 dB), RMS -10.7 to
-20 dBFS. These are very dense sounds (crest factor ~11 dB).

Random sample of 120 standard sounds: median peak -5.8 dBFS, **25% peak within 1 dB of full scale**, 35% within
3 dB. RMS median -24.9, upper quartile -17.7, loudest -8.9 (`ELECTRO_STARLEAD_001`). So hot sounds are common
across the library, not just in the dubstep folder.

### 10b. Mix sweeps

"over" = share of samples beyond +/-1 (changed by the final hard clip). "clip distortion" = energy the hard clip
removes, relative to the signal. Around -20 dB it's clearly audible crunch; below about -50 dB it's inaudible.

**N copies of `DUBSTEP_BASS_WOBBLE_001`, in phase (worst case):**

| N | live peak | live RMS | live over | live clip distortion | export peak | export over | export clip distortion |
|---|---|---|---|---|---|---|---|
| 1 | -2.2 dB | -13.2 | 0% | none | -1.6 dB | 0% | none |
| 2 | +3.8 dB | -7.2 | 1.8% | -28 dB | +0.5 dB | 0.11% | -55 dB |
| 4 | +9.9 dB | -1.1 | 27% | -10 dB | +1.5 dB | 0.77% | -38 dB |
| 8 | +15.9 dB | +4.9 | 56% | -4 dB | +2.6 dB | 1.7% | -31 dB |
| 16 | +21.9 dB | +10.9 | 75% | -2 dB | +3.8 dB | 2.9% | -26 dB |

**N different wobble sounds (001, 002, ...):**

| N | live peak | live RMS | live over | live clip distortion | export peak | export over | export clip distortion |
|---|---|---|---|---|---|---|---|
| 1 | -2.2 dB | -13.2 | 0% | none | -1.6 dB | 0% | none |
| 2 | +1.8 dB | -11.1 | 0.02% | -51 dB | +0.2 dB | 0% | -76 dB |
| 4 | +5.3 dB | -9.2 | 0.42% | -31 dB | +0.7 dB | 0.03% | -59 dB |
| 8 | +6.7 dB | -5.9 | 4.8% | -19 dB | +1.0 dB | 0.17% | -47 dB |
| 16 | +10.2 dB | -2.5 | 18% | -12 dB | +1.6 dB | 0.38% | -41 dB |

**A plausible song: loud sounds from different folders** (`RD_UK_HOUSE_MAINBEAT_21`, `RD_ROCK_POPELECTRICBASS_22`,
`ELECTRO_STARLEAD_001`, `TECHNO_MAINLOOP_004`, `DUBSTEP_BASS_WOBBLE_001`, `RD_ROCK_POPELECTRICBASS_13`):

| N | live peak | live RMS | live over | live clip distortion | export peak | export over | export clip distortion |
|---|---|---|---|---|---|---|---|
| 1 | 0.0 dB | -10.3 | 0% | none | -0.1 dB | 0% | none |
| 2 | +5.3 dB | -7.0 | 3.9% | -19 dB | +0.7 dB | 0.11% | -57 dB |
| 4 | +11.0 dB | -4.1 | 10% | -12 dB | +1.5 dB | 0.21% | -45 dB |
| 6 | +11.9 dB | -2.7 | 16% | -11 dB | +1.8 dB | 0.33% | -42 dB |

Listening files (scratchpad, not committed): the 4-sound mix through the live path vs. export, plus one track alone.

### Observations

- **Live playback distorts with as few as 2 loud tracks.** Drums + bass already clip 4% of samples with
  -19 dB of clip distortion. At 4 tracks it's 10% and -12 dB, which is plainly crunchy. Identical sounds stacked
  in phase are worst: 4 copies clip 27% of samples, 16 copies turn it into a near square wave (75%).
- **Different sounds clip less than copies**, because their peaks don't line up. Even so, level still grows about
  +3 dB per doubling of tracks (RMS), and peaks grow faster.
- **Export sounds different from playback.** The export compressor holds RMS near -8.5 dBFS whatever N is, and
  keeps clip distortion at -40 to -60 dB. So a student hears a crunchy mix in the browser and downloads a
  cleaner, quieter one (or the reverse surprise). It isn't a brick wall: export peaks still reach +1.5 to +3.8 dB
  and are hard-clipped by the encoder, mildly.
- **The master volume slider helps live playback**, because the clip happens after it. But it starts at its
  maximum (0 dB) and is React state, so it's back at 0 dB after every page load (it is re-applied on each play).
  Per-track `setEffect(VOLUME, GAIN, -x)` also works but students rarely use it.
- **Fix options (not implemented):**
  1. Put the same mix-bus limiter on live playback, so playback matches export (one `DynamicsCompressorNode`,
     ~2 ms/s from experiment 9, negligible). Better still, put it after the mix track's effects, as the TODO says.
  2. Make it an actual limiter. `DynamicsCompressorNode` can't do more than 20:1. Options: a lower threshold
     (e.g. -6 dB) plus a `WaveShaperNode` soft clip after it, or an AudioWorklet lookahead limiter.
  3. Give the mix headroom, e.g. a mix gain of 1/sqrt(N tracks) or a fixed -6 dB. Simpler, but it makes
     single-track scripts quieter, and stacked identical sounds still clip.
  4. Show a clip indicator or meter in the DAW so students can see why it sounds bad.

## 2026-12-03: Effect cost (fix-plan item 6), step 1: render comparison harness and baselines

Branch `fix-effect-cost` (worktree `../earsketch-webclient-effect-cost`, dev server :8894, `playwright-cli` session
`claude-earsketch-effectcost`). Plan: `plan-effect-cost.md`.

**Harness: `bench/render-compare.html`.** Renders every effect through `buildEffectGraph` in OfflineAudioContexts,
once with a frozen copy of the original code (`bench/reference/effects.ts` and `bench/reference/effectlibrary.ts`,
copied from commit 5d162f06 with only the import paths changed) and once with the current `src/audio/effects.ts`.
260 cases: for each of the 16 effects, the default param set to its default; every parameter set to a non-default
value; every parameter ramped (linear ramp from 1 s to 2.5 s, then a step at 3 s); all parameters set with the
default param and MIX ramped; the same starting mid-song at 1.5 s (the interpolation branch); with a BYPASS ramp; with
the default param bypassed in the DAW; with every param bypassed (the effect itself is bypassed); and two live-bypass
cases toggled while rendering (`OfflineAudioContext.suspend`, then the player's per-track bypass logic), one during
a ramp. Input: 3 s of deterministic stereo signal (different sines per channel plus seeded noise), 4 s rendered.

It reports the max absolute sample difference, the difference's RMS relative to the signal (dB), and the reference
rendered against itself. **The original code is not bit-reproducible in Chrome**: graphs where several signals are
summed into one AudioParam (constant sources plus an LFO) sum them in a varying order. Measured noise floor of the
reference against itself: CHORUS up to 7.6e-3 max (-67.6 dB), FLANGER 2.4e-3 (-65.8 dB), PHASER 2.5e-5, REVERB
2.4e-7, BANDPASS 9.5e-8, all others exactly 0. CHORUS and FLANGER are large because a 1-ulp change in a modulated
delay time moves the read position of a float32 delay line by ~0.004 samples, which on noise input is ~1e-3. So for
those two, "matches" means "within the reference's own noise floor".

`render-reference-2026-12-03.json` is the reference captured with `?capture=1` before any change: a hash and a
200 ms level profile per case. Every later run checks the frozen copy still renders the same (260/260 so far).

**Benchmark before** (`bench/effect-bench.html?nodes=0`, N = 20, 20 s, median of 5; `bench/results-2026-12-03-before.json`):
same as experiment 9 within ~10% (REVERB 13.3 ms/s, PITCHSHIFT 19.0, PHASER 9.9, CHORUS 8.1, VOLUME 0.78).

**Real-time before** (app on :8894, fresh reload per measurement, `stress.py EFFECT="REVERB"`, single play, no loop,
underruns over 5 s from `AudioContext.playbackStats`, cross-checked against the Debug panel's Audio stat):

| TRACKS | 30 | 40 | 50 | 55 | 60 | 70 |
|---|---|---|---|---|---|---|
| underruns/s | 0, 0 | 0, 0 | 0, 0 | 2.2 | 187, 185 (Silent) | 186 (Silent) |

So the limit is ~50-55 reverb tracks on this Mac today (experiment 2a: between 40 and 60). `leak_demo.py` with loop
on went Silent within 20 s at 8, 10 and 12 tracks; that benchmark is dominated by the leak (fix-plan item 2, other
branch), and other agents were loading the machine, so `stress.py` single play is the comparison used below.

Note: the measurement needs an open script tab. A fresh profile shows the welcome dialog and no script, and Run
silently does nothing then (my first sweep "passed" 80 tracks that way); create a script once (Skip, Scripts,
New script), and it persists across reloads.

## 2026-12-03: Effect cost step 2a: plain values for VOLUME

New `ScheduledParam` in `effectlibrary.ts` (implements the same `WrappedAudioParam` interface as `makeParam`):

- Writes the value straight to its target AudioParams. Each target is `{ param, scale, offset }`, so one parameter
  can drive `1 - value` on a dry gain (no inverter node) or the two pan gains.
- Unautomated: `param.value = default`. Automated: the same `setValueAtTime` / `linearRampToValueAtTime` calls the
  automation source got, on the real AudioParam(s), with the value instead of `value - default`.
- Keeps the scheduled events. DAW bypass: `cancelScheduledValues(now)` and set the default; un-bypass:
  `cancelScheduledValues(now)`, set the automation's value at `now` (computed in JS with Web Audio's step/ramp
  rules), then re-apply the remaining events, so a ramp in progress continues along the same line.

VOLUME's GAIN uses it (BYPASS still uses `makeParam` for now).

- Harness (VOLUME, DISTORTION): max diff 6e-8 (1 ulp; -112 to -153 dB), including the live toggles during a ramp.
- Bench: VOLUME 0.78 -> **0.60 ms/s**, 12 -> 9 nodes.

## 2026-12-03: Effect cost step 2b: plain values for the wrappers and the single-target effects

`ScheduledParam` now also drives BYPASS (dry = BYPASS, wet = 1 - BYPASS, no inverter), MIX (wet = MIX,
dry = 1 - MIX, no inverter), PAN's LEFT_RIGHT (left = 0.5 - 0.5x, right = 0.5 + 0.5x, no pre-pan gains), and every
parameter of DELAY, FILTER, COMPRESSOR, EQ3BAND, WAH and PITCHSHIFT (DISTORTION's only parameter is MIX).

Harness (all 260 cases): every effect within 1-2 ulp of the reference (max diff <= 6.6e-7, -112 dB or lower), or within
the reference's own noise floor (CHORUS, FLANGER, PHASER), **except COMPRESSOR**: max diff 4.9e-3 at the default
setting, 8.9e-3 with a threshold ramp (-49 to -62 dB error). Isolated in a single `DynamicsCompressorNode`: it isn't
the automation, it's COMPRESSOR_RATIO. With the old code its intrinsic `.value` was 0 and the 10 arrived as a signal;
Chrome's compressor evidently uses the intrinsic value for part of its gain curve, because intrinsic 0 + signal 10
renders differently from `.value = 10` while intrinsic 5 + signal 5 renders identically to `.value = 10`.
So the old COMPRESSOR was subtly off from the specified ratio (about 0.1% in level on the test signal), and the new
one is what the spec describes. Accepted as a justified difference: it can't be reproduced without keeping a signal
on the ratio, and it is ~50 dB below the signal.

Bench (all effects, ms/s per copy, before -> now): VOLUME 0.78 -> 0.37, PAN 1.11 -> 0.54, DISTORTION 1.38 -> 0.82,
DELAY 1.80 -> 0.90, WAH 2.04 -> 1.09, FILTER 2.14 -> 1.10, BANDPASS 2.24 -> 1.68, COMPRESSOR 2.43 -> 1.86,
TREMOLO 2.52 -> 1.96, RINGMOD 2.57 -> 2.00, FLANGER 2.89 -> 2.30, EQ3BAND 4.25 -> 2.30, CHORUS 8.08 -> 6.52,
PHASER 9.86 -> 8.89, REVERB 13.34 -> 11.79, PITCHSHIFT 19.02 -> 17.44. Every effect gains from the wrappers
(BYPASS and MIX were 6 always-running sources plus 2 inverters per mixable effect).

## 2026-12-03: Effect cost step 2c: plain values for the LFO effects

CHORUS (including its 8 voice gains, which were 16 always-running sources on their own), FLANGER, PHASER,
TREMOLO and RINGMOD. The LFO signals stay connected to the parameters they modulate; only the constant part (the
parameter's own value) moved from a signal to `.value` / scheduled events.

Harness: CHORUS max diff 7.7e-3 (-65.3 dB) against a reference-vs-reference floor of 7.6e-3 (-65.3 dB); FLANGER 2.4e-3
(-61.5 dB) vs floor 2.4e-3 (-65.8 dB); PHASER 2.3e-5 vs floor 2.0e-5; TREMOLO 8.6e-7 (-126 dB); RINGMOD 1.6e-5
(-117 dB, its feedback loop amplifies 1-ulp differences). All at the float-rounding level.

Bench (ms/s per copy, before -> after step 2b -> now): CHORUS 8.08 -> 6.52 -> **4.19** (65 -> 24 nodes),
PHASER 9.86 -> 8.89 -> **7.81**, FLANGER 2.89 -> 2.30 -> **1.46**, TREMOLO 2.52 -> 1.96 -> **1.21**,
RINGMOD 2.57 -> 2.00 -> **1.06**.

## 2026-12-03: Effect cost step 2d: BANDPASS and REVERB; stage 2 complete

- REVERB_TIME and REVERB_DAMPFREQ now write all 8 comb filters' feedback gains / lowpass frequencies directly.
- BANDPASS_WIDTH and BANDPASS_RESONANCE both feed the filter's Q (their values add). The first of the two to be
  automated is scheduled on Q itself, offset by the other's default; if the other is automated too, it goes through a
  `ConstantSourceNode` on Q carrying its difference from the default (the old mechanism, for this one rare case;
  `BandpassEffect.destroy()` stops it). Unautomated: `Q.value = width + resonance`.
- `makeParam` is gone. No effect starts a `ConstantSourceNode` any more except that BANDPASS case; the remaining
  always-running sources are the LFO oscillators (CHORUS, FLANGER, PHASER, TREMOLO, RINGMOD), one each.

Harness, all 260 cases: BANDPASS 1.3e-7 (-121 dB; floor 9.5e-8), REVERB 3.0e-7 (-141 dB; floor 2.7e-7), the rest as in
2b/2c. Only COMPRESSOR differs beyond rounding (the ratio quirk in 2b).

Bench, stage 2 complete (`bench/results-2026-12-03-stage2.json`), ms/s per copy and nodes per copy:

| Effect | before | stage 2 | saved | nodes before -> after |
|---|---|---|---|---|
| PITCHSHIFT | 19.02 | 17.68 | 7% | 18 -> 7 |
| REVERB | 13.34 | 9.16 | 31% | 57 -> 43 |
| PHASER | 9.86 | 7.85 | 20% | 34 -> 14 |
| CHORUS | 8.08 | 4.07 | 50% | 65 -> 24 |
| EQ3BAND | 4.25 | 2.30 | 46% | 35 -> 9 |
| FLANGER | 2.89 | 1.46 | 49% | 27 -> 10 |
| RINGMOD | 2.57 | 1.06 | 59% | 25 -> 11 |
| TREMOLO | 2.52 | 1.18 | 53% | 25 -> 11 |
| COMPRESSOR | 2.43 | 1.87 | 23% | 15 -> 5 |
| BANDPASS | 2.24 | 1.10 | 51% | 24 -> 7 |
| FILTER | 2.14 | 1.09 | 49% | 21 -> 7 |
| WAH | 2.04 | 1.11 | 46% | 18 -> 7 |
| DELAY | 1.80 | 0.89 | 50% | 22 -> 8 |
| DISTORTION | 1.38 | 0.82 | 41% | 17 -> 9 |
| PAN | 1.11 | 0.55 | 51% | 16 -> 7 |
| VOLUME | 0.78 | 0.38 | 52% | 12 -> 5 |

(Node counts are what the bench counts for one copy with only the default parameter set.) REVERB's 31% matches
experiment 7's estimate (~28%); the cheap effects roughly halve. What's left in the cheap effects is the 5-gain
wrapper (input, wet, dry, out, plus MIX's wet/dry), which stage 3 slims.

## 2026-12-03: Effect cost step 3: live bypass and mute without clicks

With direct scheduling there is no gate to flip, so DAW bypass goes through `ScheduledParam.setBypass` (step 2a).
Changes:

- `effects.ts`: new `setEffectBypass(effects, bypassed, fade)`, the player's per-track bypass logic, moved out of
  `player.setBypassedEffects` so the harness can call it too. A parameter with two names (DISTORTION's DISTO_GAIN is
  MIX) is now set once (last name wins, as before), instead of being bypassed and un-bypassed in the same call.
- `ScheduledParam.setBypass(bypass, fade)`: with a fade, ramps linearly from the current value to the target value
  at `now + fade` (the default, or the automation's value at that time), then continues the automation from there.
- `Effect.updateBypass(fade)`: bypassing a whole effect (all its automated params bypassed) used to reconnect the
  input around the effect instantly, which clicks. With a fade, the effect is routed through a small crossfader (two
  gains, created only for effects toggled while playing) and the effect and its input are crossfaded. Without a
  fade (building a graph before it plays) it reconnects as before.
- `player.setBypassedEffects` passes `LIVE_FADE` = 10 ms. `player.setMutedTracks` uses
  `setTargetAtTime(0 or 1, now, LIVE_FADE / 3)` instead of setting `.value`. It needs no `cancelScheduledValues`, so it
  can't cancel the track gain's scheduled stop from `clearAudioGraph`.

Harness: the live-toggle cases (toggled at 1.2 s during a ramp, 1.8 s, and 2.6 s) now also run on a smooth input (the
sines without noise, so a sample-to-sample jump means a click) with and without the 10 ms fade.

- Without a fade they match the reference to rounding (as all non-fade cases do).
- With the fade, the largest jump within 30 ms of a toggle (reference -> fade): VOLUME 0.127 -> 0.021, FILTER
  0.187 -> 0.013, COMPRESSOR all 0.664 -> 0.062, PAN 0.231 -> 0.012, BANDPASS 0.190 -> 0.012, EQ3BAND 0.415 ->
  0.053, PHASER all 0.240 -> 0.013, WAH 0.189 -> 0.012, REVERB all 0.200 -> 0.032, RINGMOD all 0.360 -> 0.034,
  PITCHSHIFT all 0.343 -> 0.014, CHORUS 1.76 -> 0.82. The signal's own largest step is ~0.012, so most toggles are
  now click-free.
- Exception: delay-time parameters. Bypassing DELAY_TIME now glides the delay time over 10 ms, which sweeps the read
  position quickly (a short pitch blip) instead of jumping (a click): largest jump 0.358 -> 0.449. FLANGER_LENGTH
  0.196 -> 0.176. Arguably no better than before; a proper fix would crossfade two delay lines, which isn't worth it
  for a DAW debugging toggle.
- The faded renders differ from the reference beyond the fade window for effects with memory (DELAY, REVERB,
  CHORUS, FLANGER, RINGMOD feedback, and PITCHSHIFT, whose phase vocoder carries the difference forever), as
  expected.

In the app (:8894, `livetest.py`: track 1 VOLUME ramp + FILTER ramp, track 2 REVERB + VOLUME), playing, clicking every
DAW bypass button on and off and muting/unmuting tracks while ramps run: levels change as expected (measured with an
AnalyserNode on the player's output), no console errors, 0 underruns. (Pitfall: after Vite HMR the app imports
`player.ts?t=...`, so a console `import('/src/audio/player.ts')` gets a second, idle copy. Import the URL listed in
`performance.getEntriesByType('resource')` instead.) Unrelated bug noticed: the track mute button's aria-label uses
the missing key `daw.tooltip.unmute` (the `title` is fine).

## 2026-12-03: Effect cost step 4: stage 3, slim wrappers

`Effect` base, before: input, `bypassDry`, `bypass` (wet), `out`, plus the BYPASS parameter (and, before stage 2, an
inverter and 3 parameter nodes). Now:

- `input` and `wet` (the subclasses' `output`), and nothing else. `wet.gain` = 1 - BYPASS. The dry side of BYPASS
  (`bypassDry`) is created only when BYPASS is automated; at its default (0) it contributed exactly 0.
- No `out` summing node: `connect()` records its destinations and connects the output nodes straight to them.
  Whole-effect bypass reconnects the input to the destinations (or crossfades, live; step 3).
- `MixableEffect`: wet and dry gains set from the MIX parameter (dry = 1 - MIX, no inverter). At MIX = 1, the default
  for every mixable effect except DELAY and DISTORTION, the dry gain is created only if MIX is automated.
- VOLUME is one gain node (input = output, gain = GAIN). If BYPASS is automated it splits into input -> volume ->
  wet (+ dry), moving GAIN's schedule to the new node, because BYPASS needs the signal before the volume.
- PAN: kept the gain/merger pan, not a `StereoPannerNode`. Today's pan downmixes to mono and pans linearly (each
  side gets (L + R) / 2 x (0.5 -/+ 0.5 x LEFT_RIGHT)); StereoPanner is equal-power and keeps stereo input's channels,
  so it would change the sound.

Harness (all 324 cases; ignoring the 10 ms fade cases, which differ by design): unchanged from stage 2, every effect
at float rounding or within the reference's own noise floor, except COMPRESSOR's ratio difference (step 2b).
Worst per effect: VOLUME 6.0e-8, DELAY 8.9e-8, FILTER 6.6e-7, PAN 6.0e-8, BANDPASS 1.3e-7, EQ3BAND 1.2e-7,
TREMOLO 8.6e-7, DISTORTION 6.0e-8, PITCHSHIFT 7.5e-8, RINGMOD 1.6e-5, WAH 6.0e-8, REVERB 2.4e-7, PHASER 2.3e-5
(floor 2.0e-5), CHORUS 7.7e-3 (floor 7.6e-3), FLANGER 2.4e-3 (floor 2.3e-3), COMPRESSOR 8.9e-3.

Bench (`bench/results-2026-12-03-stage3.json`), ms/s per copy, and nodes per copy:

| Effect | before | stage 2 | stage 3 | saved | nodes |
|---|---|---|---|---|---|
| PITCHSHIFT | 19.02 | 17.68 | 17.50 | 8% | 18 -> 4 |
| REVERB | 13.34 | 9.16 | 8.88 | 33% | 57 -> 40 |
| PHASER | 9.86 | 7.85 | 7.53 | 24% | 34 -> 11 |
| CHORUS | 8.08 | 4.07 | 3.72 | 54% | 65 -> 21 |
| EQ3BAND | 4.25 | 2.30 | 1.96 | 54% | 35 -> 6 |
| FLANGER | 2.89 | 1.46 | 1.11 | 62% | 27 -> 7 |
| RINGMOD | 2.57 | 1.06 | 0.72 | 72% | 25 -> 8 |
| TREMOLO | 2.52 | 1.18 | 0.84 | 67% | 25 -> 8 |
| COMPRESSOR | 2.43 | 1.87 | 1.69 | 31% | 15 -> 3 |
| BANDPASS | 2.24 | 1.10 | 0.77 | 66% | 24 -> 4 |
| FILTER | 2.14 | 1.09 | 0.78 | 63% | 21 -> 4 |
| WAH | 2.04 | 1.11 | 0.77 | 62% | 18 -> 4 |
| DELAY | 1.80 | 0.89 | 0.68 | 62% | 22 -> 6 |
| DISTORTION | 1.38 | 0.82 | 0.63 | 54% | 17 -> 7 |
| PAN | 1.11 | 0.55 | 0.36 | 68% | 16 -> 5 |
| VOLUME | 0.78 | 0.38 | 0.06 | 92% | 12 -> 1 |

Live bypass and mute re-checked in the app after this change (same procedure as step 3): working, no errors, 0 underruns.

## 2026-12-03: Effect cost step 5: real-time playback after stages 2 and 3

Same procedure as the "before" measurements in step 1 (fresh reload, `stress.py EFFECT="REVERB"`, single play,
underruns/s over 5 s; two runs per size):

| TRACKS | 50 | 55 | 60 | 70 | 80 | 90 |
|---|---|---|---|---|---|---|
| before | 0, 0 | 2.2 | 187, 185 (Silent) | 186 (Silent) | | |
| after | | 0, 0 | 10, 32 (Crackling) | 187, 79 | 186, 187 (Silent) | 187, 187 (Silent) |

The highest clean count went from ~50 to ~55, and the first silent count from 60 to 70-80. That's in line with
REVERB's 33% lower cost in the bench (~1.33x the copies), if not quite all of it: real time also pays for clip
sources, the track gains and the mix, and other agents were loading this machine during both sweeps.

`leak_demo.py`, loop on, underrun fraction over 20 s (before -> after): 8 tracks 0.77 -> 0.28, 10 tracks 0.21 ->
0.15, 12 tracks 0.89 -> 0.05, 15 tracks -> 0.28. Before, every size ended Silent; after, the Debug panel read OK at
the end of every run. It still drops out, as expected: the per-pass graph leak (fix-plan item 2) is on another branch.

**Debug panel side effect:** "Effect graphs running" now reads 0. It counts graphs by grouping the
`ConstantSourceNode`s started in the same task, and effects no longer start any (REVERB and VOLUME have no sources at
all now; only LFO effects have one oscillator each). The stat needs another signal, e.g. counting the GainNodes
`buildEffectGraph` creates per play, or a hook in `playTrack`. Not changed here; it's debug tooling on
`audio-playback-perf`.

## 2026-12-03: Effect cost step 6: stage 4 candidates (prototypes only, not in the app)

New page `bench/stage4-bench.html` (results: `bench/results-2026-12-03-stage4.json`). It times each candidate the way
`effect-bench.html` does (20 copies, 20 s, median of 5), compares its output with today's (stage 3) effect on a
6 s plucked-chord test signal (error = RMS of the difference relative to today's output), and has listen buttons for
A/B comparison. **Nobody has listened yet**; the error numbers say how different the waveform is, not whether it's
audible. Nothing here changes the app.

**A. k-rate automation for LFO-modulated parameters** (`automationRate = "k-rate"`: the LFO value is taken once per
128-sample block, ~2.9 ms, instead of every sample):

| Effect | a-rate (today) ms/s | k-rate ms/s | saved | error vs today |
|---|---|---|---|---|
| PHASER (4 allpass frequencies) | 7.88 | 4.29 | 46% | -30.5 dB |
| CHORUS, 4 voices (8 delay times) | 3.90 | 3.26 | 16% | -26.8 dB |
| FLANGER (delay time) | 1.13 | 0.99 | 12% | -13.8 dB |

How it would sound different: the modulation becomes a staircase with 344 steps per second. For PHASER the steps
are tiny (the default 0.5 Hz LFO moves the filters by a few Hz per block), so it is the most promising: almost half
of PHASER's cost, and the sweep should sound the same; the error is mostly a small phase lag. Stepping a delay time
(CHORUS, FLANGER) makes a small jump in the read position every block, which can add a faint buzz/zipper at ~344 Hz
on sustained sounds, most at high FLANGER_RATE / CHORUS_RATE. FLANGER's -13.8 dB is a large waveform difference for a
12% saving: not worth it. TREMOLO and RINGMOD weren't tried: they modulate a gain at 4-100 Hz, where a 344 Hz staircase
is plainly audible.

**B. REVERB as a `ConvolverNode`.** Freeverb is linear and time-invariant while its parameters are constant (checked:
a shifted impulse gives the same response, -234 dB), and its channels don't mix, so a 2-channel impulse response
rendered from today's REVERB reproduces it. The response at the default settings falls below -60 dB at 0.66 s and
-90 dB at 1.09 s.

| Variant | ms/s per copy (offline) | error vs today |
|---|---|---|
| today (Freeverb, 40 nodes after stage 3) | 9.32 | - |
| ConvolverNode, 1 s response | 15.68 | -61.5 dB |
| ConvolverNode, 2 s response | 27.85 | -61.5 dB |
| ConvolverNode, 3 s response | 39.52 | -61.5 dB |

Sound: essentially identical at the defaults (-61.5 dB, limited by FFT rounding, not truncation, even at 1 s). But
offline it's **more expensive**, 1.7x at 1 s, growing with the length. Caveat: in a real-time context Chrome runs the
later parts of a long convolution on a background thread, so the audio thread's share is smaller than this, which
an offline render can't show; it needs a real-time test before ruling it out. Other drawbacks: REVERB_TIME and
REVERB_DAMPFREQ change the response, so automating them would need a set of pre-rendered responses (steps only, no
smooth ramps), and each distinct setting costs a render (~1 s of offline audio) up front.
Not tried: Freeverb as one AudioWorklet (see PITCHSHIFT below for why worklets aren't free either).

**C. PITCHSHIFT** (ms/s per copy): noise input, shift 0: 20.98; shift +7: 18.50; silent but connected input: 11.54;
nothing connected: 11.47.

Notes from `lib/pitchshift/worklet-post.js` and `dsp.c`:
- A 1024-point phase vocoder with a 128-sample hop (8x overlap): every render quantum does a full forward and inverse
  1024-point FFT plus ~513 `atan2`/`hypot`/`sin`/`cos`/`fmod`. That's the DSP cost (~9.5 ms/s of the 21).
- **Shift 0 isn't skipped.** It still runs the vocoder (and adds its latency and smearing). Passing the input straight
  through at shift 0 would save ~all of it, but it isn't sound-identical (no vocoder latency or smearing), and the
  switch between the two paths when automation crosses 0 would need a crossfade.
- **Silence costs ~55% of full price.** About 11.5 ms/s remains with no input at all, so most of that is the per-node
  AudioWorklet call overhead (crossing into JS and WASM 344 times a second), not the FFTs. Skipping silent blocks
  would save at most the other ~45%, and changes the vocoder's phase state (not bit-identical, though inaudible).
- So fewer worklet nodes matters as much as cheaper DSP: one worklet processing all of a project's pitch shifters
  (several channels per node) would amortize the call overhead. A smaller FFT (512) or hop (256, 4x overlap) would
  roughly halve the DSP part but changes the sound (worse low-frequency resolution / more phasiness).
- Bug noticed: `process()` drops shifters with `this.shifters.pop()` when the input's channel count shrinks (e.g. an
  input becoming silent or disconnected) without calling `destroy()`, so the WASM `malloc`'d state (~12 KB each)
  leaks every time. Not fixed here.

## 2026-12-03: Debug panel "Effect graphs running" counts player graphs directly

After stage 2 the stat always read 0: it grouped `ConstantSourceNode`s started in the same task into graphs, and
effects no longer start any. It now counts project graphs explicitly: `player.play()` registers each graph it
builds (`addLiveGraph` in `src/audio/common.ts`), and a graph leaves the count only when something releases it
(`releaseLiveGraph`). Nothing on this branch releases graphs (`clearAudioGraph` silences them but leaves them
connected), so cleared graphs stay counted, which is the leak. When this branch is combined with
`fix-effect-graph-leak`, its `releaseGraph` should call `releaseLiveGraph`, and ringing graphs stay counted until
released, as there. "Player needs" now counts graphs with or without effects, matching what is registered.

Checked in the app (3 tracks with REVERB): 0 before playing, 1 while playing, still 1 after Pause (leaked), 4 after
three more plays; the panel shows "4, player needs 0". `tsc`, eslint and `npm test` (80) pass.
