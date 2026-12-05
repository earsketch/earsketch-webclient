# Audio Performance Fix Plan

Prioritized fixes for the issues found in `process.md`. Crashes first, then cheap wins, then refactors.
Background and hypotheses: `plan.md`. Effect internals: `effect-graph.md`.
Detailed plans: `plan-clip-cache.md` (1), `plan-loop-graph.md` (3), `plan-daw-redraw.md` (4), `plan-effect-cost.md` (6, 8).
Clip scheduling, metronome and mute costs: `clip-playback.md` (9-11).

| # | Issue | Fix | Evidence |
|---|---|---|---|
| 1 | Slice cache never shrinks (~1.15 GB per run with random slices; out-of-memory risk) | Bound `clipCache` in `src/app/postRun.ts` (LRU by bytes) or clear entries not used by the current run. Check transformed sounds in `audiolibrary.cache.sounds` too. | Exp 3, 8; `scripts/slice_crash.py` |
| 2 | Effect graphs leak on stop/re-run | In `clearAudioGraph`, disconnect every effect node and stop its `ConstantSourceNode`s/LFOs (give `Effect.destroy()` a real body). | Exp 1, 6; `scripts/leak_demo.py` |
| 3 | Loop mode keeps two full graphs live | In `player.ts`, build `upcomingProjectGraph` shortly before the loop point instead of at the start of each pass. | Exp 4 |
| 4 | DAW re-renders every clip every frame | Move `playPosition` out of `DAW` root state (subscribe in `Header`/playhead only) and memoize `Track`/`Clip`. | Exp 3c |
| 5 | Loud mixes clip in live playback; export sounds different | Reuse the export limiter on live playback, placed after the mix track's effects. Confirm with `bench/clip-test.html` first. | Exp 10; `scripts/amplitude_crash.py` |
| 6 | Effect plumbing (~3 always-running nodes per param) | Set params by value; build automation sources only for automated params; drop per-effect bypass/MIX wrappers when unused. | Exp 2, 7, 9; `effect-graph.md` section 7 |
| 7 | Run time dominated by time-stretching | Skip slicing/stretching clips that are fully overlapped; then stretch each sound once per tempo and slice the result. | Exp 5 |
| 8 | Some effects are inherently expensive (PITCHSHIFT, REVERB, PHASER, CHORUS) | Only if still needed after 1-6: cheaper PITCHSHIFT worklet, smaller REVERB (fewer combs or convolution). | Exp 2, 9; `effect-graph.md` stage 4 |
| 9 | Every clip is scheduled at Play; waiting sources cost ~0.07 ms/s each (100 measures x 16 tracks: ~14% of a core) | Lookahead clip scheduler (2-3 s window, top up before a run); wrap at loop end instead of scheduling the next pass early (loop: 49 → 8-14 ms/s). | Exp 11, 12; `clip-playback.md` finding 1 |
| 10 | Metronome schedules 4 clicks per measure while off, and in export | Skip track 0 clips when the metronome is off and in `renderBuffer`. | Exp 11; `clip-playback.md` finding 2 |
| 11 | Muted tracks keep ~24% of their effect cost | Disconnect a muted track's effect chain; reconnect on unmute. | Exp 11; `clip-playback.md` finding 3 |

Verify each fix with its script plus the Debug panel, and re-run `bench/effect-bench.html` after 6 and 8.
