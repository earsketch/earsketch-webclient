from earsketch import *

# A heavy song for DAW measurements: 10 tracks, 64 measures, ~1,000 clips (mostly makeBeat 8th and 16th notes),
# VOLUME on a few tracks, two REVERBs.
setTempo(120)

for m in range(1, 65):
    makeBeat(OS_LOWTOM04, 1, m, "0-0-0-0-0-0-0-0-")       # 8 per measure: 512
for m in range(1, 65):
    makeBeat(YG_TRAP_KICK_4, 2, m, "0---0---0---0---")    # 4 per measure: 256
for m in range(1, 65):
    makeBeat(YG_TRAP_SNARE_5, 3, m, "----0-------0---")   # 2 per measure: 128

fitMedia(Y01_BASS_1, 4, 1, 65)
fitMedia(Y02_GUITAR_1, 5, 9, 57)
fitMedia(RD_UK_HOUSE__EVOLVEPAD_2, 6, 1, 65)
fitMedia(ELECTRO_ANALOGUE_LEAD_012, 7, 17, 49)
fitMedia(TECHNO_SYNTHPLUCK_001, 8, 1, 65)
fitMedia(Y33_CHOIR_1, 9, 33, 65)
fitMedia(HIPHOP_FUNKBEAT_001, 10, 1, 65)

setEffect(1, VOLUME, GAIN, -12)
setEffect(4, VOLUME, GAIN, -6)
setEffect(6, VOLUME, GAIN, -30, 1, -6, 9)
setEffect(6, REVERB, MIX, 0.4)
setEffect(9, REVERB, MIX, 0.3)
