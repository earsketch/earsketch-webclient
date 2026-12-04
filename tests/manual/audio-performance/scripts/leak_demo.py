from earsketch import *

# Effect graph leak demo and benchmark.
#
# Each loop pass builds a new effect graph and (until fixed) leaks the previous one. Leaked graphs are
# never released, and they keep costing audio CPU while their reverb tails ring (Chrome only skips
# nodes once their input has been silent for a while). With a 1-measure project at a fast tempo, a
# pass happens every ~1.2 s, so ringing leaked reverbs overlap until playback crackles and then goes
# silent. No re-runs needed.
#
# Procedure: reload the page, run this script, turn Loop on, press Play, and start a stopwatch.
# Watch the Debug panel:
#   - "Effect graphs running" climbs by one per loop pass (the player only needs 2-3).
#   - "Audio" goes OK -> Crackling -> Silent. Benchmark = seconds from Play until Silent.
#   - Pause: stays Silent until the leaked tails die out, then recovers on its own.
# Measured on an Apple Silicon Mac, Chrome (Dec 2026), TRACKS = 15: first dropouts at 5 s, Silent at
# 6 s (6 graphs), recovered 22 s after pausing. TRACKS = 8 never dropped out in 30 s (27 graphs).
# Fixed: graphs stay at 2-3 (one previous pass rings out its reverb tail), Audio stays OK indefinitely,
# and Pause goes quiet right away.
#
# No randomness (selectRandomFile ignores seed()), so every run is identical.
# TRACKS sets how much each graph costs: 15 reverbs is ~20% of the audio budget on that Mac, so the
# first play (2 graphs while looping) is clean and only the leak tips it over. Lower it on slow machines
# (e.g. Chromebooks) if the first pass already crackles.

TEMPO = 200        # 1 measure = 1.2 s per loop pass
TRACKS = 15        # tracks with a reverb
SOUND = DUBSTEP_PERCDRUM_001

setTempo(TEMPO)

for track in range(1, TRACKS + 1):
    fitMedia(SOUND, track, 1, 2)              # 1 measure of audio per track
    setEffect(track, VOLUME, GAIN, -18)       # keep the sum of identical tracks at a sane level
    setEffect(track, REVERB, MIX, 0.5)
