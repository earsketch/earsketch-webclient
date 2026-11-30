# Plan: Move time stretching into a Web Worker

## Question

What would it take to move `src/app/timestretch.ts` into a Web Worker? Which algorithm or library could we use,
and how much of the codebase would change?

## Why the migration is easy

- **Only two call sites, both already inside async code.** `postRun.ts` calls `timestretchBuffer` in
  `loadBuffersForTransformedClips` (async, for `createAudioStretch` on a sound with no tempo) and in `fixClip`. `fixClip`
  is called synchronously by `fixClips`, but `postRun` itself is async.
- **The DAW layout doesn't depend on the stretched output.** `needStretch` is only true when `clip.tempo` is defined. In
  that case `posIncrement` and `duration` come from the tempo, not from `buffer.duration`. `fixClips` can lay out every
  clip first and fill in `clip.audio` after the stretches finish.
- **Kali has no DOM dependencies.** `lib/kali.min.js` is a 5 KB webpack bundle whose only global use is
  `window.Kali = …`. Pointing that at `self` (or exporting it) lets it load in a worker.
- **The worker gets plain data.** `TempoMap` is just `points[]`, so it serializes. Channel data is `Float32Array`.

## Implementation steps

1. **`src/app/timestretch.worker.ts`.** Move the per-channel Kali loop here. It receives channel data, the sample rate,
   the source tempo, the tempo-map points and the start measure. It rebuilds the `TempoMap`, stretches each channel and
   posts the outputs back as transferables. The sample rate is passed in because the worker has no `audioContext`.
   Today's code uses `audioContext.sampleRate` rather than `input.sampleRate`, which is a latent bug.
2. **`src/app/timestretch.ts`.** An async wrapper over a small, lazily created worker pool
   (`hardwareConcurrency - 1`, capped at about 4), using
   `new Worker(new URL("./timestretch.worker.ts", import.meta.url), { type: "module" })`. `timestretchBuffer` returns
   `Promise<AudioBuffer>`. The input is copied with `.slice()` rather than transferred, because source buffers are cached
   in `audioLibrary.cache` and reused. Channels can be split across workers.
3. **`fixClips` / `fixClip` in `postRun.ts`.** Two passes: lay out the clips and collect stretch jobs, then
   `await Promise.all` and assign `clip.audio`. `applyEnvelope` runs after each stretch resolves. `clipCache` becomes a
   `Map<string, Promise<AudioBuffer>>`, so identical stretches in one run (looped clips) are deduplicated while still in
   flight. The transformed-clip call site just needs an `await`.
4. **Cleanup.** Remove `import "@lib/kali.min"` from `src/index.tsx` and `declare const Kali` from
   `src/types/global.d.ts`, so Kali loads only in the worker. Update `tests/vitest/scripts/setup.js` and any tests that
   call `fixClips`.

Estimated size: about 150–200 lines touched across 4–5 files. Runner, Autograder, CodeAnalyzer and passthrough already
await `postRun`, so nothing outside `postRun` and `timestretch` needs to know.

## Risks

- **Re-running before the previous run finishes.** Let in-flight jobs finish and rely on the promise cache. Optionally
  add a generation counter to drop stale results.
- **Copy overhead.** One minute of stereo audio is about 21 MB to copy in. That's small next to the cost of WSOLA.
- **Workers in the test runner.** The Vitest browser-mode script tests need to load the module worker through Vite.

## Payoff

`tests/manual/audio-performance/process.md` measured roughly **1 s of main-thread blocking per run** from slicing plus
time stretching in `postRun`. This change removes the stretching part of that and runs it in parallel across cores.
Slicing stays on the main thread but is cheap.

## Library options

| Option | License | Quality vs Kali | Effect on the code |
|---|---|---|---|
| **Kali (WSOLA) in a worker** | already vendored | Same output, so script tests stay identical | Smallest |
| **Signalsmith Stretch** (C++ → WASM) | MIT | Much better on tonal and polyphonic material, fewer phasing artifacts; drums may sound different rather than better | Same worker setup plus WASM loading; script tests need new baselines |
| **Rubber Band** (`rubberband-wasm`) | GPL, or paid commercial license | Best | Not usable in an MIT-licensed app without the commercial license |
| **SoundTouch** (`soundtouchjs`) | LGPL | Also WSOLA-family, little gain | Not worth the switch |
| Plain phase vocoder (e.g. `phaze`) | MIT | Smears drums | Worse for a mostly loop-based sound library |

## Recommendation

Do it in two steps:

1. Move Kali into a worker unchanged. That gets the main-thread win with no change in sound, and the existing script
   tests show the refactor preserves behavior.
2. If audio quality matters, try Signalsmith Stretch behind the same `timestretchBuffer` interface and compare by ear on
   tonal clips and drum loops.

This branch implements step 1.

## Deviations

Implementation details are in [timestretch-worker.md](timestretch-worker.md). In short:

- Kali was patched in place to assign `globalThis.Kali` rather than vendored separately.
- The worker uses `input.sampleRate`. Output is still bit-identical.
- `clipCache` mixes buffers (synchronous slices) and promises (stretches), because tempoless clips need slice
  durations synchronously for layout.
- No generation counter for overlapping re-runs.
