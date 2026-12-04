from earsketch import *

# Amplitude overload demo: stacks loud clips until playback distorts badly.
#
# CAREFUL: turn your speakers or headphones down before pressing Play. The end of this song is clipped
# full-scale noise.
#
# Web Audio adds tracks together in floating point and never clips inside the graph, so this doesn't crash
# the browser. Live playback has no limiter (src/audio/player.ts connects the master gain straight to the
# speakers), so everything over full scale is hard-clipped at the output. Exports go through a
# DynamicsCompressor on the mix (src/audio/common.ts, useLimiter), so a downloaded WAV/MP3 of this script
# sounds much cleaner than playback. See experiment 10 in process.md.
#
# Procedure: run, then press Play. One more loud clip comes in every measure:
#   measure 1: one sound (clean)  ->  measures 2-4: loud sounds from different folders  ->
#   measures 5+: copies of the same wobble bass, in phase, so their peaks add up exactly.
# Compare with the export: Download -> WAV, and play the file.
# Fixed (limiter on live playback): the level stops growing and the crunch mostly goes away.
# Workaround today: lower the DAW volume slider; the clip happens after it.
#
# Measured with bench/amplitude.js scriptLevels() (live path rendered offline, TRACKS = 12). "Clipped" is the
# share of samples beyond full scale; "distortion" is the energy the hard clip removes, relative to the music
# (around -20 dB is clearly audible, -5 dB is barely below the music itself):
#   measure  tracks  peak       RMS       clipped  distortion
#   1        1        0.0 dBFS  -10.3 dB   0%      none
#   2        2       +5.3       -6.6       4.5%    -18 dB
#   4        4       +9.6       -4.0      10.8%    -12 dB
#   8        8       +12.1      -1.0      24%       -9 dB
#   12-15    12      +15.5      +3.0      48%       -5.5 dB

TRACKS = 12        # loud clips stacked, one more per measure
STACK = DUBSTEP_BASS_WOBBLE_001   # peaks at -2.2 dBFS; copies of it line up exactly
# Sounds that peak within ~1 dB of full scale, from different folders.
LOUD = [RD_UK_HOUSE_MAINBEAT_21, RD_ROCK_POPELECTRICBASS_22, ELECTRO_STARLEAD_001, TECHNO_MAINLOOP_004]

setTempo(140)
END = TRACKS + 4   # every clip plays until here

for i in range(TRACKS):
    if i < len(LOUD):
        sound = LOUD[i]
    else:
        sound = STACK
    fitMedia(sound, i + 1, 1 + i, END)
