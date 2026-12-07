# One makeBeat on one track: HITS evenly spaced hits per measure (16 = every 16th note), clip count = HITS * MEASURES.
# Lower HITS for a control with the same length and fewer clips.
# User-reported thresholds (2026-12-06, with the aria memo and 8 px waveform fixes deployed):
#   MEASURES = 12   (192 clips)    playhead stutters on a 2 GB Ubuntu laptop
#   MEASURES = 64   (1,024 clips)  audio drops out on the 2 GB laptop
#   MEASURES = 800  (12,800 clips) audio drops out on a 32 GB MacBook Pro
#   MEASURES = 1600 (25,600 clips) crash
from earsketch import *
setTempo(120)
MEASURES = 32
HITS = 16
makeBeat(OS_LOWTOM04, 1, 1, ("0" + "-" * (16 // HITS - 1)) * HITS * MEASURES)
setEffect(1, VOLUME, GAIN, -18)
