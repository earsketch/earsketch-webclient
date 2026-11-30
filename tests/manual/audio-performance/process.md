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
