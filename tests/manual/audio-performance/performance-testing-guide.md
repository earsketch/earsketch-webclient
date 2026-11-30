# Performance Testing EarSketch Audio Playback

How to reproduce and measure audio playback performance problems yourself: audio node build-up,
dropouts, per-effect CPU cost, slice memory, and main-thread load. Most of it needs only Chrome and the
dev server. A scripted version is in `scripts/pw.sh`.

The findings these methods produced are in `process.md` (log) and `findings-deck.html` (summary).

Contents:

1. [Setup](#1-setup)
2. [Built-in Chrome tools](#2-built-in-chrome-tools-no-setup)
3. [Inspect the app's audio state from the console](#3-inspect-the-apps-audio-state-from-the-console)
4. [Counting nodes and buffers with the instrumentation script](#4-counting-nodes-and-buffers-with-the-instrumentation-script)
5. [Experiment recipes](#5-experiment-recipes)
6. [Profiling the script run process](#6-profiling-the-script-run-process)
7. [Automating with playwright-cli](#7-automating-with-playwright-cli)
8. [Pitfalls](#8-pitfalls)

---

## 1. Setup

- **Dev server:** `npm run dev` (port 8888 by default; `port=8889 npx vite --port 8889` for another port).
  The console tricks in section 3 rely on Vite serving source modules, so they only work on the dev server.
- **Browser:** a current Chrome. `AudioContext.playbackStats` (underrun counts) isn't in every browser.
  Check with `"playbackStats" in AudioContext.prototype`.
- **Test scripts** (in `scripts/`):

  | Script | Purpose | Knobs |
  |---|---|---|
  | `performance_test.py` | the original team stress script | edit by hand |
  | `stress.py` | seeded, one effect type on N tracks | `TRACKS`, `SOUNDS`, `EFFECT` (any of 16 effects, or `"NONE"`) |
  | `slice_stress.py` | **unseeded** slice-heavy script | `MODE` (`SECTION`/`BEATSLICE`/`BOTH`), `TRACKS`, `SECTIONS`, `MEASURES` |

- **Reload the page between measurements.** As of this writing, effect graphs and slice buffers leak for the
  life of the page, so anything you ran earlier skews the next measurement. A reload is the only clean reset.

---

## 2. Built-in Chrome tools (no setup)

Start here for a quick look at a problem.

| Tool | Where | What it shows |
|---|---|---|
| **WebAudio panel** | DevTools ⋮ → More tools → WebAudio | Per-context state, **render capacity** (% of each audio deadline used) and callback interval. Render capacity creeping up across re-runs means the audio thread is carrying leaked work. |
| **Performance monitor** | DevTools ⋮ → More tools → Performance monitor | Live JS heap size and CPU usage. A heap that steps up on every re-run and never comes back down is a memory leak. |
| **Memory panel** | DevTools → Memory | Heap snapshots. Click the trash-can icon (collect garbage) first, then take a snapshot. Compare snapshots taken after different runs with the **Comparison** view and filter by `AudioBuffer`. |
| **Performance panel** | DevTools → Performance | Record a few seconds of playback or a single Run. Use **Bottom-Up** sorted by self time to find hot functions. Long tasks are flagged with red corners. |
| **React DevTools** | extension | Profiler → "Highlight updates when components render". During playback, flashing clips show the DAW re-render problem directly. |

Limitations:
- Heap snapshots **under-count leaked audio nodes.** A started `ConstantSourceNode` keeps running in the
  audio graph after JavaScript drops its last reference, so it may not appear as a JS object at all. Use
  the instrumentation in section 4 to count nodes.
- DevTools **CPU throttling does not slow the audio thread.** It can't simulate a Chromebook for audio
  work. See [Pitfalls](#8-pitfalls).

---

## 3. Inspect the app's audio state from the console

On the dev server, `import()` in the console returns the **same module instances the app is using**
(verified: the imported `AudioContext` is the app's live context). You can inspect and drive real
app state without changing any code.

> **Gotcha: hot reload creates second copies.** After Vite hot-reloads a module (any save under `src/`),
> the app imports it as `/src/...?t=<timestamp>`, even after a page reload, until the dev server restarts.
> A console `import("/src/app/runner.ts")` then loads a separate copy with its own state. For example,
> `runner.run` fails with "Called getSourceLines() outside of script execution". Restart the dev server
> (or avoid saving `src/` files) before using these snippets, or import the URL the app actually loaded:
>
> ```js
> const appImport = path => import(performance.getEntriesByType("resource")
>     .map(e => e.name).find(n => new URL(n).pathname === path) ?? path)
> const runner = await appImport("/src/app/runner.ts")
> ```
>
> (Resource timing keeps only a limited number of entries by default, so the fallback to the plain path
> may still apply. Check `ctx === window.__es.ctx` or similar where you can.)

### Get the AudioContext and check its state

```js
const { default: ctx } = await import("/src/audio/context.ts")
ctx.state            // "running" | "suspended" | ...
ctx.playbackStats    // { underrunEvents, underrunDuration, averageLatency, ... } in recent Chrome
```

### Watch dropouts live

Each underrun is an audible glitch. Run this, then play, loop, and re-run in the UI:

```js
const { default: ctx } = await import("/src/audio/context.ts")
let last = ctx.playbackStats.underrunEvents
const watch = setInterval(() => {
    const now = ctx.playbackStats.underrunEvents
    console.log(`underruns/s: ${now - last}  state: ${ctx.state}`)
    last = now
}, 1000)
// stop with: clearInterval(watch)
```

> Read `ctx.playbackStats` fresh each time. The object it returns may be a snapshot.

A healthy session prints `0` while playing **and** while paused. In the leak scenario, the count rises
with each re-run and stays above zero after pausing.

### Inspect the sound cache

```js
const lib = await import("/src/app/audiolibrary.ts")
const keys = Object.keys(lib.cache.sounds)
keys.length                                       // all cached sound entries (metadata included)
keys.filter(k => k.includes("|SLICE")).length     // createAudioSlice results
keys.filter(k => k.includes("|STRETCH")).length   // createAudioStretch results
```

Note: slices from `insertMediaSection`, `fitMedia` sections, and `makeBeatSlice` (which calls
`insertMediaSection`) live in `clipCache` in `src/app/postRun.ts`. That cache isn't exported. To
inspect it, temporarily add `export` to it locally, or use the buffer counts from section 4.

### Render offline (deterministic CPU cost)

Offline rendering runs the app's real playback graph code (`playTrack`) as fast as possible. Render time
is a stable proxy for audio-thread CPU cost and makes a good before/after benchmark for effect changes.

```js
const runner = await import("/src/app/runner.ts")
const renderer = await import("/src/audio/renderer.ts")

// The dev server also serves repo files, so the test scripts can be fetched directly.
let code = await (await fetch("/tests/manual/audio-performance/scripts/stress.py")).text()
code = code.replace(/^TRACKS = .*/m, "TRACKS = 40").replace(/^EFFECT = .*/m, 'EFFECT = "REVERB"')

const result = await runner.run("python", code)
const t0 = performance.now()
const buffer = await renderer.renderBuffer(result)
const ms = performance.now() - t0
console.log(`${ms.toFixed(0)} ms for ${buffer.duration.toFixed(1)} s of audio = ${(buffer.duration / (ms / 1000)).toFixed(1)}x realtime`)
```

To get the cost of one effect instance as a share of the real-time budget, also render with
`EFFECT = "NONE"` and compute `(effectMs - noneMs) / (audioSeconds * 1000) / TRACKS`.
Reload the page before benchmarking so leaked real-time graphs don't compete for CPU.

---

## 4. Counting nodes and buffers with the instrumentation script

Node and buffer counts have to be captured **from the moment the page loads**, before the app creates its
`AudioContext`. `scripts/instrument.js` does that by wrapping Web Audio constructors. It defines
`window.__es`.

### Load it (local change only, don't commit)

Add one line to the `<head>` of `index.html`, before the `type="module"` app script:

```html
<script src="/tests/manual/audio-performance/scripts/instrument.js"></script>
```

A classic script in `<head>` runs before the app's module script. Alternatively, Playwright injects
it with `page.addInitScript` (section 7), and no file changes are needed.

### What it tracks

| Field | Meaning |
|---|---|
| `__es.ctx` | the app's `AudioContext` |
| `__es.created` | nodes constructed, by type (`GainNode`, `DelayNode`, `BiquadFilterNode`, ...) |
| `__es.sourcesRunning` | scheduled sources started and not yet ended, by type. **The leak indicator.** |
| `__es.buffers` | `AudioBuffer`s created (count/bytes) and **live** (count/bytes, after GC) |
| `__es.longTasks` | main-thread tasks over 50 ms |
| `__es.probe()` | one-call summary: context state, output RMS/peak, NaN count, underruns, all of the above |

The core ideas, in case you want to write your own probe:

```js
// 1. Running sources: count start() and decrement on "ended". Sources that are never stopped never end.
const start = AudioScheduledSourceNode.prototype.start
AudioScheduledSourceNode.prototype.start = function (...args) {
    running[this.constructor.name] = (running[this.constructor.name] ?? 0) + 1
    this.addEventListener("ended", () => running[this.constructor.name]--)
    return start.apply(this, args)
}

// 2. Live buffers: register every AudioBuffer with a FinalizationRegistry.
const registry = new FinalizationRegistry(bytes => { live--; liveBytes -= bytes })
window.AudioBuffer = class extends window.AudioBuffer {
    constructor(...args) {
        super(...args)
        const bytes = this.length * this.numberOfChannels * 4
        live++; liveBytes += bytes
        registry.register(this, bytes)
    }
}
// (also wrap BaseAudioContext.prototype.decodeAudioData / createBuffer)

// 3. Output tap: route everything connected to destination into an AnalyserNode too,
//    then check getFloatTimeDomainData() for NaN/Infinity vs. plain silence.
```

### Reading the probe

```js
__es.probe()
// { state: "running", rms: 0.24, peak: 0.58, nonFinite: 0, underrunEvents: 0,
//   buffers: { created: 1008, live: 508, liveMB: 96.1, ... }, jsHeapMB: 211.8,
//   created: { GainNode: 925, ConstantSourceNode: 320, ... }, running: { ConstantSourceNode: 320 } }
```

**Live buffer counts are only accurate right after a full GC.** Click the trash-can icon in the Memory
panel (or use CDP `HeapProfiler.collectGarbage`, see section 7), wait a moment for finalizers to run,
then probe.

---

## 5. Experiment recipes

### A. Effect graph leak during live coding

Question: does the audio-thread work grow with each re-run?

1. Reload. Load `stress.py` with `TRACKS = 20`, `EFFECT = "REVERB"`.
2. Run, turn on **Loop**, press **Play**.
3. `__es.probe().running` should show the baseline (8 `ConstantSourceNode`s per reverb track per live graph).
4. Re-run the script every few seconds while it loops. Probe after each run.
5. Pause and probe once more.

| Healthy | Leaking (as measured, Nov 2026) |
|---|---|
| `running.ConstantSourceNode` constant across re-runs | grows 320–480 per re-run, never decreases |
| underruns stay 0 | start on the first re-run and climb |
| pause drops running sources to ~0 | pause changes nothing; underruns continue while paused |

Without the instrumentation, watch **render capacity** in the WebAudio panel and the underrun watcher
from section 3. Both should stay flat.

To tell the cause of silence apart:
- `ctx.state` isn't `"running"`: the context broke.
- `probe().nonFinite > 0`: NaN/Infinity is circulating in a feedback loop.
- Underruns are high with `nonFinite = 0` and `state = "running"`: the audio thread is overloaded.

### B. Per-effect cost

Question: how many instances of an effect fit in the audio budget?

- **Real time:** for each `EFFECT` and `TRACKS` in 20/40/60/80: reload, run once, play **without loop**,
  and count underruns over 5 s. The point where underruns start is the device's limit for that effect.
- **Offline:** use the render snippet in section 3 for every effect at `TRACKS = 40`, minus the `NONE`
  baseline. This is more precise and better suited to before/after comparisons than the real-time test.

Reference (Apple Silicon Mac, Nov 2026): reverb ≈ 1.3% of the budget per instance, pitchshift 1.25%,
phaser 0.98%, chorus 0.59%, delay 0.19%, volume 0.06%. Full table in `process.md`.

### C. Slice memory during live coding

Question: are slice buffers freed between runs?

1. Reload. Load `slice_stress.py` (`MODE = "SECTION"`, `MEASURES = 4`). **Keep it unseeded.** With a
   fixed seed every run hits the same cache entries, and memory looks flat.
2. Run, loop, play. Collect garbage, then `__es.probe().buffers`.
3. Re-run several times, collecting garbage and probing after each run.
4. Repeat with `MODE = "BEATSLICE"`.

Without the instrumentation:
- Watch the JS heap in the **Performance monitor**. AudioBuffer data counts toward it.
- Or take a heap snapshot after run 1 and again after run 5 (collect garbage first each time), open
  **Comparison**, and filter `AudioBuffer`. A growing `# Delta` means retained buffers. Their retainers
  point to the holding cache.

Healthy: live buffer MB settles after the first run. Measured: +93 MB per re-run (`SECTION`) and +71 MB
(`BEATSLICE`), with no plateau.

### D. Main thread during playback

Question: does playing a clip-heavy project load the main thread?

1. Run `slice_stress.py` with `MODE = "BEATSLICE"`, `MEASURES = 16` (~1,700 clips) and play.
2. Record 5 s in the **Performance** panel, or use this long-task snippet:

```js
const tasks = []
new PerformanceObserver(l => tasks.push(...l.getEntries())).observe({ type: "longtask" })
setTimeout(() => {
    const ms = tasks.reduce((a, t) => a + t.duration, 0)
    console.log(`${tasks.length} long tasks, ${ms.toFixed(0)} ms of 10000 ms busy`)
}, 10000)
```

3. Compare playing against paused.

Measured: 85% of main-thread time in long tasks while playing, 0% paused. **Bottom-Up** showed ~50% of
the time inside the `Clip` component (`src/daw/DAW.tsx`), because the root `DAW` component's
`playPosition` state changes every frame. React DevTools "highlight updates" makes this visible.

---

## 6. Profiling the script run process

Experiment 5 (`process.md`) profiled a slice-heavy run: time-stretching dominated. This section covers
how to profile a run yourself.

### Record a run

1. DevTools → Performance → Record, click **Run**, stop recording once the DAW appears.
2. In the flame chart, the work is roughly:
   - **Script execution**: Skulpt (`lib/skulpt`) for Python, JS-Interpreter for JavaScript. Calls into
     `src/api/passthrough.ts` appear under it.
   - **`postRun`** (`src/app/postRun.ts`): sound loading (network, shown as gaps), then
     `fixClips` → `fixClip` → `sliceAudioBuffer` / `timestretchBuffer` / `applyEnvelope`.
   - **DAW render**: React rendering the new tracks and clips, and waveform preparation.
3. Use **Bottom-Up** filtered to the Run's time range to rank the phases.

### Add timing marks (suggested future change)

`performance.mark`/`measure` entries appear in the Performance panel's **Timings** track and can be
read programmatically. Wrapping the phases in `runner.ts` / `postRun.ts` would make run cost
trackable over time:

```ts
performance.mark("es:run:start")
// ... execute script
performance.mark("es:run:executed")
// ... postRun: loadBuffers, fixClips
performance.mark("es:run:postRun")
performance.measure("es:execute", "es:run:start", "es:run:executed")
performance.measure("es:postRun", "es:run:executed", "es:run:postRun")
```

```js
// then, from the console or a test:
performance.getEntriesByType("measure").filter(m => m.name.startsWith("es:")).map(m => [m.name, m.duration.toFixed(0)])
```

### Attribute run time by category (CPU profile)

`scripts/profile-run.js` profiles one click of Run through CDP and reports inclusive milliseconds for
Skulpt, passthrough API calls, `postRun`, slicing, time-stretching (and Kali within it), fades, DAW
components, React, and GC:

```bash
source tests/manual/audio-performance/scripts/pw.sh
es_load "$DIR/slice_stress.py" SECTIONS=500 MEASURES=4 TEMPO=80
es_run    # warm-up: downloads/decodes sounds
pw --raw run-code --filename="$DIR/profile-run.js"
```

Measured (Nov 2026, 500 slices): time-stretching ~500 ms of ~1170 ms busy at 80 BPM, slicing ~10 ms,
Skulpt ~320 ms. At `TEMPO=140` (matches the sounds, so nothing is stretched) the run drops to ~610 ms. Manually,
the same breakdown comes from a Performance panel recording: Bottom-Up, then search for `timestretch`,
`sliceAudioBuffer`, and `fixClips`.

### Quick console timing today

```js
const runner = await import("/src/app/runner.ts")
const code = await (await fetch("/tests/manual/audio-performance/scripts/slice_stress.py")).text()
console.time("run"); const result = await runner.run("python", code); console.timeEnd("run")
console.log(result.tracks.reduce((n, t) => n + t.clips.length, 0), "clips")
```

`runner.run` includes execution and `postRun`, but not the DAW render. Compare against a recording that
includes clicking Run to see the UI share.

---

## 7. Automating with playwright-cli

`scripts/pw.sh` wraps everything above for a headed `playwright-cli` session. It injects
`instrument.js` with `addInitScript`, so no file changes are needed.

```bash
source tests/manual/audio-performance/scripts/pw.sh   # from the repo root (bash or zsh)
es_open                                  # headed browser + instrumentation, opens $ES_URL (default :8889)
es_reload                                # fresh page, dismisses the tour
es_load "$DIR/stress.py" TRACKS=20 EFFECT='"REVERB"'   # set editor contents, with overrides
es_run; es_loop_on; es_play
es_probe                                 # JSON summary (section 4)
es_gc                                    # force GC via CDP before reading live buffers
es_rate 5                                # underruns/s over 5 s
es_measure TRACKS=60 EFFECT='"REVERB"'   # reload + run + play + rate, in one step
es_offline TRACKS=40 EFFECT='"CHORUS"'   # offline render timing
es_newscript name; es_save               # create a script / Ctrl+S
```

Example: the live-coding leak test as a loop:

```bash
es_load "$DIR/stress.py" TRACKS=20 EFFECT='"REVERB"'
es_run; es_loop_on; es_play
for i in $(seq 1 12); do es_run >/dev/null; sleep 4; echo "run$i $(es_probe)"; done
```

CPU profile of the running page via CDP (used to find the `Clip` hotspot):

```bash
pw run-code "async page => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.start')
  await page.waitForTimeout(3000)
  const { profile } = await cdp.send('Profiler.stop')
  return profile.nodes.length   // aggregate samples/timeDeltas by callFrame for self/inclusive time
}"
```

---

## 8. Pitfalls

- **Earlier runs skew later measurements.** Reload between measurements while the leaks exist.
- **Seeded scripts hide cache leaks.** Live coders change slice points constantly; test unseeded.
- **Dev build vs production.** The dev server runs React in development mode, which is slower.
  Confirm main-thread numbers with `npm run serve-local` (production build). Audio-thread numbers are
  unaffected.
- **No Chromebook simulation.** CPU throttling doesn't affect the audio thread. To get Chromebook
  numbers, run on a real device. As a rough guide, a low-end Chromebook may be 3–5× slower than a
  recent Mac at this work (unverified).
- **Background tabs are throttled.** Keep the tab visible while measuring.
- **`currentTime` is not a load metric.** It jumps during underruns. Use `playbackStats` or the
  WebAudio panel's render capacity.
- **Single samples are noisy.** Offline timings vary by roughly ±10%. Repeat before trusting small differences.
