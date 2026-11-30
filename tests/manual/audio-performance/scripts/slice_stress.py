from earsketch import *
from random import *

# Slice-heavy stress script. Deliberately UNSEEDED by default: live coders keep changing slice points,
# so every re-run produces new slices (new cache keys). Set SEED to a number to make runs repeat.
SEED = None
if SEED is not None:
    seed(SEED)
TEMPO = 80        # 140 matches the DUBSTEP_140 sounds, so no time-stretching happens
setTempo(TEMPO)

MODE = "SECTION"  # SECTION (insertMediaSection) | BEATSLICE (makeBeatSlice) | BOTH
TRACKS = 8
SECTIONS = 500     # SECTION mode: number of random insertMediaSection calls
MEASURES = 32      # BEATSLICE mode: makeBeatSlice on every measure of every track

drums = DUBSTEP_140_BPM__DUBPERCDRUM
hex = "0123456789ABCDEF"

if MODE in ("SECTION", "BOTH"):
    for i in range(SECTIONS):
        s = 1 + random() * 2
        insertMediaSection(selectRandomFile(drums), randint(1, TRACKS), 1 + random() * MEASURES, s, s + 0.0625 + random() * 0.25)

if MODE in ("BEATSLICE", "BOTH"):
    for t in range(1, TRACKS + 1):
        sound = selectRandomFile(drums)
        for m in range(1, MEASURES + 1):
            starts = [1 + random() for _ in range(16)]
            beat = ""
            for step in range(16):
                r = random()
                beat += hex[randint(0, 15)] if r < 0.5 else ("+" if r < 0.7 else "-")
            makeBeatSlice(sound, t, m, beat, starts)
