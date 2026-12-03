// Snapshots of the audio caches after each run, for the Debug panel.
// runner.run records an "es:postRun" performance measure when a run finishes; each one triggers a snapshot.
import * as audioLibrary from "../app/audiolibrary"
import * as audioCache from "../app/audioCache"

export interface RunCaches {
    run: number
    // Downloaded and decoded sounds (audioLibrary.cache.sounds entries with audio loaded).
    sounds: number
    soundBytes: number
    // createAudioSlice / createAudioStretch results, also stored in audioLibrary.cache.sounds.
    transformed: number
    transformedBytes: number
    // Sliced and time-stretched clips (src/app/audioCache.ts).
    clips: number
    clipBytes: number
    // All three, as counted here (independently of audioCache's own accounting).
    totalBytes: number
}

const MAX_RUNS = 20
const history: RunCaches[] = []

const bytesOf = (buffer: AudioBuffer) => buffer.length * buffer.numberOfChannels * 4

async function snapshot() {
    const clipCache = audioCache.stats()
    const run = clipCache.run // the run that just finished (runner.run calls audioCache.endRun before the measure)
    let sounds = 0
    let soundBytes = 0
    let transformed = 0
    let transformedBytes = 0
    for (const [key, entry] of Object.entries(audioLibrary.cache.sounds)) {
        if (!entry.buffer) continue // metadata only (the library listing caches metadata for every sound)
        let buffer: AudioBuffer
        try {
            buffer = await entry.buffer
        } catch {
            continue // failed download
        }
        // Transformed sounds are keyed like "SOUND|SLICE1:2" or "SOUND|STRETCH1.5".
        if (key.includes("|")) {
            transformed++
            transformedBytes += bytesOf(buffer)
        } else {
            sounds++
            soundBytes += bytesOf(buffer)
        }
    }
    const totalBytes = soundBytes + transformedBytes + clipCache.bytes
    history.push({ run, sounds, soundBytes, transformed, transformedBytes, clips: clipCache.entries, clipBytes: clipCache.bytes, totalBytes })
    if (history.length > MAX_RUNS) history.shift()
}

try {
    new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
            if (entry.name === "es:postRun") snapshot()
        }
    }).observe({ type: "measure" })
} catch {
    // PerformanceObserver for measures is not supported in this browser.
}

// Oldest first.
export const getRunCaches = () => [...history]
