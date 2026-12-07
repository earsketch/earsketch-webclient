# Playhead Without React State: Why the DAW Stutters, and the Fix

Branch `audio-perf-daw-playhead-ref` (from `audio-perf-daw-measure`), 2026-12-07. Priority 2 of
`plan-daw-redraw.md`, starting with its first part: the play position out of React state.

Contents:

- [The report](#the-report)
- [Confirming it on the Mac](#confirming-it-on-the-mac)
- [The change](#the-change)
- [Results](#results)

---

## The report

With the aria memo and the 8 px waveform threshold deployed (`audio-perf-daw-aria-memo-1`), one `makeBeat` of
16th notes (`scripts/makebeat_density.py`):

| Clips | Where | What |
|---|---|---|
| 192 (12 measures) | 2 GB Ubuntu laptop | playhead stutters |
| 1,024 (64 measures) | 2 GB Ubuntu laptop | audio drops out |
| 12,800 (800 measures) | 32 GB MacBook Pro | audio drops out |
| 25,600 (1,600 measures) | | crash |

Neither fix moved these. Both fixes make DAW rendering cheaper; the question was what the remaining limits are.

## Confirming it on the Mac

**Setup.** The measurement build (`bench/vite.measure.config.ts`) of `audio-perf-daw-aria-memo` (aria memo, 8 px
threshold, RMS loop), served on :8894. `scripts/playback-probe.js` plays for 5-6 s after a 1 s warm-up and reports
underruns (`AudioContext.playbackStats`), animation-frame gaps, how often the playhead element actually moves, and
long tasks. `throttle` slows the main thread with DevTools CPU throttling (not the audio thread); `blockMain` spins
the main thread for the whole window, so nothing on it runs (no React, no DAW, no timers) while the audio thread
carries on. Apple Silicon Mac, Playwright's Chromium, `baseLatency` 23 ms, `outputLatency` 64 ms, 44.1 kHz.

Hiding the page doesn't work as a control under Playwright: it launches Chrome with background throttling off, so a
minimized window or a background tab still reports `visible` and keeps rendering.

### Audio dropouts: audio-thread load, made much worse by the DAW near the threshold

Underruns (share of the window) by clip count, main thread running normally:

| Clips | 3,200 | 4,800 | 6,400 | 8,000 | 9,600 | 12,800 |
|---|---|---|---|---|---|---|
| Underrun | 0% | 0% | 0-12% (3 runs) | 0-16% (3 runs) | 92-98% (4 runs) | 98% |
| DAW fps | 35 | 23 | 16-17 | 13 | 10 | 11 |
| Playhead moves/s (16.6 = every tick) | 16.4 | 12.2 | 8-9 | 7 | 5 | 5 |

Same song, main thread normal vs spun (`blockMain`), alternating replays:

| Clips | Normal | Main thread spun |
|---|---|---|
| 512 | 0% | 0% |
| 8,000 | 0% | 0%, 0% |
| 9,600 | 94%, 98%, 92% | 11%, 30%, 16% |
| 12,800 | 98% | 96% |

- **The base load is on the audio thread.** With nothing running on the main thread, 9,600 clips still drop out
  (11-30%) and 12,800 are silent. Every clip is scheduled at Play and costs ~0.07 ms/s while it waits
  (experiment 11): 9,600 waiting sources ≈ 670 ms/s, 12,800 ≈ 900 ms/s.
- **Near the threshold, the DAW's main-thread work turns some dropouts into near-silence** (9,600 clips: ~15% →
  ~95%). This corrects `report-2026-12-05.md`, which saw no dropouts from main-thread load at lower clip counts.
  The mechanism isn't measured: candidates are the rendering pipeline and GC threads competing for cores, or the
  audio thread waiting on main-thread bookkeeping (Chrome cleans up finished sources on the main thread).
- The MacBook Pro threshold in the report (12,800) was the first step above ~9,600 in the user's coarse steps.
- Fixes: lookahead scheduling or pre-mixing (experiment 12) for the base load; this branch for the DAW's share.

### Playhead stutter: the 60 ms DAW re-render

The 2 GB laptop is approximated by 10x CPU throttling. 12 measures either way; `HITS` changes only the clip count:

| Clips | Throttle | fps | Frame gap p95 / max (ms) | Playhead moves/s | Playhead gap p95 / max (ms) |
|---|---|---|---|---|---|
| 12 | 1x | 60 | 20 / 25 | 16.6 | 69 / 71 |
| 12 | 6x | 60 | 24 / 28 | 16.8 | 67 / 69 |
| 12 | 10x | 59 | 29 / 37 | 16.6 | 70 / 76 |
| 192 | 1x | 60 | 19 / 26 | 16.6 | 67 / 69 |
| 192 | 6x | 58-60 | 31-32 / 45-57 | 16.6-16.8 | 66-71 / 72-89 |
| 192 | 10x | 27-28 | 48 / 61-67 | 13.8 | 84-86 / 96-103 |

- At the same slowdown, 12 clips play smoothly and 192 drop to 27 fps with the playhead missing ticks: the cost
  is per clip.
- CPU profile, 192 clips at 10x, 4 s of playback: 2,222 ms of JavaScript, of which `Clip` 764 ms (34%), `DAW` +
  `Track` + `Timeline` + `Measureline` + `Automation` ~220 ms, `updatePlayPositionAndScroll` 178 ms (including
  `updatePlayArrows` 128 ms), `t()` still 122 ms (`Track`'s solo/mute labels and `Automation`). The rest is React's
  own reconciliation of that tree. All of it is the 60 ms re-render caused by `playPosition` being React state on
  the root.
- Even with no load the playhead moves only ~16.6 times a second, because it's driven by a 60 ms `setInterval`; it
  looks stepped on any machine.

## The change

(In progress.)

## Results

(Pending.)
