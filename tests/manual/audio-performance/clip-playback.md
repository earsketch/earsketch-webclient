# Clip Playback Review: Where the Remaining Costs Are

A review of how clips get from a script's `DAWData` to sound: preparation in `src/app/postRun.ts`, scheduling
in `src/audio/player.ts` and `src/audio/common.ts`, and offline export in `src/audio/renderer.ts`. Effects are
covered by `effect-graph.md` and `effect-refactors.md` and are left out here, except where clip playback and
effects interact (muting).

Code references are to `main` unless noted. Several fixes already exist on other branches; this doc lists them
first so the findings below only cover what is still open. Costs come from `bench/clip-bench.html`
(see [Measurements](#measurements)), in the same unit as experiment 9: **render-thread ms per second of audio**,
so 10 ms/s = 1% of one core. For scale, one REVERB is ~12 ms/s.

Contents:

- [Already covered elsewhere](#already-covered-elsewhere)
- [How clip playback works today](#how-clip-playback-works-today)
- [Measurements](#measurements)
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

What each user action creates:

| Action | Clip sources created | Effect graphs built |
|---|---|---|
| Play | every clip from the play position to the end (or loop end) | 1 per track |
| Seek, re-run, loop on/off | same again; the old graph stops at the next bar | 1 per track |
| Loop pass (`main`) | the whole next pass, built one pass early | 1 per track |
| Loop pass (`audio-perf-fix-loop-graph`) | the whole next pass, built one pass early | 0 |
| Mute, solo, bypass | none (gain or bypass change) | 0 |

---

## Measurements

`bench/clip-bench.html` is standalone (plain Web Audio, no app code), so it runs from `file://`. Render cases
build a graph in an `OfflineAudioContext` (stereo, 44.1 kHz), render 30 s and report the median of 5 renders
after a warm-up. Main-thread cases time a synchronous block, median of 5. Run 2026-12-04 on an Apple Silicon Mac,
Playwright's Chromium 147, headed; raw numbers in `bench/clip-results-2026-12-04-mac.json`.

### Sources that are waiting to start cost render time

| Case | ms to render 30 s | ms/s |
|---|---|---|
| Baseline: 1 looping source | 7.6 | 0.25 |
| + 2,000 sources **waiting** (start after the render ends) | 4,140 | **138** |
| + 2,000 sources that **finished** in the first 0.5 s | 80 | 2.4 |
| 2,000 sources back to back across the render (like a song) | 2,130 | 71 |
| A looped clip as 30 back-to-back 1 s sources | 36.6 | 1.2 |
| The same looped clip as 1 source with `loop = true` | 7.3 | 0.24 |

- **A connected source that is waiting for its start time costs ~0.07 ms/s, every render quantum, until it
  starts.** 2,000 waiting sources cost 138 ms/s, 14% of a core, as much as ~11 REVERBs. The smoke run with 200
  sources gave the same per-source cost (0.065 ms/s), so it is linear in the number waiting.
- Finished sources cost nothing measurable: Chrome drops them from the render graph.
- Back to back, half the sources are waiting on average, so the song-like case costs half the waiting case.
- About **175 waiting sources cost as much as one REVERB.**

What that means for songs at 120 BPM, counting the metronome (4 clicks per measure, see finding 2). The last
column assumes a 3 s window (1.5 measures):

| Song | Sources at Play | Cost at Play | Same with a 3 s lookahead window |
|---|---|---|---|
| 32 measures, 8 tracks of 1-measure loops | 256 + 128 metronome | 26 ms/s (~2 REVERBs) | ~1 ms/s |
| 100 measures, 16 tracks of 1-measure loops | 1,600 + 400 metronome | 138 ms/s (~11 REVERBs) | ~2 ms/s |
| Experiment 3a: 500 sections in a 12 s loop | 500 per pass + the next pass waiting | 35-70 ms/s for the whole session | ~9 ms/s |

The cost falls as the song plays and clips start, so it hits hardest right after Play, seek and re-run, which
is when live coding also builds new effect graphs. In loop mode the next pass waits for a whole pass, on `main`
and on the loop-graph branch, so the cost never falls below one full pass.

The offline context runs the same Chromium render code as a real-time one, but a real-time check is still
worth doing (Debug panel dropouts with and without lookahead, see finding 1).

### Muted effect chains still cost a quarter

40 tracks, each a looping source → `GainNode` → 8 lowpass `BiquadFilterNode`s whose `frequency` is driven by a
`ConstantSourceNode` (the way `makeParam` drives effect parameters):

| Case | ms to render 30 s | ms/s | Per track |
|---|---|---|---|
| Playing (gain 1) | 8,020 | 267 | 6.7 |
| Muted: gain 0 before the chain (what mute does today) | 1,948 | 65 | 1.6 (24%) |
| Muted and the chain disconnected from the destination | 43 | 1.4 | ~0 |

Silent input lets Chrome skip some of the work, but filters with audio-rate parameters keep ~24% of their cost
while muted. A chain that isn't connected to the destination costs nothing.

### Main thread: small

| Case (2,000 sources) | ms |
|---|---|
| Create, connect and start | 14.7 |
| `stop` + one `setTimeout(disconnect)` per source (scheduling) | 1.1 |
| `stop` + one `setTimeout` for all | 0.2 |
| Remove each from an array with `indexOf` + `splice` | 0.2 |
| Remove each from a `Set` | 0.1 |

| `checkOverlap`, one track | Full scan (today) | Early exit |
|---|---|---|
| 500 clips | 0.2 ms | 0.1 ms |
| 2,000 clips | 1.2 ms | 0.5 ms |
| 10,000 clips | 9.9 ms | 5.2 ms |

None of these matter next to a run's ~600-1200 ms (experiment 5).

---

## Findings

Each finding says what the code does, why it costs, what to change, whether the change can alter the sound,
and how to verify it.

### 1. Every clip in the play range is scheduled up front, and waiting clips cost render time

**Code.** `playTrack` calls `playClip` for every clip, and `playClip` creates, connects and starts an
`AudioBufferSourceNode` for each clip from the play position to the end (`common.ts:40-65`). This happens on every
play, seek, re-run and loop toggle, and a whole loop pass ahead. The loop-graph branch keeps this shape:
`schedulePass` schedules the whole next pass when the current one starts.

**Cost.** Each waiting source costs ~0.07 ms/s on the audio thread until it starts (see
[Measurements](#sources-that-are-waiting-to-start-cost-render-time)): 26 ms/s for a modest 32-measure song at
Play, 138 ms/s for a 100-measure, 16-track song. That is audio-thread budget the effects can't use, spent right
when Play, seek or re-run also builds new effect graphs. Main-thread cost is small (15 ms per 2,000 sources).

**Change.** A lookahead scheduler, the standard Web Audio pattern: keep a cursor into each track's clips (sorted
by start), and on a timer create sources only for clips that start within the next few seconds.

- Window and tick: background tabs clamp timers to 1 s (tabs playing audio are exempt from Chrome's intensive
  throttling, but not from the 1 s clamp). A 3 s window checked every 0.5-1 s stays ahead of that, and keeps
  waiting sources to a few seconds' worth.
- Clips already playing at the play position are started immediately with an offset, as today.
- Seek, re-run and loop handover already work by stopping one graph at time `T` and starting another; the new
  scheduler's cursor starts at `T`.
- Loop passes: when the cursor reaches the loop end, it wraps to the loop start at the pass time. The next pass
  then never exists ahead of time, which also replaces `schedulePass` on the loop-graph branch.
- The offline renderer (`renderBuffer`) keeps scheduling everything at once: it has no real time and no timers,
  and its waiting cost only makes export slower.
- If a tick finds a clip whose start has already passed (the tab was frozen), start it with the right offset and
  log it, instead of dropping it or playing it late from the top.

**Sound.** Same sound, as long as the window is longer than the worst timer delay.

**Verify.**
- `bench/clip-bench.html` predicts the saving; confirm in real time with the Debug panel: running clip sources
  stay near a window's worth instead of the whole song, and the track count where `stress.py` starts to drop out
  goes up.
- Loop, seek and re-run scenarios from the loop-graph branch's harness: no gaps or doubles at pass boundaries.
- A minute with the tab in the background: clips still start on time.
- `npm run test:scripts` is unaffected (it checks `DAWData`, not scheduling).

### 2. The metronome schedules 4 clicks per measure, even when it's off

**Code.** `addMetronome` (`postRun.ts:372-394`) adds a clip every quarter measure for the whole song to track 0.
The metronome is off by default (`dawState.ts:89`), and "off" means track 0's `trackGain` is set to 0 (`getMuted`,
`dawState.ts:270-278`). So every play creates and starts `4 × measures` sources that play into a zero gain.
`renderBuffer` (export) also schedules all of them, then mutes them (`renderer.ts:39-41`).

**Cost.** They wait like any other source: 128 clicks in a 32-measure song cost ~9 ms/s at Play, 400 in a
100-measure song ~28 ms/s (2 REVERBs), all inaudible. In a sparse song they are a third or more of all sources.

**Change.**
- First step, no data changes: in `playTrack`, skip track 0's clips when the metronome is off (the player
  already gets the muted list), and always skip them in `renderBuffer`. Turning the metronome on mid-play
  schedules the clicks from the next beat; `setMutedTracks` already knows when track 0 changes.
- Later: stop adding metronome clips to `DAWData` and let the player generate clicks from two shared buffers.
  With finding 1's scheduler they are just another lookahead source. CAI analysis already skips `METRONOME`
  clips (`cai/analysis/index.ts:99`), but `tests/vitest/scripts/*.results.js` include them and would need
  regenerating (a large mechanical diff).

**Sound.** Same sound. Export stays bit-identical.

**Verify.** Metronome on and off while playing, looping and paused; the click stays on the beat after a seek and
across loop passes. Export a song and compare with today's file.

### 3. Muted tracks keep a quarter of their effect cost

**Code.** Mute (and solo, which mutes the others) sets the track's `trackGain` to 0 (`player.ts`
`setMutedTracks`). `trackGain` sits before the effect chain, so the chain stays connected and receives silence.

**Cost.** In the bench a muted chain of param-driven filters kept 24% of its cost; disconnected it cost nothing.
If REVERB keeps the same share (estimate, not measured), a student who solos one track in a 20-track song with
reverb on every track still pays for ~5 REVERBs' worth of muted chains. After the effect refactors (plain values instead of `ConstantSourceNode`-driven parameters, stage 2
in `effect-graph.md`) the muted share may drop on its own; re-measure then.

**Change.** On mute, also disconnect the track's effect output from the mix (or from `out` for track 0's chain),
and reconnect on unmute. Keep the clip sources scheduled so unmute is instant. With finding 1, a muted track
could also skip scheduling new clips, but that makes unmute wait for the next tick; not worth it.

**Sound.** Same, except effect tails on a track being muted are cut instead of fading into the zero gain, and that
track is muted anyway. Unmuting starts the chain from silence, so a reverb tail that would have been ringing
from earlier muted input is missing; also inaudible in practice since it was muted.

**Verify.** Bench: re-run the mute cases with the real effect classes (the `effect-bench.html` approach). In the
app: solo one track in `stress.py` with 40 reverb tracks, compare Debug panel dropouts before and after.

### 4. Overlapped clips are sliced and time-stretched, then thrown away

**Code.** `postRun` calls `fixClips` (slice + stretch every clip, `postRun.ts:35`) before `checkOverlap`
(remove clips that overlap an earlier clip on the same track, `postRun.ts:37`). Every overlapped clip pays the
full slice and stretch and gets a `clipCache` entry before it is dropped.

This answers the open question in experiment 5 ("the DAW showed 138 clips for 500 sections, but all 500 appear to
be sliced and stretched"): all 500 are processed, and 362 are discarded.

**Cost.** Experiment 5 measured ~1 ms of stretching per slice. For `slice_stress.py` (500 sections, 138 survive),
skipping the overlapped ones saves ~360 of ~500 ms of stretch time per cold run, and 72% of the new clip cache
entries. On the time-stretch worker branch the saving is worker time instead of main-thread time.

**Change.** `checkOverlap` only reads `measure`, `start` and `end`, and all three are known before any audio is
touched:

- `end` for `end = 0` clips comes from the source buffer's duration and the clip's tempo (`postRun.ts:214-235`),
  not from the processed buffer.
- Loop expansion (`fixClip`'s `start`/`end` and `posIncrement`) only needs durations. The one place that reads a
  processed buffer is `roundUpToDivision(buffer.duration, ...)` for tempoless clips (`postRun.ts:308`), and that
  duration is `(end - start)` measures at the slicing tempo, so it can be computed without slicing.

Split `fixClips` into a **layout** pass (expand loops, compute `measure`/`start`/`end`, no audio) and a
**render** pass (slice, stretch, envelope, cache), and run `checkOverlap` between them. This is fix-plan item 7's
first half.

**Sound.** Same sound: the surviving clips are processed exactly as today.

**Verify.** `slice_stress.py` at 80 BPM with a cold cache: stretch time in the CPU profile
(`scripts/profile-run.js`) drops by ~72%, and clip cache entries after one run equal the clips in the DAW.
`npm run test:scripts` passes unchanged.

### 5. The context asks for the smallest output buffer

**Code.** `context.ts` creates the context with `latencyHint: "interactive"`, the smallest buffer the device
allows. EarSketch never plays anything live: playback, seeks and loop passes are all scheduled ahead, so a larger
output buffer mostly delays the start of Play and of sound previews by a few tens of ms.

A larger buffer gives the audio thread more slack per callback, so fewer dropouts when a callback occasionally
runs long (garbage collection, other tabs, a busy Chromebook). It doesn't raise the average budget: a graph that
needs more than 100% of a core still fails.

**Change.** Try `latencyHint: "playback"` (or a number such as 0.05 s) on a Chromebook at the track count where
`stress.py` starts to crackle. If dropouts fall, switch. `getPosition` uses `context.currentTime`, which runs ahead
of what is heard by `context.outputLatency`; subtract it so the playhead stays in sync with the larger buffer.

**Sound.** Same sound. Latency only.

Also in `context.ts`: the sample rate is forced to 44.1 kHz, so 48 kHz hardware gets an output resampler. That is
a small fixed cost and keeps clip buffers at their decoded rate; leave it.

### 6. Looped clips become one source per repetition

**Code.** `fixClips` expands a looped clip (`fitMedia`, or `insertMedia` past the sound's end) into one clip per
repetition (`postRun.ts:244-252`), and each becomes its own source. A 1-measure loop across 64 measures is 64
sources. Repetitions with the same `start`/`end` at a constant tempo already share one buffer through `clipCache`.

**Cost.** Only the waiting cost of the extra sources (bench: a 30-repetition loop as separate sources cost
1.2 ms/s vs 0.24 for one looping source). With finding 1, almost nothing.

**Change (only if finding 1 isn't done).** At scheduling time, merge runs of loop children that share a buffer
and are exactly `posIncrement` apart into one source with `loop = true`, `loopEnd = period`. Only when
`buffer.duration >= period` (the 16th-note rounding in `fixClips` can make the period longer than the buffer, and a
native loop can't add the gap) and only at a constant tempo. Needs an offline render comparison.

### 7. Small main-thread costs

Measured or obviously small; listed so they aren't rediscovered.

- `clearAudioGraph` sets one `setTimeout(disconnect)` per source (`common.ts:25-28`): 1.1 ms per 2,000 sources.
  One timer per graph is tidier but saves ~1 ms.
- On the loop-graph branch, each source's `ended` listener removes it with `indexOf` + `splice`: 0.2 ms per 2,000.
  A `Set` is O(1) per removal, but it doesn't matter at these sizes.
- `checkOverlap`'s inner loop scans to the end of the track although clips are sorted (`postRun.ts:334-348`).
  Breaking at the first clip that starts at or after `clipEnd - margin` gives the same result; 1.2 → 0.5 ms for
  2,000 clips.
- `loadBuffers` calls `getSound` once per clip rather than once per sound, and `getClipTempo` awaits once per clip
  (`postRun.ts:97-127`). Not measured; a few ms at most.
- `TempoMap.measureToTime` walks the tempo points from the start on every call (`tempo.ts:91-113`), and
  `getPosition` builds a new `TempoMap` on every DAW tick. Trivial at constant tempo; O(clips × points) per play
  with long tempo automation. Precomputed cumulative times would make each lookup a binary search.
- `playClip` skips a clip only when `endTime < clipStartTime`, so a clip that starts exactly at the end of the play
  range is scheduled with a zero duration.

---

## Summary

| # | Change | Saves (measured or estimated) | Sound | Effort |
|---|---|---|---|---|
| 1 | Lookahead clip scheduler | ~0.07 ms/s per waiting source: 26-138 ms/s at Play for typical to large songs; a full pass in loop mode | same | medium |
| 2 | Don't schedule metronome clicks while it's off; never in export | 9-28 ms/s at Play | same | small |
| 3 | Disconnect muted tracks' effect chains | ~24% of each muted chain's cost | same (muted tails cut) | small |
| 4 | Remove overlapped clips before slicing and stretching | ~72% of stretch time on overlap-heavy scripts | same | small |
| 5 | Larger output buffer | dropouts from occasional long callbacks | same | trivial, needs a Chromebook test |
| 6 | Native looping for loop children | small; moot after 1 | same (verify) | small |
| 7 | Timers, splices, overlap scan, per-clip lookups | ~1-5 ms per run or play | same | trivial |

### Suggested order

1. **Finding 2, first step** (skip track 0 clips when the metronome is off, and in export): a few lines, no
   behavior change, and it removes the most common pointless sources.
2. **Finding 4**: run-time win for slice-heavy live coding, independent of playback.
3. **Finding 1**: the largest audio-thread win, and it simplifies loop passes on the loop-graph branch. Do it on
   top of that branch.
4. **Finding 3** after the effect refactors, if muted chains still cost something.
5. **Finding 5** whenever a Chromebook is available for testing.

### Open questions

- Real-time confirmation of the waiting-source cost (offline and real-time contexts share render code, but
  dropouts are what matter).
- The same bench on a Chromebook, and in Firefox and Safari: the waiting cost is a Chromium implementation detail
  and may be different or absent elsewhere.
