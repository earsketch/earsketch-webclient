// Cache of sliced and time-stretched clip buffers, made by fixClip in postRun.ts.
// A run is one top-level postRun call: runner.run calls startRun before it and endRun after it.

interface Entry {
    buffer: AudioBuffer
    bytes: number
}

const entries = new Map<string, Entry>()
let totalBytes = 0

// Bytes of decoded audio (32-bit float samples).
export const bytesOf = (buffer: AudioBuffer) => buffer.length * buffer.numberOfChannels * 4

export function startRun() {}

export function endRun() {}

export function getClip(key: string) {
    return entries.get(key)?.buffer
}

export function setClip(key: string, buffer: AudioBuffer) {
    const old = entries.get(key)
    if (old) totalBytes -= old.bytes
    const bytes = bytesOf(buffer)
    entries.set(key, { buffer, bytes })
    totalBytes += bytes
}

// Size of the clip cache (for the Debug panel).
export function stats() {
    return { entries: entries.size, bytes: totalBytes }
}

// Empty the cache (for tests).
export function reset() {
    entries.clear()
    totalBytes = 0
}
