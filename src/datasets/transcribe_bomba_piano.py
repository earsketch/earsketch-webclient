"""Transcribe IRCA_BOMBA_YUBA_1_PIANO into bomba_yuba_piano.json (the FILE_BOMBA_PIANO dataset).

Downloads the sound from the EarSketch sound library, transcribes it with Spotify's Basic Pitch,
then cleans up the result:
  - start times are snapped to the triplet grid (1/3 beat) the part is played on,
  - notes above MIDI 80 are dropped (overtones, not played notes),
  - a note is dropped if it is an octave doubling or overtone (+12, +19, +24, +28 or +31 semitones)
    of a lower note that is still sounding when it starts.

Setup (in a virtualenv):

    pip install "basic-pitch[onnx]"

Run from anywhere:

    python src/datasets/transcribe_bomba_piano.py [path/to/audio]

Without an audio path, the sound is downloaded. The JSON is written next to this script.
"""
import glob
import json
import os
import sys
import tempfile
import urllib.request
from fractions import Fraction

from basic_pitch import ICASSP_2022_MODEL_PATH
from basic_pitch.inference import predict

SOUND = "IRCA_BOMBA_YUBA_1_PIANO"
URL = "https://earsketch.gatech.edu/backend-static/Irizarry_Y_Caraballo/IRCA_BOMBA_YUBA_1_PIANO.flac"
TEMPO = 100
KEY = "Eb minor"
MEASURES = 4
NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
OVERTONE_INTERVALS = (12, 19, 24, 28, 31)


def transcribe(audio_path):
    model_dir = os.path.dirname(ICASSP_2022_MODEL_PATH)
    onnx = [p for p in glob.glob(os.path.join(model_dir, "*")) if p.endswith(".onnx")]
    _, _, raw = predict(audio_path, onnx[0] if onnx else ICASSP_2022_MODEL_PATH)

    seconds_per_beat = 60 / TEMPO

    def snap(seconds):
        return Fraction(round(seconds / seconds_per_beat * 3), 3)

    candidates = sorted(
        ((snap(start), snap(end), int(pitch)) for start, end, pitch, _amplitude, _bends in raw if pitch <= 80),
        key=lambda n: (n[0], n[2]),
    )
    kept = []
    for start, end, pitch in candidates:
        if end <= start:
            end = start + Fraction(1, 3)
        if any(pitch - k[2] in OVERTONE_INTERVALS and k[0] <= start < k[1] for k in kept):
            continue
        kept.append((start, end, pitch))

    return [
        {"measure": round(float(1 + start / 4), 4), "pitch": f"{NAMES[pitch % 12]}{pitch // 12 - 1}", "midi": pitch}
        for start, _end, pitch in kept
    ]


def write_json(path, notes):
    lines = ",\n".join("        " + json.dumps(n) for n in notes)
    with open(path, "w") as f:
        f.write(
            "{\n"
            f'    "sound": "{SOUND}",\n'
            f'    "tempo": {TEMPO},\n'
            f'    "key": "{KEY}",\n'
            f'    "measures": {MEASURES},\n'
            '    "notes": [\n'
            f"{lines}\n"
            "    ]\n"
            "}\n"
        )


if __name__ == "__main__":
    if len(sys.argv) > 1:
        audio = sys.argv[1]
    else:
        audio = os.path.join(tempfile.mkdtemp(), os.path.basename(URL))
        urllib.request.urlretrieve(URL, audio)
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "bomba_yuba_piano.json")
    write_json(out, transcribe(audio))
    print(f"Wrote {out}")
