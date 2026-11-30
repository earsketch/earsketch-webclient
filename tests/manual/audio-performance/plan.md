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

Status: hypotheses 1, 2, and 4a are confirmed, and 4b/4c are ruled out. Experiments 3 and 4 found
additional problems (slice memory, DAW re-render, loop-mode graph doubling). See `process.md`.

## Fix order (revised after experiments 1-4)

1. **Teardown + slice cache** (small, urgent; stops the silence and the memory growth):
   - `Effect.destroy()` stops every `ConstantSourceNode`/`OscillatorNode` it started and disconnects its
     nodes; `clearAudioGraph` and `pause()` call it. Reuse (step 2) needs this anyway for chains that are
     removed or replaced.
   - `clipCache` (`postRun.ts`): after each run, drop entries the run didn't use (mark and sweep), so
     unchanged slices still skip re-slicing and time-stretching. Check the `createAudioSlice` cache
     (`audioLibrary.cache.sounds`) too.
2. **Effect chain reuse** (removes the loop-mode doubling and per-pass rebuilds). Design below.
3. **DAW re-render:** move `playPosition` out of the root `DAW` component; memoize `Track`/`Clip`.
4. **Effect cost quick wins:** plain values for unautomated params, build only the chorus voices used,
   fix `DelayNode` max delay time.
5. **Profile the run freeze** before planning a fix.
6. Later, as needed: full effect param redesign (bypass), reverb rewrite, recovering a broken
   context without reload, lookahead clip scheduling.

Each fix is verified by reproducing the problem before and after, and by an offline render comparison
to confirm the audio output is unchanged (or changed only as intended).

## Design: effect chain reuse

### Why

In loop mode `player.play()` builds the next pass's entire graph as soon as the current pass starts, so
two full graphs are live the whole time, and the idle one costs as much as the playing one
(experiment 4: 40 reverb tracks are clean without loop and silent with loop on). Every loop pass, seek,
and re-run also rebuilds every effect node (~1,800 nodes for 20 reverb tracks). A `destroy()` fix alone
stops the unbounded growth but keeps the 2x loop cost.

### Shape

- Keep a persistent effect chain per track, identified by **track index + effect types in order**
  (the insertion order of `track.effects`, which `buildEffectGraph` already follows).
- **Play, loop pass, or seek:** create new clip `AudioBufferSourceNode`s only (as today), and re-time
  automation on the existing chains at the switch time T.
- **Re-run:** diff the new DAW data against the live chains.
  - Same identity: reuse the chain; params the new script no longer automates are reset to defaults.
  - Different identity, or track removed: build the new chain, `destroy()` the old one at T.
- **Stop:** `destroy()` everything, so the next play starts fresh.
- The offline renderer (`renderer.ts`) keeps its one-shot build.

### Automation switch at time T

EarSketch envelopes only produce holds (`setValueAtTime`, "square") and linear ramps
(`linearRampToValueAtTime`, "linear"). A ramp belongs to the event at its **end**. The "segment in
progress" at T is the one that starts at or before T and ends after it.

`cancelScheduledValues(T)` removes every event at or after T. That includes the end event of a ramp
crossing T, which deletes the whole ramp, so the value would sit flat from the ramp's start until T.
To fix it, re-insert the truncated ramp **in the same synchronous block** (automation calls in one task
reach the audio thread together):

```ts
param.cancelScheduledValues(T)
if (oldSegmentAt(T).isRamp) {
    // Same line as before, ending at T: old automation plays unchanged until T.
    param.linearRampToValueAtTime(oldEnvelopeValueAt(T), T)
}
scheduleEnvelopeFrom(param, newEnvelope, T)   // starts with setValueAtTime(newValueAt(T), T)
```

- Holds need no patch: cancelling keeps the held value until T.
- `oldEnvelopeValueAt(T)` reuses the interpolation already in `buildEffectGraph`
  ("Interpolate between previous point and next point").
- This is what `cancelAndHoldAtTime` does. **Use the manual version in all browsers.** It gives the same
  result for linear/step automation, keeps a single code path, and works in Firefox, which doesn't
  support `cancelAndHoldAtTime`.
- The rule is idempotent ("cancel from T, write the desired timeline from T"), so overlapping events like
  a re-run while a switch is pending, or a seek during a loop, just rewrite again.
- Schedule on `makeParam`'s `automation.offset` (bypass offset subtracted), not on the raw `AudioParam`.
- T needs a minimum lead over `context.currentTime` (e.g. if the next bar is under ~50 ms away, use the
  following bar). Otherwise part of the cancel lands inside audio that has already been rendered. The
  current code has the same edge case.

### Behavior change (accepted)

Reused chains keep their signal state:
- Delay/reverb **tails carry over** into the next loop pass and across re-runs instead of being cut at
  the switch.
- **LFO phase is continuous** (chorus, flanger, phaser, tremolo, ringmod) instead of restarting each pass.

This is how a DAW behaves and is considered an improvement. Consequences:
- Loop passes are no longer sample-identical.
- An exported render (fresh graph) can differ slightly at the start from what was heard while looping.

Open: whether a seek should fade the output briefly to cut tails.

### Verification

- **Switch correctness (offline):** render "script A, switching to script B at bar 3" through the reuse
  path. Compare it with A rendered to bar 3 joined to B rendered from bar 3. Before T it should match
  exactly; after T, any difference should be only the intended tail carry-over (check with effects whose
  state doesn't carry, e.g. FILTER, VOLUME, to get an exact comparison).
- **Experiment 1** (live-coding leak): running sources stay flat across re-runs.
- **Experiment 4** (loop doubling): 40 reverb tracks play cleanly with loop on.
- Seek during a loop, re-run during a pending switch, and tempo changes between runs.

### Fallback

If reuse proves too risky, build the next loop pass's graph just-in-time (~0.3–0.5 s before the
boundary) instead of a whole pass early. That keeps today's fresh-graph behavior, shrinks the doubling
to a brief overlap, and is a small change in `player.ts`, but every loop pass still rebuilds its nodes.
