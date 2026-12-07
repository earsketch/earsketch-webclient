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
- [Looping: should every pass get new clip sources?](#looping-should-every-pass-get-new-clip-sources)
- [A typical script](#a-typical-script)
- [An extreme script](#an-extreme-script)
- [A pathological script: 25,600 `makeBeat` hits](#a-pathological-script-25600-makebeat-hits)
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

## Looping: should every pass get new clip sources?

Only the clip sources are discussed here (the effect graph per pass is `plan-loop-graph.md`'s subject, solved on
`audio-perf-fix-loop-graph`).

### What happens today

On `main`, each pass's `playStart` timer calls `play()` for the next pass, which creates a source for every clip
in the loop region, starting one full pass later. The loop-graph branch does the same with `schedulePass`: no new
effects, but the whole next pass of sources still gets created when the current pass starts. So at any moment
the context holds the rest of the current pass plus all of the next one: on average **1.5 passes of sources**,
most of them waiting.

### New sources every pass are unavoidable, and fine

An `AudioBufferSourceNode` can only be started once (a second `start()` throws), so a clip that plays in every
pass needs a new node every pass unless its audio is looped natively. That is how the API is meant to be used:
sources are cheap fire-and-forget objects (15 ms of main thread per 2,000), and finished ones cost nothing on the
audio thread. **Creating new sources each pass isn't the problem; creating them a whole pass early is.**

### Three ways to play a loop's clips, measured

`bench/loop-bench.html` uses `OfflineAudioContext.suspend()` to create sources at the render times each strategy
would, so a waiting source is only counted from when the player would really create it. Same clips in every case
(the "sources created" totals match). Apple Silicon Mac, Chromium 147; raw numbers in
`bench/loop-results-2026-12-04-mac.json`.

| Strategy | 8 s loop (4 measures), 16 tracks × 32 clips per pass, 4 passes | 64 s loop (whole song), 16 tracks × 64 clips, 2 passes |
|---|---|---|
| Today: whole next pass at each pass start | 48.8 ms/s | 78.8 ms/s |
| Lookahead, 3 s window, 1 s tick | 14.4 ms/s | 6.0 ms/s |
| Lookahead, 1 s window, 0.25 s tick | 7.9 ms/s | 4.2 ms/s |
| Pre-mixed: each track's pass mixed into one buffer, 1 looping source per track | 2.8 ms/s | 2.6 ms/s |
| Pre-mix cost: JS mix-down / memory | 20 ms / 45 MB | 145 ms / 361 MB |

- **Today's loop costs 4-6.5 REVERBs' worth of audio thread on clip sources alone** for these sizes, for the
  whole time it loops, and more with a longer loop region (more of it waits).
- **Lookahead removes 70-95% of it.** What's left scales with clips per second, not with loop length: the short
  loop has 64 clips/s and keeps ~14 ms/s with a 3 s window; the song has 16 clips/s and keeps 6 ms/s.
- **Pre-mixing is the cheapest to play but not worth it.** It saves only 2-11 ms/s more than lookahead, and it
  costs a mix-down on every re-run, 45 MB for a 4-measure, 16-track loop and 361 MB for a 64 s one (about half the whole
  audio cache budget `plan-clip-cache.md` gives a 2 GB Chromebook). It also has to be redone when the loop selection
  changes, and needs a separate path for the first, partial pass. Not recommended.

Plan-loop-graph's option A (build the next pass ~1.5 s before it starts) sits in between: it removes the next pass
but keeps the current pass's waiting sources (on average half a pass), so it still grows with the loop length.

### Recommendation: lookahead that wraps at the loop end

Use finding 1's scheduler for loops too: the cursor wraps from the loop end to the loop start, with the pass's
start time added. A loop is then the same code path as plain playback, and there's never a "next pass" object.

- **A short loop inside the window** (e.g. a 1-measure, 2 s loop with a 3 s window): the tick wraps more than once.
  Each wrap creates the sources for one more pass, as today but only a window ahead.
- **Window size**: the table shows a 1 s window costs about half a 3 s one. But the window must cover the
  longest main-thread block, and **live coding blocks the main thread while it loops**: a re-run spends
  ~0.6-1.2 s in Skulpt and `postRun` (experiment 5; less with the time-stretch worker). Today the next pass is
  scheduled a whole pass ahead, so a re-run can never starve it; a 1 s lookahead could. So:
  - Default to a ~2 s window and a 0.5 s tick.
  - Before a run starts (`runner.run`), ask the player to top up to the end of the current pass or 5 s,
    whichever is sooner, so the run's block can't cause a gap. The re-run's handover then replaces those sources
    at the next bar, as today.
  - Measure how long the main thread is actually blocked during a re-run (longest single task, not total busy
    time) before settling the numbers.
- **Seek, loop selection changes, loop on/off**: today these stop the graph at the next bar and build a new one.
  With lookahead the old graph's waiting sources are at most a window's worth, so the handover also gets cheaper.
- **Timing**: start times are the same numbers as today (`waStartTime + offset`), so passes stay sample-accurate
  and seamless. The `ended` bookkeeping on the loop-graph branch keeps working unchanged.

---

## A typical script

Most EarSketch scripts have about **10 tracks with 2-20 clips each** (20-200 clips), a few effects (mostly VOLUME,
sometimes a REVERB or a DELAY), and the metronome off. The numbers above use large songs to make costs visible; this
section measures the typical size. Assumed: 32 measures at 120 BPM (64 s), so the metronome adds 128 clicks.
`bench/loop-bench.html` with `loop=64&passes=2`, looping the whole song; raw numbers in
`bench/loop-results-typical-2026-12-05-mac.json`.

| Clip sources, looping the whole song | Today | Lookahead, 3 s window |
|---|---|---|
| 10 tracks × 2 clips | 3.1 ms/s | 1.8 ms/s |
| 10 tracks × 20 clips | 15.3 ms/s | 2.6 ms/s |
| Metronome, off (128 muted clicks) | 8.7 ms/s | 0.7 ms/s |
| **Typical clips + metronome** | **12-24 ms/s** | **2.5-3.3 ms/s** |

The effects of the same script, from experiment 9a:

| Effects | ms/s |
|---|---|
| 10 × VOLUME | 8 |
| + 1 DELAY | 1.8 |
| + 1 REVERB | 11.7 |
| **Typical effects** | **8-22 ms/s** |

What that means:

- **In loop mode, a typical script's clip sources cost about as much as all its effects.** Together that's
  ~20-45 ms/s, 2-4.5% of one core on this Mac. A Chromebook is slower (not yet measured), but a typical script
  shouldn't drop out by itself. The reported dropouts came from leaked graphs (fixed on
  `audio-perf-fix-effect-graph-leak`) and from heavy scripts (many tracks, slices, reverbs), so the large-song
  numbers above still matter for those.
- **The muted metronome is the largest single clip cost in a typical script**: 8.7 ms/s while looping, about one
  REVERB, for clicks nobody hears. With 2 clips per track it's ~75% of the clip-source cost. Skipping it
  (finding 2) is a few lines and helps every script.
- **Lookahead** saves another 1.3-12.7 ms/s for typical scripts in loop mode. That's real, but it's medium effort
  and mainly matters for scripts at the 20-clips-per-track end and above.
- **Without looping**, the cost at Play is the same as one pass waiting (20-200 clips + 128 clicks: 10-23 ms/s)
  and falls to zero by the end of the song.
- **Muted tracks (finding 3)** hardly matter here: a muted VOLUME keeps ~0.2 ms/s, a muted REVERB ~2.8 ms/s
  (24% share from the bench, not measured on REVERB itself).
- **Overlapped clips (finding 4)** are rare in typical scripts; that finding is for slice-heavy live coding.
- For comparison, VOLUME is ~100% plumbing (experiment 7), so the effect refactors in `effect-refactors.md` would
  cut the 8 ms/s of 10 VOLUMEs to a fraction. For a typical script, the metronome fix and the VOLUME refactor are
  the two biggest wins per line of code.

---

## An extreme script

The same 32-measure song looped whole, but with **500-1,000 clips** (10 tracks × 50 or 100), VOLUME on a few
tracks and REVERB on 1-3. Counts like this come from `makeBeat` drum patterns (each hit is its own clip: a
16th-note pattern over 32 measures is up to 512 clips on one track), short `fitMedia` loops, and slice-based live
coding. `loop-bench.html`, `loop=64&passes=2`; raw numbers in `bench/loop-results-extreme-2026-12-05-mac.json`.

| Clip sources, looping the whole song | Today | Lookahead, 3 s window | Lookahead, 1 s window |
|---|---|---|---|
| 10 tracks × 50 clips | 36.5 ms/s | 3.5 ms/s | 2.6 ms/s |
| 10 tracks × 100 clips | 74.4 ms/s | 5.1 ms/s | 3.5 ms/s |
| Metronome, off | 8.7 ms/s | 0.7 ms/s | 0.6 ms/s |
| **All clip sources** | **45-83 ms/s** | **4-6 ms/s** | **3-4 ms/s** |

| Effects (experiment 9a) | ms/s |
|---|---|
| 3 × VOLUME | 2.4 |
| 1-3 × REVERB | 11.7-35.1 |
| **Total** | **14-38 ms/s** |

What that means:

- **Here the clip sources cost more than the effects: 1.2-6x as much, the same as 4-7 extra REVERBs.** Clips plus
  effects come to ~60-120 ms/s, 6-12% of a core on this Mac. A Chromebook is slower (not yet measured); if it's
  3-5x slower, that's 20-60% of its budget before anything else runs.
- **The cost grows with how many clips are waiting, not how many play.** Today ~1.5 passes are waiting at any time
  in loop mode. Without looping it's 43-78 ms/s at Play, falling to zero by the end of the song.
- **Re-runs briefly double it.** At a re-run handover the old graph's waiting sources stay until their `stop()`
  time at the next bar while the new graph's whole set is already waiting.
- **Lookahead cuts clip-source cost by 90-95%, to 4-6 ms/s.** At this size that's the largest single
  audio-thread win in this review, more than removing two REVERBs.
- **Run time also matters at this size.** If the clips are slices or need time-stretching (a sound's tempo doesn't
  match the script's), each costs ~1 ms per cold run (experiment 5), so 0.5-1 s per run. That's finding 4 and the
  time-stretch worker branch.
- Pre-mixing (one looping source per track) would go down to 1.7 ms/s, but needs 226 MB for this song. Still not
  worth it.

---

## A pathological script: 25,600 `makeBeat` hits

Shared by the team as a script that makes the page crawl (`scripts/visual_load.py`):

```py
from earsketch import *
makeBeat(OS_LOWTOM04, 1, 1, "0"*16*16*100)
setEffect(1, VOLUME, GAIN, -12)
```

The beat string has 25,600 steps, all hits, at 16 steps per measure: **25,600 clips over 1,600 measures**, each a
16th note long, plus **6,400 metronome clicks**. Every clip has the same slice, so `clipCache` holds one buffer and
audio preparation is cheap. Everything else scales with the clip count.

Measured on 2026-12-05: Apple Silicon Mac, Playwright's Chromium 147, headed, **dev build** (React development
mode is a few times slower than production, so the React numbers are pessimistic; the browser's rendering numbers
aren't affected). Routines: `scripts/measure-daw-load.js`, `scripts/paint-ab.js`, `scripts/audio-underruns.js`
(run with `playwright-cli run-code --filename=...`).

### What the user sees

| Phase | Main thread busy | Frame rate | Longest freeze |
|---|---|---|---|
| Run (click until the DAW is drawn) | 92% of 13 s | 1.3 fps | 9.4 s |
| Idle, nothing happening | 21% | 18 fps | 0.9 s |
| Move the editor cursor to another line, 10 times | 81% of 27 s (~2.5 s per move) | 3.4 fps | 2.9 s |
| Playing | 79% | 2.6 fps | 3.4 s |
| Audio while playing | **100% of the time in underrun: silent** | | |

The DAW holds 25,600 clip `<button>`s, 25,609 `<canvas>` elements and 112,000 DOM elements in total. Nothing is
virtualized. At the default zoom it wouldn't matter: `setDAWData` sets `trackWidth = 64000 / playLength` and a
measure is `trackWidth / 60` px wide (`MEASURES_FIT_TO_SCREEN = 61`), so this 1,601-measure song is ~0.67 px per
measure and ~1,070 px wide in total. The whole song is on screen, and each 16th-note clip (0.04 px) is held at the
2 px minimum width, so ~50 clips are stacked on every pixel. (Corrected 2026-12-05: an earlier version of this
section said the timeline was 64,000 px wide with ~400 clips on screen.)

### Where the time goes

**1. Every clip has its own canvas, and with 25,600 of them the page repaints on every frame.** At idle with the
clips in the DAW, Chrome repainted the whole document every frame: 56 paints in 2 s at 12-26 ms each (two traces), plus
~3.4 ms of layerizing per frame. Hiding parts of the clips with injected CSS isolates it:

| Idle, 2 s | Paints | Paint time |
|---|---|---|
| As is | 56 | 1,450 ms |
| Clip canvases hidden | 7 | 97 ms |
| Clip labels hidden | 31 | 876 ms |
| Clips hidden | 0 | 0 |
| No script run yet (4 s) | 8 | 3 ms |

No invalidation was recorded for those paints, and no CSS animations were running, so the canvases themselves
keep the document dirty. The likely cause is Chrome's canvas resource limits with tens of thousands of 2D
canvases, not verified. This branch's Debug panel runs a `requestAnimationFrame` loop that asks for a frame every
vsync; on `main`, which has no Debug panel, idle frames may be rarer, but every frame that does happen (playhead,
hover, any state change) pays the 12-26 ms paint. Each clip is drawn 2 px wide at this zoom, so its waveform isn't
readable anyway.

**2. Every `Clip` re-renders on any change it subscribes to, and each render translates five strings.** Each
`Clip` (`DAW.tsx:457`) has seven `useSelector`s, including the editor's cursor line (`selectEditorCursorLine`) and
`selectScriptMatchesDAW`. Moving the cursor to another line dispatches `setEditorCursorLine`
(`Editor.tsx:605`), the selected value changes for every clip, and all 25,600 re-render. Each render builds its
aria labels with five `t()` calls. Profile of the Run's first render: React ~9.1 s, of which `Clip` ~6.5 s and
**i18next 4.3 s**, plus ~8.3 s of native style/layout/paint. In the cursor-move profile, ~73% was native
rendering and i18next was the largest JavaScript cost.

**3. Playback re-renders the whole DAW every 60 ms.** `playPosition` is React state on the root `DAW`
(`plan-daw-redraw.md`), so every tick re-renders 25,600 clips, then repaints. `updatePlayArrows` also scans every
clip per tick (`DAW.tsx:1304`).

**4. Audio: 32,000 sources wait at Play.** At ~0.07 ms/s each (bench), that is ~2.2 s of render work per second of
audio. Measured in real time with `AudioContext.playbackStats`: **8.04 s of underrun in 8 s of playback, 1,503
underrun events**: the song is silence. This is the real-time confirmation of the waiting-source cost (finding 1).

**5. `postRun` spends ~0.7 s in `checkOverlap`.** These clips don't overlap, so nothing is removed and the inner
loop scans to the end of the track for every clip: 25,600² / 2 ≈ 330 million comparisons. Timed in Node: 738 ms
today, **0.5 ms** with the early exit from finding 7. That's ~40% of this script's 1.8 s `postRun`.

### What to change

Visual (DAW), most effect first:

- **Stop giving each clip a canvas.** Skip the waveform when a clip is narrower than ~8 px (cheapest, and the
  waveform is unreadable there anyway), or draw each track's waveforms into one canvas covering the visible range.
  Measured effect of hiding the canvases: idle paints 56 → 7 per 2 s.
- **Draw dense tracks as one image** (level of detail). When clips are narrower than a few pixels, as here at
  the default zoom, draw the track's clips into one canvas instead of one element per clip. This is what helps
  at the default zoom, where everything is on screen.
- **Render only the clips near the visible range** (horizontal virtualization), for when the user zooms in. Any
  zoom step clamps `trackWidth` to at least 650 (`zoomX`), ~10.8 px per measure, so this song becomes ~17,300 px
  wide with ~10% of it on screen. Clips are sorted by measure, so the visible range is a binary search.
  Accessibility needs care, since
  clips are tab stops with aria labels and Ctrl+I jumps from code to a clip: tabbing past the last rendered clip,
  or Ctrl+I to an off-screen clip, must scroll first and then focus. An alternative is one tab stop per track with
  arrow keys between clips (roving `tabindex`), which also shortens the tab order for big scripts; a design
  decision for the team.
- **Make `Clip` cheap and memoized.** Lift the cursor-line and script-matches-DAW selectors to `Track`, pass each
  clip a `highlighted` boolean, and wrap `Clip` in `React.memo`; a cursor move then re-renders only the clips whose
  highlight changes. Build the aria strings once per clip (memo on the clip) or only on focus, instead of five
  `t()` calls per render.
- **`plan-daw-redraw.md`** (play position out of React state) for playback, and dispatch the play arrows only when
  they change.

Audio and run time: findings 1 (lookahead: ~32,000 waiting sources → a window's worth), 2 (metronome: 6,400 of
them) and 7 (`checkOverlap` early exit: 738 → 0.5 ms).

Not measured yet: the same script on a production build and on a Chromebook, and how each fix changes the
numbers above. Each can be checked with the same three routines.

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
  throttling, but not from the 1 s clamp). A 2-3 s window checked every 0.5 s stays ahead of that, and keeps
  waiting sources to a few seconds' worth (window size trade-offs under Looping).
- Clips already playing at the play position are started immediately with an offset, as today.
- Seek, re-run and loop handover already work by stopping one graph at time `T` and starting another; the new
  scheduler's cursor starts at `T`.
- Loop passes: when the cursor reaches the loop end, it wraps to the loop start at the pass time. The next pass
  then never exists ahead of time, which also replaces `schedulePass` on the loop-graph branch. Measured and
  discussed in [Looping](#looping-should-every-pass-get-new-clip-sources): 70-95% less clip-source cost while
  looping, and a top-up before each run so a re-run's main-thread block can't starve the scheduler.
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
  Breaking at the first clip that starts at or after `clipEnd - margin` gives the same result. Small when clips
  overlap (the track shrinks as it goes: 1.2 → 0.5 ms for 2,000 random clips), but **O(n²) when they don't**:
  25,600 back-to-back `makeBeat` hits take 738 ms today and 0.5 ms with the early exit (see
  [the pathological script](#a-pathological-script-25600-makebeat-hits)). Worth doing first: it's one line.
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
| 1 | Lookahead clip scheduler, wrapping at the loop end | ~0.07 ms/s per waiting source: 26-138 ms/s at Play for typical to large songs; 70-95% of clip-source cost while looping (49 → 8-14 ms/s for a 4-measure, 16-track loop) | same | medium |
| 2 | Don't schedule metronome clicks while it's off; never in export | 9-28 ms/s at Play | same | small |
| 3 | Disconnect muted tracks' effect chains | ~24% of each muted chain's cost | same (muted tails cut) | small |
| 4 | Remove overlapped clips before slicing and stretching | ~72% of stretch time on overlap-heavy scripts | same | small |
| 5 | Larger output buffer | dropouts from occasional long callbacks | same | trivial, needs a Chromebook test |
| 6 | Native looping for loop children | small; moot after 1 | same (verify) | small |
| 7 | Timers, splices, overlap scan, per-clip lookups | ~1-5 ms per run or play | same | trivial |

### Suggested order

Ordered for typical scripts first, then heavy ones (see [A typical script](#a-typical-script)). First of all, two
one-line fixes for scripts with thousands of clips (see
[the pathological script](#a-pathological-script-25600-makebeat-hits)): the `checkOverlap` early exit (finding 7), and
no waveform canvas for clips narrower than ~8 px.

1. **Finding 2, first step** (skip track 0 clips when the metronome is off, and in export): a few lines, no
   behavior change, and the largest clip cost in a typical script (~9 ms/s, about one REVERB).
2. **Finding 1** (lookahead, wrapping at the loop end): another 1-13 ms/s for typical scripts in loop mode, and
   40-78 ms/s (90-95%) for scripts with 500-1,000 clips, more than their reverbs cost. Do it on top of the loop-graph branch.
3. **Finding 5** whenever a Chromebook is available: cheap, and it helps any script against occasional spikes.
4. **Finding 4** for slice-heavy live coding (run time, not playback).
5. **Finding 3** only if heavy scripts with muted reverbs still drop out after the effect refactors.

### Open questions

- Real-time confirmation of the waiting-source cost (offline and real-time contexts share render code, but
  dropouts are what matter).
- How long a typical song is. The typical-script numbers assume 32 measures; clip and metronome costs scale with
  length, effect costs don't.
- The same bench on a Chromebook, and in Firefox and Safari: the waiting cost is a Chromium implementation detail
  and may be different or absent elsewhere.
