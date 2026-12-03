# Dataset Constants

The dataset constants are meant to be used with `importFile()` and `importImage()`. They are bundled with the client, so scripts that use them don't depend on third-party servers or CORS.

Everything here is in the public domain or was made for EarSketch. When adding a dataset, keep it small and license-clean, and record its source below.

## Files

### FILE_HUMAN_DNA

- **Description:** The 444-base coding sequence of the human *HBB* gene (hemoglobin subunit beta),
  as one line of the letters A, C, G and T.
- **File:** `human_dna_hbb.txt`
- **Source:** NCBI RefSeq NM_000518.5, coding sequence (`efetch ... rettype=fasta_cds_na`).
- **License:** Public domain (NCBI sequence data).

### FILE_WEATHER_LOG

- **Description:** Daily weather at Atlanta Hartsfield-Jackson airport (station USW00013874),
  2024-03-01 through 2024-04-30. Columns: date, max/min temperature (°C), precipitation (mm),
  average wind speed (m/s).
- **File:** `weather_atlanta_2024.csv`
- **Source:** NOAA GHCN-Daily, via the NOAA Open Data mirror
  `noaa-ghcn-pds.s3.amazonaws.com/csv/by_station/USW00013874.csv`. Values converted from tenths.
- **License:** Public domain (US government work).

### FILE_EARTHQUAKES

- **Description:** Every magnitude 6.5+ earthquake worldwide in 2024. Columns: time, latitude,
  longitude, depth (km), magnitude, place.
- **File:** `earthquakes_2024.csv`
- **Source:** USGS Earthquake Catalog
  (`earthquake.usgs.gov/fdsnws/event/1/query?format=csv&starttime=2024-01-01&endtime=2025-01-01&minmagnitude=6.5`),
  columns trimmed.
- **License:** Public domain (US government work).

### FILE_LEAD_SHEET

- **Description:** A small song "lead sheet": title, tempo, key, three EarSketch sound constants,
  and a `makeBeat`-style rhythm string.
- **File:** `lead_sheet.json`
- **Source:** Written for EarSketch. Sound names verified against the sound library.
- **License:** The repository's MIT License.

### FILE_BOMBA_PIANO

- **Description:** The notes of the EarSketch sound `IRCA_BOMBA_YUBA_1_PIANO` (4 measures at 100 bpm,
  Eb minor): each note's start position in measures (1 is the start of the sound), pitch name and MIDI
  number.
- **File:** `bomba_yuba_piano.json`
- **Source:** Transcribed from the sound's audio by `transcribe_bomba_piano.py`, using
  [Basic Pitch](https://github.com/spotify/basic-pitch), then cleaned up: start times snapped to the triplet grid, and overtones and octave doublings
  removed. Approximate; checked against the audio only by analysis, not by ear.
- **License:** The repository's MIT License. The sound itself is by Irizarry y Caraballo, from the
  EarSketch sound library.

### FILE_MELODY

- **Description:** The main theme of Beethoven's "Ode to Joy" in C major. Columns: note name, MIDI
  pitch, duration in beats.
- **File:** `melody_ode_to_joy.csv`
- **Source:** Transcribed for EarSketch.
- **License:** The composition (1824) is in the public domain; the transcription is under the
  repository's MIT License.

### FILE_PI_DIGITS

- **Description:** The first 1001 digits of π (`3` followed by 1000 decimals, no decimal point).
- **File:** `pi_digits.txt`
- **Source:** Computed with Machin's formula; checked against the "Feynman point" (decimals 762-767
  are `999999`).
- **License:** Public domain (mathematical facts).

### FILE_POEM

- **Description:** Emily Dickinson, "'Hope' is the thing with feathers".
- **File:** `poem_hope.txt`
- **Source:** First published 1891.
- **License:** Public domain.

## Images

Photos and paintings were downloaded as 330px-wide thumbnails from Wikimedia Commons; `importImage`
downsamples further, so larger files aren't needed.

### IMAGE_STARRY_NIGHT

![The Starry Night](starry_night.jpg)

- **Description:** Vincent van Gogh, *The Starry Night* (1889).
- **File:** `starry_night.jpg`
- **Source:** [Commons: Van Gogh - Starry Night - Google Art Project.jpg](https://commons.wikimedia.org/wiki/File:Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg).
- **License:** Public domain.

### IMAGE_GREAT_WAVE

![The Great Wave off Kanagawa](great_wave.jpg)

- **Description:** Katsushika Hokusai, *The Great Wave off Kanagawa* (c. 1831).
- **File:** `great_wave.jpg`
- **Source:** [Commons: Tsunami by hokusai 19th century.jpg](https://commons.wikimedia.org/wiki/File:Tsunami_by_hokusai_19th_century.jpg)
  (Metropolitan Museum of Art).
- **License:** Public domain.

### IMAGE_HUBBLE_PILLARS

![Pillars of Creation](pillars_of_creation.jpg)

- **Description:** The Hubble Space Telescope's "Pillars of Creation" in the Eagle Nebula.
- **File:** `pillars_of_creation.jpg`
- **Source:** [Commons: Eagle nebula pillars.jpg](https://commons.wikimedia.org/wiki/File:Eagle_nebula_pillars.jpg).
  Credit: NASA, Jeff Hester, and Paul Scowen (Arizona State University).
- **License:** Public domain (NASA).

### IMAGE_EARTH

![The Blue Marble](blue_marble.jpg)

- **Description:** "The Blue Marble", Earth photographed from Apollo 17 (1972).
- **File:** `blue_marble.jpg`
- **Source:** [Commons: The Earth seen from Apollo 17.jpg](https://commons.wikimedia.org/wiki/File:The_Earth_seen_from_Apollo_17.jpg).
  Credit: NASA/Apollo 17 crew.
- **License:** Public domain (NASA).

### IMAGE_MANDELBROT

![The Mandelbrot set](mandelbrot.png)

- **Description:** The Mandelbrot set, colored by how quickly each point escapes (330x275).
- **File:** `mandelbrot.png`
- **Source:** Generated for EarSketch by `generate_images.py`: the region [-2.2, 0.8] x
  [-1.25, 1.25], up to 100 iterations per pixel.
- **License:** The repository's MIT License.

### IMAGE_RAINBOW

![A rainbow gradient](rainbow.png)

- **Description:** A rainbow gradient: hue goes around the color wheel from left to right, and
  brightness fades from top to bottom (330x220).
- **File:** `rainbow.png`
- **Source:** Generated for EarSketch by `generate_images.py`.
- **License:** The repository's MIT License.
