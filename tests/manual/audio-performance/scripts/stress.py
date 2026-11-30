from earsketch import *
from random import *

# Seeded variant of tests/performance_test.py so runs are reproducible.
seed(42)
setTempo(80)

TRACKS = 20        # number of tracks that get the effect
SOUNDS = 100       # insertMediaSection pairs
EFFECT = "REVERB"  # REVERB | CHORUS | DELAY | NONE

for i in range(1, SOUNDS + 1):
    x = 1 + random() * 1.5
    insertMediaSection(selectRandomFile(DUBSTEP_140_BPM__DUBPERCDRUM), randint(1, TRACKS), random() * 4 + 1, x, x + random() * 0.25)
    insertMediaSection(selectRandomFile(DUBSTEP_140_BPM__DUBSFX), randint(1, TRACKS), random() * 4 + 1, 1, 1 + random() * 0.15)

for i in range(1, TRACKS + 1):
    if EFFECT == "REVERB":
        setEffect(i, REVERB, MIX, random())
    elif EFFECT == "CHORUS":
        setEffect(i, CHORUS, MIX, random())
    elif EFFECT == "DELAY":
        setEffect(i, DELAY, MIX, random())
