# Plan: Bound the Clip Cache and Sound Cache (fix-plan item 1)

Evict cached audio that hasn't been used in the last 3 runs ("three strikes"), and cap the total with a byte
budget sized from the device's memory. Builds on branch `fix-slice-cache`, which already has the "Caches after
each run" table in the Debug panel.

## The problem

- `clipCache` in `src/app/postRun.ts` keeps every sliced and time-stretched clip for the whole session. Nothing
  is ever removed.
- `audioLibrary.cache.sounds` keeps every decoded sound (including sound-browser previews) and every
  `createAudioSlice` / `createStretchedSound` result (keys containing `|`). Also never removed.
- Scripts with random slices add a new set of entries on every run. Measured failure points:

| Machine | Failed at | Entries |
|---|---|---|
| Mac, 32 GB (`navigator.deviceMemory` 32) | 9.7 GB JS heap (9.6 GB clip cache) | 2,402 slices |
| Ubuntu Chromebook, 1.7 GB | ~2.5 GB clip cache | 650+ slices |

Slices from `slice_crash.py` average ~4 MB each. A 1-measure loop at 120 BPM is ~0.7 MB.

## The policy

### 1. Three strikes

- Keep a run counter. It goes up once per `postRun` call, so a script that fails before `postRun` doesn't count.
- Every cache entry records `lastUsedRun`. Each lookup (hit or new entry) sets it to the current run.
- At the end of `postRun`, remove entries with `currentRun - lastUsedRun >= 3`: entries the last 3 runs didn't use.
- A typical edit-and-run loop reuses almost everything, so nothing normal gets evicted. Undoing an edit or
  switching between two versions of a script within 3 runs still hits the cache.

### 2. Byte budget

Three strikes alone doesn't bound memory: one run of `slice_crash.py` makes ~1.15 GB. So also:

- Track total bytes as entries are added and removed (`length × channels × 4`). Don't use
  `performance.memory`: it's Chrome-only, deprecated, rounded and delayed. It does include AudioBuffer data
  (9.7 GB heap vs 9.6 GB buffers on the Mac), so it could be a Chrome-only emergency check later.
- After three strikes, if the total is still over budget, evict the least recently used entries until it fits.
- **Never evict the current run's entries.** Playback needs them, and the DAW holds them anyway, so evicting
  them frees nothing.
- **Per-run limit:** if one run's new entries would pass the budget, stop caching new entries for the rest of
  that run. Slices are still made and played, just not kept. Warn once in the console.

### 3. Budget size (open decision)

`navigator.deviceMemory` is supported by Chrome and Edge (so ChromeOS), not Safari or Firefox. It's rounded to a
power of 2 and capped. Use it to pick a tier, with a 4 GB default when it's missing.

The two failure points scale roughly with the square root of RAM (16× the RAM gave 4× the room):

```ts
const ramGB = (navigator as any).deviceMemory ?? 4
const failureGB = 1.77 * Math.sqrt(ramGB)   // fit to 2 GB -> 2.5 GB and 32 GB -> 9.7 GB
const budgetGB = Math.min(SHARE * failureGB, ramGB / 2)
```

| Reported RAM | Estimated failure | 80% share | Small clips | Large clips | 30% share | Small clips | Large clips |
|---|---|---|---|---|---|---|---|
| 2 GB | 2.5 GB | 2.0 GB (1.0 with the RAM/2 cap) | ~2,900 | ~510 | 0.75 GB | ~1,100 | ~190 |
| 4 GB | 3.5 GB | 2.8 GB (2.0 with the cap) | ~4,100 | ~720 | 1.1 GB | ~1,600 | ~280 |
| 8 GB | 5.0 GB | 4.0 GB | ~5,900 | ~1,000 | 1.5 GB | ~2,200 | ~380 |
| 32 GB | 9.7 GB | 7.8 GB | ~11,000 | ~2,000 | 2.9 GB | ~4,200 | ~740 |

Small = 0.7 MB (1 measure at 120 BPM), large = 4 MB (average `slice_crash.py` slice). Clip counts are before the
RAM/2 cap.

Considerations for choosing `SHARE`:

- The failure points were measured with nothing else loaded. In real use the current song, decoded sounds,
  the DAW and other tabs share the same limit.
- Only two machines, one run each. A 4 or 8 GB device would test the square-root fit.
- A bigger cache saves little. Ordinary songs need a few dozen entries; only generated-slice scripts fill
  hundreds of MB, and for them a hit only saves one re-slice.
- On the Chromebook, 2.5 GB was past physical RAM (memory compression), and runs were already very slow.

Recommendation: start at 30% with the RAM/2 cap, raise it if testing shows headroom.

### 4. The sound cache

Same three-strikes rule and the same byte budget (shared with the clip cache) for decoded sound buffers:

- Drop the `buffer` promise, keep the `metadata` entry (metadata for all ~5,000 sounds is small and used by the
  sound browser).
- Transformed sounds (`|` keys) can be removed entirely; `postRun` re-creates them on the next run that uses them.
- Previews: `soundsThunks.ts` loads previews through `getSound`, so previewed sounds enter the cache. Count a
  preview as a use. Never evict a sound that is currently previewing.
- Re-loading an evicted sound costs a fetch (usually from the HTTP cache) plus `decodeAudioData`. Check the
  audio URLs' `Cache-Control` headers and measure decode time per sound before relying on that.

## Implementation steps

Each step is one commit.

1. **Cache module.** Move `clipCache` into a small module (e.g. `src/app/clipCache.ts`) with `get`, `set`,
   `startRun`, `endRun`, `stats`. Same behavior as today. Unit-testable without audio.
2. **Three strikes for clips.** `lastUsedRun` per entry, eviction in `endRun`. Unit tests: entry kept for 3 runs
   without use, evicted on the 3rd miss; a hit resets the count; entries from the current run are never evicted.
3. **Byte budget and per-run limit.** `cacheBudgetBytes()` from `deviceMemory`, LRU eviction past the budget,
   stop caching when one run exceeds it, console warning (i18n). Allow an override for testing, e.g. a
   `localStorage` key, so smaller tiers can be tested on a big machine.
4. **Debug panel.** Show the budget next to "Device memory", and a budget line or column in "Caches after each
   run".
5. **Sound cache.** Apply the same tracking to `audioLibrary.cache.sounds` buffers and transformed entries, with
   the preview rule. Shared byte total.
6. **Docs.** Record measurements in `process.md`, mark item 1 done in `fix-plan.md`.

The `TempoMap.slice` bug (see `issue-tempo-map-slice.md`) is separate but affects clip-cache keys. Fixing it
first avoids testing eviction against wrong keys.

## Verification

- `scripts/slice_crash.py` re-run 20+ times: the cache stays under the budget, the heap levels off, no crash.
  On the Mac and on the Chromebook.
- `scripts/slice_stress.py` and a normal song: second and later runs still hit the cache (run time doesn't
  grow back).
- `scripts/tempo_cache_key.py` still behaves the same (until the slice bug is fixed).
- Unit tests for the cache module; `npm test` and `npm run test:scripts` pass.
- Debug panel: "Caches after each run" shows entries dropping after 3 runs without use.
