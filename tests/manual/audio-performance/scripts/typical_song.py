from earsketch import *

# A typical EarSketch song for DAW measurements: 10 tracks, 32 measures, 2-20+ clips per track
# (~180 clips after loop expansion), VOLUME on most tracks with a few fades, one REVERB, one DELAY.
setTempo(100)

fitMedia(Y01_DRUMS_1, 1, 1, 33)
fitMedia(Y01_BASS_1, 2, 5, 33)
fitMedia(Y02_GUITAR_1, 3, 9, 25)
fitMedia(RD_UK_HOUSE__EVOLVEPAD_2, 4, 1, 17)
fitMedia(RD_UK_HOUSE__EVOLVEPAD_3, 4, 17, 33)
fitMedia(ELECTRO_ANALOGUE_LEAD_012, 5, 17, 33)
fitMedia(TECHNO_SYNTHPLUCK_001, 6, 9, 17)
fitMedia(TECHNO_SYNTHPLUCK_001, 6, 25, 33)
fitMedia(Y33_CHOIR_1, 7, 25, 33)

# Drum hits with makeBeat: 2-measure patterns, repeated.
for m in range(1, 33, 2):
    makeBeat(YG_TRAP_KICK_4, 8, m, "0---0---0---0-0-0---0---0--0-0--")
for m in range(9, 33, 4):
    makeBeat(YG_TRAP_SNARE_5, 9, m, "----0-------0-------0-------0---")
for m in range(17, 33, 8):
    makeBeat(OS_LOWTOM04, 10, m, "0-0-0-0-")

for t in range(1, 9):
    setEffect(t, VOLUME, GAIN, -6)
setEffect(4, VOLUME, GAIN, -30, 1, -6, 5)
setEffect(5, VOLUME, GAIN, -6, 29, -30, 33)
setEffect(3, REVERB, MIX, 0.3)
setEffect(5, DELAY, DELAY_TIME, 300)
