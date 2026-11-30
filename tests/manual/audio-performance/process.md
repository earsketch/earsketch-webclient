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
