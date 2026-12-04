# Plan: Stop Loop Mode From Doubling the Effect Graph (fix-plan item 3)

## The problem

In `src/audio/player.ts`, the `playStart` timer of every pass immediately calls `play()` for the next pass. That
builds the next pass's whole graph (every track's effects and clip sources) a full loop length before it plays.
Its effect sources start right away (`lfo.start()` with no time), so in loop mode two full graphs exist for the
whole pass.

Experiment 4 (`stress.py`, 40 tracks with REVERB, no re-runs):

| Loop | Running ConstantSourceNodes | Result |
|---|---|---|
| off | 320 | no dropouts |
| on | 640 | silent |

## Step 0: re-measure with the leak fixed

Experiment 4 was run before the leak fix, and experiment 6 later showed that Chrome stops processing nodes whose
input stays silent: leaked graphs only cost CPU while their tails ring. The upcoming graph has no audio input
until its pass starts, so it may already be nearly free, and experiment 4's silence may have been the leaked
graph from each pass ringing on top.

On `fix-effect-graph-leak` (or a branch with it):

1. `stress.py` with `TRACKS=40`, `EFFECT="REVERB"`, loop off vs on, 30 s each. Compare dropouts and the Debug
   panel's UI busy %.
2. Find the largest `TRACKS` with no dropouts in each mode. If loop-on supports about as many tracks as loop-off,
   the idle upcoming graph is cheap.
3. Offline check in `bench/effect-bench.html`: render N effect chains with running sources but silent input,
   vs. the same chains with input, vs. no chains. That isolates the idle cost.

The result decides the scope:

| Idle upcoming graph | What to do |
|---|---|
| nearly free | Close item 3 with a note. Optionally do option A for node count and memory. |
| costs as much as a playing one | Option A now, option B with item 6. |

## Option A: build the next pass shortly before it starts (small)

Build the upcoming graph ~1 s before the loop point instead of at the start of the pass.

```ts
// in the playStart callback, replacing the immediate play():
if (loop.on) {
    const passLength = endTime - startTime
    const elapsed = context.currentTime - waStartTime
    const buildIn = Math.max(0, passLength - elapsed - LOOP_LEAD_TIME)
    timers.loopPrepare = window.setTimeout(() => {
        const remaining = passLength - (context.currentTime - waStartTime)
        play(loop.selection ? loop.start : 1, remaining)
    }, buildIn * 1000)
}
```

- Add `loopPrepare` to `timers` and clear it in `clearAllTimers()`.
- `refresh()` and `setLoop()` already call `play()` themselves, so they need no change, but check they cancel
  `loopPrepare` first, or a second upcoming graph gets built.
- `LOOP_LEAD_TIME` must cover graph build time (tens of ms for big scripts) plus timer delay. Background tabs
  throttle timers to ~1 s; Chrome exempts tabs that are playing audio from intensive throttling. Start at 1.5 s
  and check with the tab in the background.
- Loops shorter than the lead time behave as today.

Result: one graph for most of each pass, two in the last ~1.5 s, plus the previous pass's ringing tails (on the
leak-fix branch). Average cost and node count drop; the peak at each loop point doesn't.

## Option B: one effect graph across passes (larger)

Build each track's effect chain once per play, and per pass create only new clip sources (`AudioBufferSourceNode`,
cheap) connected into the same chains.

- Split `buildEffectGraph` in `src/audio/common.ts` into building nodes and scheduling automation.
- Automation is scheduled in absolute context time from `waStartTime`. Each pass schedules its own segment
  shortly before it starts, without cancelling the current pass's ramps (`cancelScheduledValues` from the pass
  start time only).
- Mute, bypass and re-run (`refresh()`) still rebuild, as today.
- Tails ring into the next pass naturally, like a DAW loop, so the ring-out handover isn't needed for loops.

Result: never a second graph, no peak at the loop point. Overlaps with item 6 (`plan-effect-cost.md`), which
changes how parameters and automation are scheduled, so do them together.

## Verification

- `leak_demo.py` and `stress.py` with loop on: the Debug panel shows 1 graph for most of each pass (option A) or
  always 1 (option B), plus ringing graphs. No dropouts at loop points.
- Loop selection, changing the selection while playing, turning loop on/off while playing, seeking, re-running
  while looping: no gaps or double-playing at pass boundaries.
- Automation across the loop point (e.g. a VOLUME ramp over the whole loop) restarts correctly each pass.
- Tab in the background for a minute: passes still start on time.
- `npm test` and `npm run test:scripts` pass.
