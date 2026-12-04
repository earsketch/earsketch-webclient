// Snapshots of the audio caches after each run, for the Debug panel.
// runner.run records an "es:postRun" performance measure when a run finishes; each one triggers a snapshot.
import * as audioLibrary from "../app/audiolibrary"
import { getClipCacheStats } from "../app/postRun"

export interface RunCaches {
    run: number
    // Downloaded and decoded sounds (audioLibrary.cache.sounds entries with audio loaded).
    sounds: number
    soundBytes: number
    // createAudioSlice / createAudioStretch results, also stored in audioLibrary.cache.sounds.
    transformed: number
    transformedBytes: number
    // Sliced and time-stretched clips (clipCache in postRun.ts).
    clips: number
    clipBytes: number
}

const MAX_RUNS = 20
const history: RunCaches[] = []
let runCount = 0

const bytesOf = (buffer: AudioBuffer) => buffer.length * buffer.numberOfChannels * 4

async function snapshot() {
    const run = ++runCount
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
    const clipCache = getClipCacheStats()
    history.push({ run, sounds, soundBytes, transformed, transformedBytes, clips: clipCache.entries, clipBytes: clipCache.bytes })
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
