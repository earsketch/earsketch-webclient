from earsketch import *
from random import *

# Slice memory leak demo: re-running this script fills memory until the tab runs out.
#
# Every slice with new start/end points is copied into a new AudioBuffer, which the clip cache in
# src/app/postRun.ts keeps forever. Unseeded random slice points mean every run creates new cache entries
# and nothing is reused.
#
# Procedure: run this script, then keep re-running it. Playback isn't needed.
# Watch the Debug panel: "Slice cache" grows by ~1.15 GB per run and never shrinks.
# Measured (Apple Silicon Mac, Chrome, Dec 2026), SLICES = 2000, TEMPO = 140:
#   ~1.15 GB per run, ~4-7 s per run (mostly Skulpt running 2000 API calls), page ~50% busy.
#   After 8 runs (~55 s): 9.3 GB slice cache, 9.4 GB JS heap, and Chrome on that Mac still hadn't
#   crashed. A 4 GB Chromebook should run out of memory within a few runs (not yet verified on a device).
# Reloading the page frees everything. Fixed (bounded cache): "Slice cache" levels off.
#
# TEMPO = 140 matches the sound, so slices are only copied (cheap), which allows many slices per run.
# A slower tempo time-stretches every slice (~3x larger each), but stretching is slow: TEMPO = 45 with
# SLICES = 400 measured ~0.7 GB per run at ~9 s per run.
#
# Careful: this deliberately uses gigabytes of RAM. Lower SLICES to watch the growth without the risk.

TEMPO = 140        # matches the 140 BPM sound: slices are copied, not time-stretched
SLICES = 2000      # new slices per run (~0.58 MB each)
TRACKS = 4
SOUND = DUBSTEP_PERCDRUM_001   # 140 BPM, 2 measures

setTempo(TEMPO)

for i in range(SLICES):
    start = 1 + random() * 0.5                   # slice start, in measures of the sound
    end = min(start + 0.5 + random(), 3)          # 0.5-1.5 measures long, within the 2-measure sound
    insertMediaSection(SOUND, 1 + i % TRACKS, 1 + random() * 16, start, end)
