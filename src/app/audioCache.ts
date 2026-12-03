// Cache of sliced and time-stretched clip buffers, made by fixClip in postRun.ts.
// A run is one top-level postRun call: runner.run calls startRun before it and endRun after it.
//
// "Three strikes": at the end of each run, entries that the last STRIKES runs didn't use are evicted.
// A typical edit-and-run loop reuses almost everything, so normal songs keep their entries; scripts with
// random slice points stop accumulating new entries forever.

// Evict an entry once this many runs in a row haven't used it.
export const STRIKES = 3

interface Entry {
    buffer: AudioBuffer
    bytes: number
    lastUsedRun: number
}

// Map order is least recently used first: every use moves the entry to the end.
// Since lastUsedRun only grows, it's also sorted by lastUsedRun.
const entries = new Map<string, Entry>()
let totalBytes = 0
let run = 0

// Bytes of decoded audio (32-bit float samples).
export const bytesOf = (buffer: AudioBuffer) => buffer.length * buffer.numberOfChannels * 4

export function startRun() {
    run++
}

export function endRun() {
    for (const [key, entry] of entries) {
        if (run - entry.lastUsedRun < STRIKES) break // sorted, so all later entries are newer
        remove(key, entry)
    }
}

function use(key: string, entry: Entry) {
    entry.lastUsedRun = run
    entries.delete(key)
    entries.set(key, entry)
}

function remove(key: string, entry: Entry) {
    entries.delete(key)
    totalBytes -= entry.bytes
}

export function getClip(key: string) {
    const entry = entries.get(key)
    if (entry === undefined) return undefined
    use(key, entry)
    return entry.buffer
}

export function setClip(key: string, buffer: AudioBuffer) {
    const old = entries.get(key)
    if (old) remove(key, old)
    const entry = { buffer, bytes: bytesOf(buffer), lastUsedRun: run }
    entries.set(key, entry)
    totalBytes += entry.bytes
}

// Size of the clip cache (for the Debug panel).
export function stats() {
    return { entries: entries.size, bytes: totalBytes, run }
}

// Empty the cache and reset the run counter (for tests).
export function reset() {
    entries.clear()
    totalBytes = 0
    run = 0
}
