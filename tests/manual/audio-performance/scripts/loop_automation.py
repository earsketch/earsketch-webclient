from earsketch import *

# Loop-point check for effect automation and reverb tails (plan-loop-graph.md).
#
# A steady pad fades in over the whole project, then the reverb rings after it stops.
# Procedure: run, turn Loop on, press Play, and listen through a few passes.
#   - Each pass fades in again from quiet: the VOLUME ramp restarts at every loop point.
#   - With one graph reused across passes (audio-perf-fix-loop-graph), the reverb tail from the end of the
#     previous pass rings on into the start of the next one, like a DAW loop. Before, each pass started a
#     fresh reverb and the old one was cut off at the loop point.
#   - Loop a selection inside the ramp (e.g. measures 2-4): each pass ramps over that stretch only, then
#     jumps back down.
# Measured with `es_trace` (Debug panel: effect graphs should stay at one while looping).

TEMPO = 120        # 1 measure = 2 s; the project is 4 measures (8 s)
SOUND = HOUSE_DEEP_SINEPAD_001

setTempo(TEMPO)
fitMedia(SOUND, 1, 1, 5)
setEffect(1, VOLUME, GAIN, -36, 1, 0, 5)   # linear fade in over the whole project
setEffect(1, REVERB, MIX, 0.5)
setEffect(1, REVERB, REVERB_TIME, 3000)
