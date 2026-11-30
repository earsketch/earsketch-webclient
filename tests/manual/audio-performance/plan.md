# Audio Playback Performance Plan

## Problem

During live coding (looping playback while re-running a script), scripts with many slices plus delay,
reverb, or chorus begin to garble and pop and eventually go silent. Once silent, only a page reload
restores audio, including for subsequently run scripts. Chromebooks (a common student device) appear
to be affected worse.

A coworker's `scripts/performance_test.py` found a single-play threshold of ~60-65 tracks with REVERB
or CHORUS, independent of the number of sounds (200-800), while DELAY on 100 tracks with 1600 sounds
never failed.

## Hypotheses (from code reading, unverified)

1. **Audio graphs leak.** `clearAudioGraph` (`src/audio/common.ts`) silences gains and stops clip
   sources, but `Effect.destroy()` is a no-op for every effect except pitchshift. Each effect parameter
   (`makeParam` in `src/audio/effectlibrary.ts`) is driven by two `ConstantSourceNode`s that are started
   and never stopped, and track 0's effect chain stays connected to the shared `out` node. A new graph
   is built on every play, re-run (`setDAWData` -> `refresh`), seek, and loop iteration, so old graphs
   may keep rendering indefinitely. Fits "gets worse over time" and "only reload helps".
2. **Every parameter is audio-rate.** Feeding `AudioParam`s from nodes forces per-sample processing:
   per-sample delay interpolation in `DelayNode`, per-sample coefficient recomputation in
   `BiquadFilterNode`. This applies even to parameters that are never automated.
   - REVERB: 8 comb filters, each a lowpass biquad whose `frequency` is audio-rate.
   - CHORUS: always builds 8 LFO-modulated delay voices, even when `NUMVOICES=1`.
   - DELAY: a single delay line, so it's comparatively cheap. That matches the coworker's results.
3. **All clips are scheduled up front** on every play, re-run, or loop iteration. This matters less on
   the audio thread (per the coworker's data) but may cause main-thread jank.
4. **Silence mechanism** is one of: (a) sustained overload from leaked graphs; (b) NaN/Infinity
   circulating in a feedback loop and propagating through the shared output; (c) AudioContext entering
   a non-running state that `context.ts` doesn't recover from.

Side bug: `new DelayNode(context)` defaults to `maxDelayTime = 1`, but `DELAY_TIME` accepts up to
4000 ms, so delays over 1 s are likely clamped.

## Measurement

- `scripts/instrument.js`: injected with Playwright `addInitScript` (no app changes). It records node
  construction counts, running scheduled sources, and an output tap (RMS, peak, non-finite samples),
  plus `AudioContext.playbackStats` if available.
- `scripts/stress.py`: seeded, parameterized version of the coworker's script.
- Tests run in a headed `playwright-cli` session against the local dev server.

Experiments:
1. **Live-coding leak:** loop and play, re-run every few seconds, and probe after each run.
2. **Per-effect threshold:** single play at 10/20/40/60 tracks for REVERB, CHORUS, and DELAY.
3. **Silence diagnosis:** context state, NaN vs. zeros, and whether stopping releases sources.

CPU throttling in DevTools doesn't slow the audio thread, so Chromebook behavior is estimated from
headroom. A real-device check is still needed.

## Fix order (to be revised by measurements)

1. Proper teardown of effect graphs (stop sources, disconnect).
2. Make unautomated params plain values; schedule automation directly on `AudioParam`s; right-size
   CHORUS and REVERB.
3. Recover from a broken output/context without a reload.
4. Fix `DelayNode` max delay time.
5. Lookahead clip scheduling.

Each fix is verified by reproducing the problem before and after, and by an offline render comparison
to confirm the audio output is unchanged.
