# Plan: Reduce Per-Effect Cost (fix-plan items 6 and 8)

Background: `effect-graph.md` (every effect's nodes, section 7's refactor stages) and experiments 2, 7 and 9 in
`process.md`.

## The problem

Each effect costs two things:

1. **Plumbing.** Every parameter, set or not, is driven by 2 always-running `ConstantSourceNode`s plus a gate
   gain (`makeParam`). Every effect also has a bypass crossfade and most a wet/dry mix built from more gains and
   parameters. Driving a parameter with a signal makes it audio-rate, so the node recomputes it every sample.
2. **Real DSP.** The effect's own filters, delays and worklets.

Experiment 9, ms of render time per second of audio, per effect:

| Effect | ms/s | Mostly |
|---|---|---|
| PITCHSHIFT | 18.2 | worklet (~17 of it) |
| REVERB | 11.7 | DSP: 8 combs + 8 allpass (plumbing ~28%) |
| PHASER | 9.3 | DSP: 4 LFO-driven biquads |
| CHORUS | 7.4 | plumbing: 26 sources, 8 delay lines |
| EQ3BAND | 4.2 | plumbing + 3 biquads |
| FLANGER | 2.9 | |
| RINGMOD | 2.6 | |
| TREMOLO | 2.5 | |
| COMPRESSOR | 2.4 | |
| BANDPASS | 2.2 | |
| FILTER | 2.1 | |
| WAH | 1.9 | |
| DELAY | 1.8 | |
| DISTORTION | 1.4 | |
| PAN | 1.1 | |
| VOLUME | 0.8 | all plumbing (experiment 7: ~100% saved) |

Node costs that matter here: a biquad with an LFO-driven frequency costs 3.3× a fixed one (1.98 vs 0.59 ms/s); a
constant audio-rate signal only ~1.3× (Chrome treats a block-constant signal specially).

## Stage 2: plain values instead of control signals (item 6, same sound)

- Unautomated parameters: set the target `AudioParam.value` directly (fan out to every target, e.g. all 8 comb
  filters for REVERB_DAMPFREQ).
- Automated parameters: schedule `setValueAtTime` / `linearRampToValueAtTime` directly on the real
  `AudioParam`(s), with the same values the automation source gets today.
- DAW per-parameter bypass (the gate): re-apply or cancel the schedule when toggled, instead of a gate gain.
- Keep the `WrappedAudioParam` interface so effect classes change little; `makeParam` becomes a wrapper that
  writes to its targets.

Expected (experiment 7): 0 always-running sources and 0 audio-rate parameters for unautomated scripts; VOLUME
~free, REVERB ~28% cheaper, ~26% fewer nodes per track.

## Stage 3: slim wrappers (item 6, same sound)

- Bypass by reconnecting (input → out, or input → effect → out) instead of a gain crossfade with an inverter.
  Toggling live in the DAW needs a short crossfade or a rebuild at the switch time to avoid clicks.
- Wet/dry as two gains set from JavaScript (`dry = 1 - mix`), no inverter.
- VOLUME becomes one gain; PAN a `StereoPannerNode` if it matches today's pan law (check by render).

Expected: ~40% fewer nodes per track than today.

## Stage 4: cheaper DSP (item 8, changes the sound)

Only for effects still expensive after stages 2 and 3, in benchmark order:

- **PITCHSHIFT.** Profile the worklet (`lib/pitchshift/worklet.js`, DSP in C in `dsp.c`, built by `build.sh`). Options: a smaller FFT or overlap, skipping
  processing when the shift is 0 or the input is silent, sharing one worklet instance per track.
- **REVERB.** A `ConvolverNode` with an impulse response rendered from today's Freeverb, or Freeverb in one
  AudioWorklet. Convolution cost grows with impulse length; benchmark both.
- **PHASER, WAH, FLANGER, CHORUS** (LFO-modulated): set the modulated biquad/delay param's
  `automationRate = "k-rate"`, so it updates once per 128-sample block instead of every sample. Possibly
  inaudible for slow LFOs, but delay-time modulation may produce zipper noise. Listening check required.

Each option needs a listening comparison and team sign-off.

## Implementation steps

Each step one commit, on its own branch after items 1-3:

1. **Render comparison harness.** A script that renders every effect with default, set, and automated
   parameters through the offline renderer, before and after a change, and reports the max sample difference.
   Stages 2 and 3 must match (to float rounding).
2. **Stage 2,** one effect family at a time, starting with VOLUME (simplest, all plumbing) to settle the design,
   then the rest. Re-run `bench/effect-bench.html` after each.
3. **Live bypass** in the DAW working with direct scheduling: toggle bypass and mute while playing, including
   during a ramp.
4. **Stage 3.**
5. **Stage 4** candidates, benchmarked, with audio examples for review.
6. **Docs:** results in `process.md`, `effect-graph.md` section 7 updated with measured numbers.

Do this together with option B in `plan-loop-graph.md` if that's needed: both change how automation is scheduled.

## Verification

- Render comparison: identical output for stages 2 and 3 across every effect and parameter combination,
  including automation ramps and bypassed parameters.
- `bench/effect-bench.html`: per-effect ms/s before vs after; expect VOLUME, PAN and CHORUS to drop the most.
- `stress.py` / `leak_demo.py`: the highest `TRACKS` count without dropouts goes up.
- `npm test` and `npm run test:scripts` (which assert on `DAWData`, so they won't catch sound changes; the render
  comparison does).
- DAW bypass and mute toggles while playing: no clicks.
