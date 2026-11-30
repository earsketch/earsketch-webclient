from earsketch import *
from random import *

# Seeded variant of performance_test.py so runs are reproducible.
seed(42)
setTempo(80)

TRACKS = 20        # number of tracks that get the effect
SOUNDS = 100       # insertMediaSection pairs
EFFECT = "REVERB"  # a key of EFFECTS below, or "NONE"

# effect name -> (effect, parameter, value); a random MIX where the effect has one
EFFECTS = {
    "VOLUME": (VOLUME, GAIN, lambda: -3),
    "PAN": (PAN, LEFT_RIGHT, lambda: randint(-100, 100)),
    "COMPRESSOR": (COMPRESSOR, COMPRESSOR_THRESHOLD, lambda: -18),
    "DELAY": (DELAY, MIX, random),
    "FILTER": (FILTER, MIX, random),
    "BANDPASS": (BANDPASS, MIX, random),
    "EQ3BAND": (EQ3BAND, MIX, random),
    "CHORUS": (CHORUS, MIX, random),
    "FLANGER": (FLANGER, MIX, random),
    "PHASER": (PHASER, MIX, random),
    "TREMOLO": (TREMOLO, MIX, random),
    "DISTORTION": (DISTORTION, MIX, random),
    "PITCHSHIFT": (PITCHSHIFT, MIX, random),
    "RINGMOD": (RINGMOD, MIX, random),
    "WAH": (WAH, MIX, random),
    "REVERB": (REVERB, MIX, random),
}

for i in range(1, SOUNDS + 1):
    x = 1 + random() * 1.5
    insertMediaSection(selectRandomFile(DUBSTEP_140_BPM__DUBPERCDRUM), randint(1, TRACKS), random() * 4 + 1, x, x + random() * 0.25)
    insertMediaSection(selectRandomFile(DUBSTEP_140_BPM__DUBSFX), randint(1, TRACKS), random() * 4 + 1, 1, 1 + random() * 0.15)

if EFFECT != "NONE":
    effect, parameter, value = EFFECTS[EFFECT]
    for i in range(1, TRACKS + 1):
        setEffect(i, effect, parameter, value())
