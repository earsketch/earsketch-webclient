# Plan: Stop the DAW Re-rendering Every Clip During Playback (fix-plan item 4)

## The problem

`playPosition` is `useState` on the root `DAW` component in `src/daw/DAW.tsx`. During playback a `setInterval`
updates it every 60 ms (~16 times a second; experiment 3c said "every frame", which is wrong). Each update
re-renders the whole tree: every `Track`, `Clip`, `Automation`, the timeline and the measure line. None are
memoized, and each `Clip` runs 7 `useSelector`s and several `t()` calls.

Experiment 3c, ~1,700 clips, dev build:

| State | Long tasks in 10 s | Long-task time |
|---|---|---|
| playing | 117 | 8.5 s (85%) |
| paused | 0 | 0 |

Audio renders on its own thread, so this doesn't cause dropouts directly, but the editor gets sluggish while
playing, and it scales with clip count. Chromebooks will be worse.

## Step 1: take the play position out of React state (most of the win)

- Keep the position in a ref (or a small module-level store with a getter).
- `Playhead` gets a ref to its element. The interval callback sets `style.left` (or a `transform`) directly, in
  the same callback that updates scrolling, so the playhead and scroll still move together (the comment above
  `updatePlayPositionAndScroll` asks for this).
- `Header` uses `playPosition` only in click handlers (play/pause, reset, the volume and position code around
  lines 93-152). Read the current value when clicked instead of passing it as a prop.
- The other writers (`reset`, loop selection at ~1192, seek from `Measureline` via `_setPlayPosition`, the
  `onFinished` reset at ~1046) write to the same store and update the playhead.

After this, the interval re-renders nothing.

## Step 2: memoize the track tree

Keeps the remaining updates cheap: Redux changes, scrolling, mute, bypass, zoom.

- Wrap `Track`, `MixTrack`, `Clip`, `Automation`, `EffectParameter`, `Timeline` and `Measureline` in `React.memo`.
- Make their props stable, or `memo` does nothing:
  - `toggleBypass={key => toggleBypass(index, key)}` and `toggleSoloMute={kind => ...}` create new functions
    every render. Pass `index` and stable callbacks made with `useCallback`.
  - `bypass[index] ?? []` creates a new array every render. Use a shared `EMPTY` constant.
- `MixTrack` takes `xScroll`, which only changes while scrolling. Fine.

## Step 3: smaller cleanups

- **Now-playing arrows.** `updatePlayArrows` scans every clip and dispatches to CodeMirror every tick, even when
  the active lines didn't change. Dispatch only when they change. Optionally precompute clip ranges sorted by
  start (the TODO there).
- **Scroll-sync effect.** The "HACK" `useEffect` near line 1357 has no dependency list, so it runs after every
  DAW render and reads `scrollHeight`/`scrollWidth`, forcing layout. After step 1 it rarely runs; give it real
  dependencies anyway.
- **`Clip` selectors.** Several (`selectEditorCursorLine`, `selectScriptMatchesDAW`, `tracks`, `soloMute`,
  `metronome`) could be selected once in `Track` and passed down, so a cursor move in the editor doesn't wake
  every clip.

## Verification

Measure before and after each step with ~1,700 clips (`slice_stress.py`), 10 s of playback:

- Debug panel UI busy %: from ~85% to a few percent.
- Long tasks: from 117 to ~0.
- A CPU profile during playback: `Clip` no longer appears.
- Repeat on a production build (`npm run serve-local`), since experiment 3c used React development mode.

Behavior to check by hand:

- Playhead moves smoothly; autoscroll and page flipping still follow it without jitter.
- Play from the cursor, seek while playing and while paused, reset to start.
- Loop selection by dragging, while playing and while paused.
- Now-playing arrows in the editor still follow playback.
- Zoom in/out while playing.

`npm test` and the Playwright e2e tests pass.

## Risk

Low: no audio changes. Steps 1 and 2 are separate commits so each one's effect shows. Seek and drag-to-loop are
the parts most likely to break, because they also set the position.

## See also

`clip-playback.md`, "A pathological script" (experiment 13): with 25,600 clips, the DAW also repaints every frame
because each clip has its own canvas, and every editor cursor line change re-renders all clips (2-3 s each).
Proposed there: no canvas for clips under ~8 px, horizontal virtualization, `Clip` memoized with the cursor-line
selector lifted to `Track`, aria strings built once.
