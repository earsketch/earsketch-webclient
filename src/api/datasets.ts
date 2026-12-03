// Built-in datasets for importFile() and importImage().
// Scripts refer to these by constant (e.g. `importFile(FILE_HUMAN_DNA)`), and the constant's value is its own name,
// like effect and analysis constants. See src/datasets/README.md for sources and licenses.
import humanDnaURL from "../datasets/human_dna_hbb.txt?url"
import weatherURL from "../datasets/weather_atlanta_2024.csv?url"
import earthquakesURL from "../datasets/earthquakes_2024.csv?url"
import leadSheetURL from "../datasets/lead_sheet.json?url"
import bombaPianoURL from "../datasets/bomba_yuba_piano.json?url"
import melodyURL from "../datasets/melody_ode_to_joy.csv?url"
import piDigitsURL from "../datasets/pi_digits.txt?url"
import poemURL from "../datasets/poem_hope.txt?url"
import starryNightURL from "../datasets/starry_night.jpg?url"
import greatWaveURL from "../datasets/great_wave.jpg?url"
import hubblePillarsURL from "../datasets/pillars_of_creation.jpg?url"
import earthURL from "../datasets/blue_marble.jpg?url"
import mandelbrotURL from "../datasets/mandelbrot.png?url"
import rainbowURL from "../datasets/rainbow.png?url"

export const FILE_DATASETS: { readonly [name: string]: string } = {
    FILE_HUMAN_DNA: humanDnaURL,
    FILE_WEATHER_LOG: weatherURL,
    FILE_EARTHQUAKES: earthquakesURL,
    FILE_LEAD_SHEET: leadSheetURL,
    FILE_BOMBA_PIANO: bombaPianoURL,
    FILE_MELODY: melodyURL,
    FILE_PI_DIGITS: piDigitsURL,
    FILE_POEM: poemURL,
}

export const IMAGE_DATASETS: { readonly [name: string]: string } = {
    IMAGE_STARRY_NIGHT: starryNightURL,
    IMAGE_GREAT_WAVE: greatWaveURL,
    IMAGE_HUBBLE_PILLARS: hubblePillarsURL,
    IMAGE_EARTH: earthURL,
    IMAGE_MANDELBROT: mandelbrotURL,
    IMAGE_RAINBOW: rainbowURL,
}

export const FILE_DATASET_NAMES = Object.keys(FILE_DATASETS)
export const IMAGE_DATASET_NAMES = Object.keys(IMAGE_DATASETS)
export const DATASET_NAMES = FILE_DATASET_NAMES.concat(IMAGE_DATASET_NAMES)

// Strings that look like dataset constants (used to give a helpful error for typos instead of treating them as URLs).
export function looksLikeDatasetName(str: string) {
    return /^(FILE|IMAGE)_[A-Z0-9_]+$/.test(str)
}
