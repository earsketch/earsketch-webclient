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
   - `clipCache` (`postRun.ts`): byte-budgeted LRU with the current run's entries pinned (option 3 in
     "Design: slice clip cache" below). Check the `createAudioSlice` cache (`audioLibrary.cache.sounds`) too.
2. **Effect chain reuse** (removes the loop-mode doubling and per-pass rebuilds). Design below.
3. **DAW re-render:** move `playPosition` out of the root `DAW` component; memoize `Track`/`Clip`.
4. **Effect cost quick wins:** plain values for unautomated params, build only the chorus voices used,
   fix `DelayNode` max delay time.
5. **Whole-sound time-stretch cache** (option 4 in "Design: slice clip cache"). Experiment 5 found that
   time-stretching is ~43% of a slice-heavy run's CPU (~500 of ~1170 ms for 500 slices); slicing is ~10 ms.
   This fixes most of the run freeze (problem 4) and shrinks the slice cache to one entry per sound + tempo.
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

## Design: slice clip cache

### The caches today

| Cache | Where | Key | Holds | Cleared |
|---|---|---|---|---|
| Sound cache | `audioLibrary.cache.sounds` (`src/app/audiolibrary.ts`) | sound constant | metadata + full decoded `AudioBuffer` per downloaded sound; also `createAudioSlice`/`createAudioStretch` results (`NAME\|SLICE...`, `NAME\|STRETCH...`) | `clearCache()`: login and sound upload only |
| Clip cache | `clipCache` (`src/app/postRun.ts`) | `[filekey, start, end]`, plus tempo-map points for stretched clips | derived per-clip buffers: slice copy and/or time-stretched copy, with fades (`applyEnvelope`) | never |
| HTTP cache | browser | URL | compressed audio files | browser |

During a run, `loadBuffers` gets full decoded sounds from the sound cache, and `fixClip` slices and
time-stretches from those into new buffers stored in `clipCache`. Evicting a `clipCache` entry never causes
a re-download; a miss only re-slices and re-stretches from memory, at about the cost of a cold run
(~1 s per 500 stretched slices in experiment 3). The sound cache grows with the number of *distinct sounds*
(a few MB each), which is far slower and wasn't a problem in the experiments.

`clipCache` grows by one entry per distinct slice and is the source of the experiment 3 leak
(`makeBeatSlice` reaches it via `insertMediaSection`).

### Thrashing under live coding

With "keep only the clips used by the last run":

| Pattern | Result |
|---|---|
| Small edits, most clips unchanged | hits (common case) |
| A -> B -> A toggling (comment a section out/in, swap beat strings) | misses on every switch |
| Switching scripts/tabs and back | misses |
| Unseeded random slice points | always misses, under any policy; bounding memory is what matters |

A miss costs no more than a cold run, so thrashing makes runs slower but never breaks anything. A/B
toggling is a common live-coding habit, though, so a plain sweep would cause regular cold runs.

### Options

1. **Keep only the last run's entries (mark and sweep).** ~10 lines. Small memory footprint; toggling
   thrashes.
2. **Keep the last N runs (N = 2-3).** Covers A/B toggling; memory up to N x one run's slices
   (~280 MB for N = 3 in the unseeded stress test).
3. **Byte-budgeted LRU, current run pinned.** Never evict entries the current run uses. Evict the
   least-recently-used remaining entries once total bytes exceed a budget (e.g. 100-200 MB, possibly lower
   on low-memory devices via `navigator.deviceMemory`, which only Chrome-based browsers provide). A `Map`
   keeps insertion order, so a hit is `delete` + `set` to move the entry to the end. ~40 lines.
   Handles toggling, and memory has a hard limit.
4. **Change the cache granularity.** Today every slice gets its own cache entry (500 random slices =
   500 stretches, 500 entries). Instead:
   - Cache the **time-stretched whole sound**, keyed by sound + tempo. That's the expensive step, and entries
     scale with distinct sounds rather than slices.
   - Cut slices from it on every run without caching them: a fast memory copy, or play straight from the
     stretched buffer with `start(when, offset, duration)` plus a short gain envelope for the fades.

   Random slice points then almost always hit (2,000 `makeBeatSlice` slices of one loop = one stretch).
   This likely also shrinks the run freeze (problem 4) if stretching dominates it.
   Caveats:
   - Output changes slightly. Kali (WSOLA, `src/app/timestretch.ts`) warms up per call and handles
     edges differently, so stretch-then-slice is not sample-identical to slice-then-stretch. It may sound
     better (no stretch artifacts at slice edges), but needs a listening check and team agreement.
   - With a variable tempo map, a stretch depends on where the clip lands, so a whole-sound stretch can't
     be shared. Keep the current per-slice path there; constant tempo is the common case.

### Measured cost (experiment 5)

CPU profile of one Run of `slice_stress.py` (500 random sections, cold clip cache, warm sound cache):

| per run | 80 BPM (stretching) | 140 BPM (no stretching) |
|---|---|---|
| main thread busy | ~1170 ms | ~610 ms |
| time-stretch (Kali ~400 ms of it) | ~500 ms | 0 |
| slicing / fades | ~10 ms / ~2 ms | ~9 ms / ~2 ms |
| Skulpt script execution | ~320 ms | ~320 ms |

Whole-sound vs. per-slice stretching (same 6 source sounds, target 80 BPM):

| | audio stretched | time |
|---|---|---|
| per slice (today) | 500 slices, 162 s | ~500-560 ms, every run |
| whole sounds (option 4) | 6 sounds, 21 s | ~170 ms, first run only |

- Time-stretching is ~1 ms per slice, ~50x the cost of slicing, so caching *stretched* audio is what
  matters. The slice copies themselves can be redone every run.
- With option 4, re-runs with new random slice points hit the stretched-sound cache and need only ~10 ms of
  copying: estimated ~1170 ms -> ~620 ms per re-run. Stretched sounds here total ~12 MB.
- Whole-sound stretching costs ~2.6x more **per second of audio** (~8.3 vs ~3.2 ms/s; not investigated,
  possibly Kali scales worse than linearly with input length). A script that takes one short slice from
  each of many long sounds could therefore be slower on the first run. Mitigation: stretch the whole sound
  only when its slices cover enough of it or it's used a second time; otherwise keep the per-slice path.
- Open: the DAW showed 138 clips for 500 sections, but all 500 appear to be sliced and stretched. Check
  whether clips that end up overlapped are processed for nothing (cheap win if so).

### Decision

- **Now:** option 3, shipped with the teardown fix. It doesn't change the audio. Verify with the
  experiment 3 recipe: live buffer MB should level off at roughly the budget plus the current run's slices.
- **Next:** option 4 (whole-sound stretch cache, with the hybrid rule above, constant tempo only). Verify:
  - Experiment 5 profile: stretch time near 0 on re-runs, first-run stretch at or below today's.
  - Experiment 3: live MB flat across unseeded re-runs.
  - Listening check and offline render comparison against slice-then-stretch, since the output changes
    slightly at slice edges. Needs team sign-off.

  Option 3's budget then mostly applies to the small set of stretched whole sounds.
- **Unknown:** how often real students re-run with toggled sections. Anonymized script histories
  would show re-run patterns and help set the budget.
