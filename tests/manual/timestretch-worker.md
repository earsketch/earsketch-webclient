# Time stretching in a Web Worker: process log

Branch `timestretch-worker`, off `main`. Plan: [timestretch-worker-plan.md](timestretch-worker-plan.md).

## What changed

| Commit | Change |
|---|---|
| Plan | `tests/manual/timestretch-worker-plan.md` |
| Kali global | `lib/kali.min.js`: `window&&(window.Kali=o)` → `globalThis.Kali=o`. Referencing `window` throws in a worker; `globalThis` is `window` on the main thread, so nothing else changes. |
| Worker pool | `src/app/timestretch.worker.ts` runs the Kali loop (unchanged) on one channel per message and transfers the result back. `src/app/timestretch.ts` keeps a lazily created pool of up to `min(4, hardwareConcurrency - 1)` module workers. It sends each channel as its own job (idle worker first, then a new worker, then the least busy one) and copies the input with `.slice()`. `timestretchBuffer` now returns `Promise<AudioBuffer>`. |
| `postRun.ts` | `fixClips` is async. It lays out every clip, collects pending stretches, then awaits them and fills in `clip.audio`. `clipCache` holds `AudioBuffer \| Promise<AudioBuffer>`. Slices stay synchronous; stretches are cached as promises (so loop repeats share one job), swapped for the buffer once done, and removed on failure. The envelope is applied when the stretch resolves. `loadBuffersForTransformedClips` processes `createAudioStretch` sounds in parallel. |
| Cleanup | Removed `import "@lib/kali.min"` from `src/index.tsx`, `declare const Kali` from `global.d.ts`, and the import in `tests/vitest/scripts/setup.js`. Kali is no longer in the main bundle. |
| Test | `tests/vitest/scripts/timestretch.spec.js`: the old main-thread loop is kept as a reference. Worker output must match it sample for sample (mono and stereo, constant and ramped tempo, 12 concurrent stretches), and the input buffer must be unchanged afterward. |

## Verification

All runs used Node 24.19.0. The unsandboxed shell defaults to Node 20, which breaks the Vitest 5 reporter (`Map.groupBy`).

- `npm run lint`: clean. `tsc -p tsconfig.app.json`: clean.
- `npm test` (unit, jsdom): 10 files, 80 tests passed.
- `npm run test:scripts`: on `main`, 222 passed. On the branch, all passed, including the 4 new timestretch tests.
  The existing script tests compare clip layout, not samples, so the new spec and the fingerprint below are what show
  the audio itself is unchanged.
- `npm run build`: succeeds and emits `assets/timestretch.worker-*.js` (8 KB). The main bundle no longer contains
  `Kali`. Vite's default worker format worked, so no config change was needed.

### Bit-exact A/B fingerprint

A temporary browser-mode spec (not committed) ran a `createAudioStretch.py`-style script. It had a tempo ramp
(65→178 bpm over 8 measures) plus stretched, reversed, sliced and tempoless clips on 8 tracks, and it hashed every
clip's channel data with SHA-256. The same spec ran on `main` and on the branch.

Result: **91 of 91 clips identical** (same lengths and the same hashes for every channel).

### Main-thread blocking (same spec, headless Chromium, 6 runs, sounds pre-cached, cache-busting tempos per run)

The longest gap between 0 ms timers during `runner.run`, which is the longest the main thread went without yielding:

| | run 1 (cold) | runs 2–6 |
|---|---|---|
| `main` wall time | 667 ms | 567–585 ms |
| `main` longest main-thread block | **667 ms** (the whole run) | **567–585 ms** |
| branch wall time | 443 ms | 288–320 ms |
| branch longest main-thread block | **9 ms** | **5–7 ms** |

On `main` the whole post-run phase is one long task. On the branch, the main thread stays responsive and the run
finishes about 45% sooner, because channels and clips are stretched in parallel across 4 workers.

### Headed browser check

A worktree dev server ran on :8890 (main's default dev API, anonymous, no login) with the playwright-cli session
`timestretch-worker`. In a new script, a 16-measure version of the fingerprint script ran successfully twice, with
different tempo ramps. The DAW showed all 8 tracks with waveforms, and the console had no errors.
`page.workers()` showed 4 `timestretch.worker.ts` module workers. In-app main-thread gaps were 160–270 ms. That
number also covers Skulpt and the DAW re-render, so it isn't an A/B with `main`.

## Deviations from the plan

- Kali was patched in place (`globalThis.Kali`) instead of being vendored as a separate worker copy.
- The worker uses `input.sampleRate` instead of `audioContext.sampleRate`. They're equal for decoded audio,
  and the fingerprint confirmed identical output.
- `clipCache` holds a mix of buffers and promises rather than only promises. Tempoless clips need the sliced
  buffer's duration synchronously for layout, and they're never stretched.
- No generation counter for overlapping re-runs. In-flight stretches finish and populate the cache.
- The browser check used main's default dev API rather than the local :8080 API. The localhost-backend commits live on
  `audio-playback-perf`, not `main`.

## Not done / notes

- `tests/setup.js` (legacy, not referenced by the Vite config) still has `require("kali")`. Left alone.
- Slicing (`sliceAudioBuffer`, `applyEnvelope` for slices) still runs on the main thread. It's cheap, but it could
  move to the worker later.
