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

## Review 2026-12-05: more costs in `DAW.tsx`

A second pass over the DAW code, prompted by `scripts/visual_load.py` (25,600 clips, experiment 13 in
`process.md`). Measured items say so; the rest is from code reading.

### How wide clips are

A measure is `trackWidth / 60` px wide (`selectXScale`, `MEASURES_FIT_TO_SCREEN = 61`). After a run in a new tab,
`setDAWData` sets `trackWidth = 64000 / max(playLength, 8)`, so the song starts out roughly 1,070 px wide whatever
its length. Zooming clamps `trackWidth` to 650-50,000 (`zoomX`), 10.8-833 px per measure. Clips are drawn at least
2 px wide.

| Song (default zoom) | px per measure | 1-measure clip | 16th-note hit (`makeBeat`) |
|---|---|---|---|
| 7 measures or fewer | 133 | 133 px | 8 px |
| 16 measures | 63 | 63 px | 4 px |
| 32 measures | 32 | 32 px | 2 px |
| 100 measures | 10.6 | 11 px | 2 px (0.7 px) |
| 1,600 measures (`visual_load.py`) | 0.67 | 2 px (0.67 px) | 2 px (0.04 px) |

So thin clips are normal, not only in extreme scripts: any song over ~16 measures shows `makeBeat` hits as 2-4 px
clips.

### 1. Every clip has its own canvas, even when nothing can be seen in it

`Clip` renders a `<canvas>` and `drawWaveform` sizes it to the clip and strokes one bar per waveform bin (30 per
measure). Costs:

- **Per-canvas paint cost.** Measured with 25,600 clips: the document repaints on every frame (56 paints in 2 s,
  1,450 ms) and hiding the canvases alone drops that to 7 paints, 97 ms (`scripts/paint-ab.js`). Hiding the
  clip labels instead (`clipName`) halved it, so the text matters too.
- **Redraw on every zoom step.** The draw effect depends on `xScale`, so each zoom step resizes every canvas
  (which clears it) and redraws it, and re-renders every `Clip`. Ctrl+wheel zooms by 5 steps per wheel event,
  and the zoom buttons repeat every 125 ms while held.
- **Nothing to see below a few pixels.** At 2 px the bars are drawn sub-pixel on top of each other.
- Quality, not cost: the canvas isn't scaled by `devicePixelRatio`, so waveforms are blurry on HiDPI screens. At
  maximum zoom a long sound gets a very wide canvas (a 30-measure clip is ~25,000 px, near Chrome's 32,767 px
  limit).

**Changes, smallest first:**

1. **No canvas and no label below a width threshold.** Under ~8 px, render the clip as a plain colored box (its
   `title` and aria label keep the name). Under ~30 px, drop the `clipName` text. A few lines in `Clip`.
2. **One image per distinct waveform, shown as a CSS background.** `WaveformCache` is already keyed by
   `filekey-start-end`, and most clips share a key (all 25,600 in `visual_load.py`; a loop's repetitions in any
   song). Draw each key once into an offscreen canvas at a fixed size (e.g. 2 px per bin, 64 px tall, times
   `devicePixelRatio`), turn it into an object URL, and give each clip `background-image` with
   `background-size: 100% 100%`. Then there are no per-clip canvases, zoom only changes CSS widths (no redraw), and
   HiDPI is sharp. Revoke the URLs when `WaveformCache.clear()` runs.
3. **Level of detail for dense tracks.** When a track's clips are narrower than a few pixels, draw the whole track
   into one canvas (or one image) and keep only light, transparent buttons for interaction and accessibility, or
   group runs of adjacent clips from the same call into one element. Needed only for scripts like
   `visual_load.py`, where tens of thousands of clips are on screen at once.

### 2. More state on the root `DAW` that re-renders every clip

Step 1 above covers `playPosition`. The root also holds:

- **`cursorPosition`** (`useState`, set in `onMouseMove`): every time the mouse crosses a measure line over the
  DAW, the whole tree re-renders, every `Clip` included. Hovering is constant use.
- **`xScroll`**, set on every `onScroll` event of the horizontal scrollbar: scrolling sideways re-renders the whole
  tree per scroll event. It's only used to position the mix track's label.
- **`loop`** (local), set in `onMouseMove` while dragging a loop selection: a re-render per measure dragged.
- The scroll-sync "HACK" effect (step 3) runs after each of those renders and reads layout.

Same fix as `playPosition`: keep them in refs or in small components that own them (`Cursor`, the loop highlight,
the mix track label), and memoize `Track`/`Clip` (step 2) so the rest stays still.

### 3. Timeline, measure line and automation redo their work on every render

None are memoized, so they re-render with the root (every 60 ms while playing):

- **`Measureline`**'s effect has no dependency list: it rebuilds the d3 axis (`axisBottom` + 3 `selectAll`
  passes) on every render. Its ticks scale with song length. Give it `[xScale, playLength, intervals]`.
- **`Timeline`** maps every tick to a measure with `tempoMap.timeToMeasure` (walks the tempo points each time) and
  creates a React element per tick on every render. Memoize on `[tempoMap, xScale, songDuration, intervals]`.
- **`Automation`**'s effect also has no dependency list and recomputes the SVG path every render, and each
  envelope point builds its aria label with `t()` every render. VOLUME ramps are 75% of `setEffect` calls
  (`effect-refactors.md`), so scripts with per-measure fades have many points.

### 4. `Clip` subscribes to state it only needs in event handlers

`tracks`, `soloMute` and `metronome` are only used in `onFocus`/`onBlur`, but each is a `useSelector` in every
clip, so a solo/mute or metronome toggle re-renders every clip. Read them with `store.getState()` inside the
handlers. Together with lifting the cursor-line and `scriptMatchesDAW` selectors to `Track` (experiment 13), that
leaves `Clip` with only `xScale` and `trackHeight`, which change only on zoom.

### Priority order (from measurements)

`daw-measurements.md` (experiment 14) measured every interaction on three songs, and its results replace the
order this section first suggested. Re-rendering `Clip` is the largest JavaScript cost in every interaction.

1. **Build each clip's aria strings once.** Five `t()` calls are ~70% of every `Clip` render. Caching the strings
   with `useMemo` (on clip, family props and language) is small and roughly halves the cost of every render
   that's left.
2. **Steps 1 and 2 of this plan, extended to all root state.** Move `playPosition`, `cursorPosition`, `xScroll`
   and loop dragging out of the root `DAW` (section 2), and wrap `Track`/`Clip` in `React.memo` with stable props.
   This removes nearly all the cost of playing (66% busy on the heavy song), hovering (46%), scrolling (45%) and
   loop dragging (50%). Medium effort.
   **Play position and horizontal scroll done** on `audio-perf-daw-playhead-ref`: playback re-renders nothing (192
   clips at 10x CPU throttling: 16 → 58 fps), and the DAW's share of audio dropouts near the threshold is mostly gone
   (`playhead-ref.md`). Hover, loop drag and `React.memo` remain.
3. **Narrow `Clip`'s subscriptions** (section 4). Lift the cursor line and `scriptMatchesDAW` to `Track`, and read
   `tracks`, `soloMute` and `metronome` inside the handlers. Fixes freezes on cursor moves, solo/mute and
   metronome (0.2-0.4 s on the heavy song, 1-2 s on `visual_load.py`). Small.
4. **Everything else in step 3** (play arrows, scroll-sync effect, `Measureline`/`Timeline`/`Automation`, section
   3): ~1-3% of playback cost combined. Low value; do it later or when convenient.

The canvas threshold (1.1) is prototyped (`7935f0cc`) and, like shared waveform images (1.2) and level of detail
(1.3), only matters for scripts with tens of thousands of clips.

Verify each with `scripts/measure-daw-load.js` and `scripts/paint-ab.js` on `visual_load.py` and on a typical
song, plus the manual checks above (zoom, scroll, hover, loop drag, Tab and Ctrl+I to clips).

## See also

`clip-playback.md`, "A pathological script" (experiment 13): with 25,600 clips, the DAW also repaints every frame
because each clip has its own canvas, and every editor cursor line change re-renders all clips (2-3 s each).
Proposed there: no canvas for clips under ~8 px, horizontal virtualization, `Clip` memoized with the cursor-line
selector lifted to `Track`, aria strings built once.
