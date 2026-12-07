from earsketch import *

# DAW visual load: one makeBeat call with a hit on every 16th note for 1,600 measures = 25,600 clips
# (plus 6,400 metronome clicks). Shared by the team as a script that makes the page crawl.
# See clip-playback.md, "A pathological script". Measured (Apple Silicon Mac, dev build, Dec 2026):
#   Run freezes the page ~13 s; every editor cursor line change ~2-3 s; ~80% busy and ~3 fps while playing;
#   playback is silent (100% audio underruns).
makeBeat(OS_LOWTOM04, 1, 1, "0"*16*16*100)
setEffect(1, VOLUME, GAIN, -12)
