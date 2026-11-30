from earsketch import *
from random import *

setTempo(80)
n = 100

for i in range(1, n + 1):
    x = 1 + random() * 1.5
    insertMediaSection(selectRandomFile(DUBSTEP_140_BPM__DUBPERCDRUM), randint(1, 50), random() * 4 + 1, x, x + random() * 0.25)
    insertMediaSection(selectRandomFile(DUBSTEP_140_BPM__DUBSFX), randint(51, 100), random() * 4 + 1, 1, 1 + random() * 0.15)

#REVERB
for i in range(1, 60):
     setEffect(i, REVERB, MIX, random())

# constant n = 400 so 800 total sounds
# 60-65 tracks lagging and in some cases (due to random) crash, that is no sound

# constant n = 200 so 400 total sounds
# 60-65 tracks lagging and in some cases (due to random) crash, that is no sound

# constant n = 100 so 200 total sounds
# 60-65 tracks lagging and in some cases (due to random) crash, that is no sound


#DELAY
# for i in range(1, 100):
    # setEffect(i, DELAY, MIX, random())
    # setEffect(i, DELAY, DELAY_TIME, randint(3000, 4000))
    # setEffect(i, DELAY, DELAY_FEEDBACK, randint(-120, -1))

# No crash or lag with parameters MIX, DELAY_TIME, DELAY_FEEDBACK
# even trying n = 800 so 1600 total sounds


#CHORUS
# for i in range(1, 65):
#     setEffect(i, CHORUS, MIX, randint(0, 1))

# constant n = 400 so 800 total sounds
# 60-65 tracks lagging and in some cases (due to random) crash, that is no sound

# constant n = 200 so 400 total sounds
# 60-65 tracks lagging and in some cases (due to random) crash, that is no sound

# constant n = 100 so 200 total sounds
# 60-65 tracks lagging and in some cases (due to random) crash, that is no sound


# HIGHLIGHT: in some cases after crash, not only the audio will go off completely for that script but also
# for future scripts (why?)
# surprisingly the number of sounds did not had any influence on the crash, since the min number
# of tracks on reverb needed for crashing remain constant
# i will double check this, or even do it live


# for i in range(1, 100):
    # setEffect(i, PAN, LEFT_RIGHT, randint(-1, 1))
    # setEffect(i, FILTER, FILTER_FREQ, randint(100, 10000))
    # setEffect(i, CHORUS, MIX, randint(0, 1))
    # setEffect(1, DISTORTION, DISTO_GAIN, 0.7)
