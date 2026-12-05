# Clip Playback Review: Where the Remaining Costs Are

A review of how clips get from a script's `DAWData` to sound: preparation in `src/app/postRun.ts`, scheduling
in `src/audio/player.ts` and `src/audio/common.ts`, and offline export in `src/audio/renderer.ts`. Effects are
covered by `effect-graph.md` and `effect-refactors.md` and are left out here, except where clip playback and
effects interact (muting).

Code references are to `main` unless noted. Several fixes already exist on other branches; this doc lists them
first so the findings below only cover what is still open.

Contents:

- [Already covered elsewhere](#already-covered-elsewhere)
- [How clip playback works today](#how-clip-playback-works-today)
- [Findings](#findings), most promising first
- [Summary](#summary)

---

## Already covered elsewhere

| Problem | Where | Status |
|---|---|---|
| Effect graphs leak on stop and re-run | fix-plan item 2, branch `audio-perf-fix-effect-graph-leak` | fixed on branch |
| Clip cache and sound cache never shrink | `plan-clip-cache.md`, branch `audio-perf-fix-clip-cache-budget` | fixed on branch |
| Loop mode builds a second effect graph per pass | `plan-loop-graph.md`, branch `audio-perf-fix-loop-graph` (option B: one effect graph, new clip sources per pass) | fixed on branch |
| DAW re-renders every clip during playback | `plan-daw-redraw.md` | planned |
| Time-stretching blocks the main thread during a run | branch `audio-perf-fix-timestretch-in-worker` | fixed on branch |
| Stretch each sound once per tempo instead of per slice | `plan.md` "Design: slice clip cache", option 4 | planned |
| `TempoMap.slice` returns wrong points (affects clip cache keys) | `issue-tempo-map-slice.md` (referenced from `plan-clip-cache.md`) | open |

---

## How clip playback works today

```mermaid
flowchart TD
    run["Script runs<br/>(DAWData: tracks, clips with filekey/measure/start/end)"]
    subgraph post["postRun (main thread, once per run)"]
        direction TB
        p1["loadBuffers: one getSound() per clip"]
        p2["fixClips: expand loops into one clip per repetition,<br/>slice and time-stretch each (clipCache)"]
        p3["checkOverlap: remove clips that overlap an earlier one"]
        p4["addMetronome: 4 clips per measure on track 0"]
        p1 --> p2 --> p3 --> p4
    end
    subgraph play["player.play (main thread, every play, seek, re-run, loop pass)"]
        direction TB
        q1["for every track: buildEffectGraph"]
        q2["for every clip in the play range:<br/>new AudioBufferSourceNode, start(when, offset, duration)"]
        q1 --> q2
    end
    subgraph clear["clearAudioGraph (on the next handover)"]
        direction TB
        c1["for every source: stop(t), setTimeout(disconnect)"]
    end
    run --> post --> play --> clear
```

Per track the audio path is: clip sources → `trackGain` (the mute point) → effect chain → mix → mix track's
effects → `out` → destination. Track 0 (the mix track) holds the metronome clips, which bypass the mix effects
and go straight to `out`.

What each user action costs:

| Action | Clip sources created | Effect graphs built |
|---|---|---|
| Play | every clip from the play position to the end (or loop end) | 1 per track |
| Seek, re-run, loop on/off | same again, the old graph stops at the next bar | 1 per track |
| Loop pass (`main`) | the whole pass, built one pass early | 1 per track |
| Loop pass (`audio-perf-fix-loop-graph`) | the whole pass, built one pass early | 0 |
| Mute, solo, bypass | none (gain or bypass change) | 0 |

---

## Findings

Each finding says what the code does, why it costs, what to change, whether the change can alter the sound,
and how to verify it.

### 1. Overlapped clips are sliced and time-stretched, then thrown away

**Code.** `postRun` calls `fixClips` (slice + stretch every clip, `postRun.ts:35`) before `checkOverlap`
(remove clips that overlap an earlier clip on the same track, `postRun.ts:37`). So every overlapped clip pays the
full slice and stretch, and gets a `clipCache` entry, before it is dropped.

This answers the open question in experiment 5 ("the DAW showed 138 clips for 500 sections, but all 500 appear to
be sliced and stretched"): yes, all 500 are processed, and 362 are discarded.

**Cost.** Experiment 5 measured ~1 ms of stretching per slice. For `slice_stress.py` (500 sections, 138 survive),
skipping the overlapped ones would save ~360 of ~500 ms of stretch time per cold run, and 72% of the new
clip cache entries. With the time-stretch worker branch the saving moves off the main thread but is the same
amount of work.

**Change.** `checkOverlap` only reads `measure`, `start` and `end`, and all of those are known before any audio
is touched:

- `end` for `end = 0` clips comes from the source buffer's duration and the clip's tempo (`fixClips`,
  `postRun.ts:214-235`), not from the sliced or stretched buffer.
- Loop expansion (`fixClip` start/end and `posIncrement`) also only needs durations. The one place that reads a
  processed buffer is `roundUpToDivision(buffer.duration, ...)` for tempoless clips (`postRun.ts:308`); the
  sliced duration there is `(end - start)` converted at the clip tempo, so it can be computed without slicing.

Split `fixClips` into a **layout** pass (expand loops, compute `measure`/`start`/`end`, no audio) and a
**render** pass (slice, stretch, envelope, cache). Run `checkOverlap` between them. This is fix-plan item 7's
first half.

**Sound.** Same sound: the surviving clips are processed exactly as today.

**Verify.** `slice_stress.py` at 80 BPM, cold cache: stretch time in the CPU profile (`scripts/profile-run.js`)
drops by ~72%; clip cache entries after one run = clips in the DAW. `npm run test:scripts` passes unchanged (the
results hold the post-overlap clips).

### 2. Every clip in the play range is scheduled up front

**Code.** `playTrack` calls `playClip` for every clip, and `playClip` creates, connects and starts an
`AudioBufferSourceNode` for each clip from the play position to the end (`common.ts:40-65`). This happens on every
play, seek, re-run and loop toggle, and, on `main`, a whole loop pass ahead. The loop-graph branch keeps this
shape (`schedulePass` schedules a whole pass at its start).

**Cost.** Two possible costs:

- **Main thread:** constructing, connecting and starting thousands of nodes in one task, at the moment the user
  presses Play or re-runs. Plus, on the loop-graph branch, one `ended` listener per source.
- **Audio thread:** a source that is connected and waiting for its start time is still part of the rendering
  graph. Whether Chrome processes it every render quantum (128 samples) is unmeasured. If it does, a song with
  2,000 scheduled clips pays for 2,000 idle nodes, ~345 times a second.

Measurement: see [Measurements](#measurements).

**Change.** A lookahead scheduler, the standard Web Audio pattern: keep a cursor per track, and on a timer
create sources only for clips that start within the next few seconds.

- Window and tick: background tabs clamp timers to 1 s (tabs playing audio are exempt from Chrome's intensive
  throttling, but not from the 1 s clamp). A 3 s window checked every 0.5-1 s stays ahead of that.
- Clips that are already playing at the play position are scheduled immediately, as today (`start(when,
  offset, ...)`).
- Seek, re-run and loop handover already work by stopping one graph at a time `T` and starting another; the
  scheduler just starts its cursor at `T`.
- On the loop-graph branch, `schedulePass` becomes "move the cursor back to the loop start at the pass time",
  so a pass never exists twice.
- The offline renderer keeps scheduling everything (no real time, no timers).

**Sound.** Same sound, if the window is long enough that no clip is scheduled late. Worth a guard: if a tick
finds a clip whose start time has already passed, start it with the right offset and log it.

**Verify.** Debug panel "running clip sources" stays near the number of clips in the window instead of the
whole song. Loop, seek and re-run tests from `audio-perf-fix-loop-graph`'s scenario harness. A minute with the
tab in the background.

### 3. The metronome builds 4 clips per measure, even when it's off

**Code.** `addMetronome` (`postRun.ts:372-394`) adds a clip every quarter measure for the whole song to track 0.
The metronome is off by default (`dawState.ts:89`); "off" means track 0's `trackGain` is set to 0
(`getMuted`, `dawState.ts:270-278`). So every play creates and starts `4 × measures` sources that play into a
zero gain: 400 for a 100-measure song, 2,000 when looping 5 times on the loop-graph branch.

`renderBuffer` (export) also schedules all of them and then mutes them (`renderer.ts:39-41`).

For a typical song that is a large share of all sources: a 32-measure song with 8 tracks of 1-measure loops has
256 music clips and 128 metronome clips.

**Change.**

- Stop adding metronome clips to `DAWData` in `postRun`. The player schedules clicks itself, only while the
  metronome is on, from two shared buffers. Turning it on mid-play schedules from the next beat. With
  finding 2's scheduler, clicks are just another lookahead source.
- `renderBuffer` doesn't schedule them at all.
- Other users of track 0's clips: CAI analysis already skips `METRONOME` keys (`cai/analysis/index.ts:99`).
  `tests/vitest/scripts/*.results.js` include the metronome clips and would need regenerating, which is a big but
  mechanical diff. A smaller first step that keeps `DAWData` unchanged: skip clips on track 0 in `playTrack` when
  the metronome is off, and always in `renderBuffer`.

**Sound.** Same sound.

**Verify.** Metronome toggled on and off while playing, while looping, and while paused; the click stays on the
beat after a seek and across loop passes. Export a song and compare the file with today's (bit-identical).

### 4. Looped clips become one source per repetition

**Code.** `fixClips` expands a looped clip (`fitMedia`, `insertMedia` with `end` past the sound) into one clip per
repetition (`postRun.ts:244-252`), and each becomes its own source. A 1-measure loop across 64 measures is 64
sources. Repetitions with the same `start`/`end` and a constant tempo already share one buffer through
`clipCache`.

**Change (optional).** At scheduling time, merge runs of loop children that share a buffer and are spaced exactly
`posIncrement` apart into one source with `loop = true`, `loopStart = 0`, `loopEnd = period`. Limits:

- Only when `buffer.duration >= period`. The 16th-note rounding in `fixClips` (the MP3 drift fix) can make the
  period longer than the buffer, and a native loop can't insert the gap; `loopEnd` past the buffer is clamped.
- Only constant tempo across the run (otherwise each repetition is stretched differently and has its own buffer).
- The last, shorter repetition is handled by `stop()` / the `duration` argument.

**Sound.** Should be sample-identical when the conditions hold (the native loop and separate starts both land on
sample frames), but needs an offline render comparison.

**Priority.** Low if finding 2 is done: with lookahead, loop children only cost a node each while they are near
the playhead. Worth it only if the measurements show per-source cost matters on its own.

### 5. Clearing a graph sets one timer per clip

**Code.** `clearAudioGraph` calls `window.setTimeout(() => source.disconnect(), delay * 1000)` for every clip
source (`common.ts:25-28`), so a re-run of a 2,000-clip song queues 2,000 timers. On the loop-graph branch,
each source also gets an `ended` listener that does `clips.indexOf(source)` + `splice`, which is O(n) per source
and O(n²) per pass.

**Change.** One timer per graph that disconnects all its sources. Keep clip sources in a `Set` on the loop-graph
branch (`delete` is O(1)). With finding 2 the lists stay small anyway.

**Sound.** Same sound.

### 6. `checkOverlap` compares every pair of clips

**Code.** `checkOverlap` sorts each track's clips by `measure` but the inner loop always runs to the end of the
track (`postRun.ts:334-348`), and removes with `splice`. That is O(n²) per track.

**Change.** Since clips are sorted by start, stop the inner loop at the first clip that starts at or after
`clipEnd - margin`; nothing later can overlap. Same result, O(n log n) for typical tracks.

**Sound.** Same output (same clips removed, same warnings).

### 7. Muted tracks keep playing into a zero gain

**Code.** Muting (and solo, which mutes the others) sets the track's `trackGain` to 0 (`player.ts`
`setMutedTracks`). `trackGain` sits before the effect chain, so the clip sources keep playing and the effects
receive silence. Experiment 6 found Chrome stops processing nodes whose input stays silent once their tails
ring out, so muted effects may already be nearly free. That is unmeasured for muted tracks specifically.

**Change, if the measurement shows a cost.** On mute, also disconnect the track's effect output from the mix
(reconnect on unmute). A subgraph that isn't connected to the destination is not pulled by the renderer.
Clip sources must keep their schedule so unmute is instant.

**Sound.** Same sound, except effect tails on a muted track are cut instead of fading into the zero gain, which
is inaudible because the track is muted.

### 8. The context asks for the smallest output buffer

**Code.** `context.ts` creates the context with `latencyHint: "interactive"`, the smallest buffer the device
allows. EarSketch never plays anything live: playback, seeks and loop passes are all scheduled ahead, so a larger
output buffer mainly delays the start of Play and of sound previews by a few tens of ms.

A larger buffer gives the audio thread more slack per callback, which reduces dropouts when a callback
occasionally runs long (garbage collection, other tabs, a busy Chromebook). It doesn't raise the average
budget: a graph that needs more than 100% of a core still fails.

**Change.** Try `latencyHint: "playback"` (or a number such as 0.05 s) on a Chromebook at the track count where
`stress.py` starts to crackle. If dropouts fall, switch. The playhead uses `context.currentTime`, which runs
ahead of what is heard by `context.outputLatency`; subtract it in `getPosition` so the playhead stays in sync
with the larger buffer.

**Sound.** Same sound. Latency changes only.

Also in `context.ts`: the sample rate is forced to 44.1 kHz. On 48 kHz hardware the browser resamples the output.
That is a small, fixed cost and keeps clip buffers at their decoded rate, so leave it.

### 9. Small main-thread costs per run and per play

Minor, listed so they're not rediscovered:

- `loadBuffers` (`postRun.ts:115-127`) calls `getSound` once per clip, not once per sound, and each call builds a
  new `{ ...metadata, buffer }` object. `getClipTempo` awaits once per clip. Deduplicating by `filekey` is a
  few lines.
- `TempoMap.measureToTime` walks the tempo points from the start on every call (`tempo.ts:91-113`). `playClip`
  calls it per clip and `getPosition` builds a new `TempoMap` every call (every DAW tick). With constant tempo
  that's trivial; with tempo automation of many points it's O(clips × points). Precomputing cumulative times would
  make each lookup a binary search.
- `playClip` skips a clip only when `endTime < clipStartTime`, so a clip that starts exactly at the end of the play
  range is scheduled with duration 0.

---

## Measurements

Pending: `bench/clip-bench.html`.

---

## Summary

| # | Change | Saves | Sound | Effort |
|---|---|---|---|---|
| 1 | Remove overlapped clips before slicing and stretching | ~72% of stretch time on overlap-heavy scripts | same | small |
| 2 | Lookahead clip scheduler | node creation at Play; idle scheduled sources (pending measurement) | same | medium |
| 3 | Don't schedule metronome clicks while it's off; never in export | 4 sources per measure on every play | same | small (first step) |
| 4 | Native looping for loop children | sources per looped clip | same (verify) | small, low priority |
| 5 | One disconnect timer per graph; `Set` for clip lists | timers and O(n²) splices | same | trivial |
| 6 | Early exit in `checkOverlap` | O(n²) → O(n log n) | same | trivial |
| 7 | Disconnect muted tracks' effects | muted effect processing (pending measurement) | same | small |
| 8 | Larger output buffer | dropouts from occasional long callbacks | same | trivial, needs a Chromebook test |
| 9 | Per-clip `getSound`, tempo lookups | a few ms | same | trivial |
