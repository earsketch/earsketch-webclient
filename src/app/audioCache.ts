// Cache of sliced and time-stretched clip buffers, made by fixClip in postRun.ts.
// A run is one top-level postRun call: runner.run calls startRun before it and endRun after it.
//
// Two limits keep the cache from filling memory (see tests/manual/audio-performance/plan-clip-cache.md):
// - "Three strikes": at the end of each run, entries that the last STRIKES runs didn't use are evicted.
//   A typical edit-and-run loop reuses almost everything, so normal songs keep their entries.
// - A byte budget sized from the device's memory: past it, least recently used entries are evicted.
//   Entries used by the current run are never evicted (playback needs them, and the DAW holds them anyway, so
//   evicting them would free nothing). If the current run alone would pass the budget, its further new entries
//   aren't cached: they're still made and played, just not kept.

// Evict an entry once this many runs in a row haven't used it.
export const STRIKES = 3

// Budget = BUDGET_SHARE of the estimated memory at which the tab fails, capped at MAX_RAM_SHARE of the RAM.
// The failure point was measured at ~2.5 GB of audio on a 2 GB Chromebook and ~9.7 GB on a 32 GB Mac:
// roughly FAILURE_GB_PER_SQRT_GB * sqrt(RAM in GB).
export const BUDGET_SHARE = 0.3
export const MAX_RAM_SHARE = 0.5
export const FAILURE_GB_PER_SQRT_GB = 1.77
// navigator.deviceMemory is Chrome/Edge only (rounded to a power of 2 and capped); assume this elsewhere.
export const DEFAULT_DEVICE_MEMORY_GB = 4
// For testing smaller devices on a big machine: localStorage.setItem("esDeviceMemoryOverride", "2"), then reload.
export const DEVICE_MEMORY_OVERRIDE_KEY = "esDeviceMemoryOverride"

const GB = 2 ** 30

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
// Bytes of entries used by the current run (can't be evicted).
let runBytes = 0
// New entries not cached this run because the run alone passed the budget.
let runSkipped = 0
let budget = budgetBytes()

// Bytes of decoded audio (32-bit float samples).
export const bytesOf = (buffer: AudioBuffer) => buffer.length * buffer.numberOfChannels * 4

export type DeviceMemorySource = "override" | "navigator" | "default"

// Device RAM in GB, as reported by the browser, with a localStorage override for testing.
export function deviceMemory(): { gb: number, source: DeviceMemorySource } {
    try {
        const override = parseFloat(window.localStorage.getItem(DEVICE_MEMORY_OVERRIDE_KEY) ?? "")
        if (override > 0) return { gb: override, source: "override" }
    } catch {
        // localStorage unavailable
    }
    const reported = (window.navigator as any).deviceMemory
    if (typeof reported === "number" && reported > 0) return { gb: reported, source: "navigator" }
    return { gb: DEFAULT_DEVICE_MEMORY_GB, source: "default" }
}

export function budgetBytes(ramGB = deviceMemory().gb) {
    const failureGB = FAILURE_GB_PER_SQRT_GB * Math.sqrt(ramGB)
    return Math.min(BUDGET_SHARE * failureGB, MAX_RAM_SHARE * ramGB) * GB
}

export function startRun() {
    run++
    runBytes = 0
    runSkipped = 0
    budget = budgetBytes()
}

// Returns how many new entries this run didn't cache because of the budget.
export function endRun() {
    for (const [key, entry] of entries) {
        if (run - entry.lastUsedRun < STRIKES) break // sorted, so all later entries are newer
        remove(key, entry)
    }
    evictOverBudget()
    return { skipped: runSkipped }
}

// Evict least recently used entries until the total fits the budget, never touching the current run's entries.
function evictOverBudget() {
    for (const [key, entry] of entries) {
        if (totalBytes <= budget || entry.lastUsedRun === run) break
        remove(key, entry)
    }
}

function use(key: string, entry: Entry) {
    if (entry.lastUsedRun !== run) runBytes += entry.bytes
    entry.lastUsedRun = run
    entries.delete(key)
    entries.set(key, entry)
}

function remove(key: string, entry: Entry) {
    entries.delete(key)
    totalBytes -= entry.bytes
    if (entry.lastUsedRun === run) runBytes -= entry.bytes
}

export function getClip(key: string) {
    const entry = entries.get(key)
    if (entry === undefined) return undefined
    use(key, entry)
    return entry.buffer
}

// Returns whether the buffer was cached.
export function setClip(key: string, buffer: AudioBuffer) {
    const old = entries.get(key)
    if (old) remove(key, old)
    const bytes = bytesOf(buffer)
    if (runBytes + bytes > budget) {
        runSkipped++
        return false
    }
    entries.set(key, { buffer, bytes, lastUsedRun: run })
    totalBytes += bytes
    runBytes += bytes
    // Evict older entries now rather than at the end of the run, so a long run doesn't peak at twice the budget.
    evictOverBudget()
    return true
}

// Size of the clip cache (for the Debug panel).
export function stats() {
    return { entries: entries.size, bytes: totalBytes, run, budget }
}

// Empty the cache and reset the run counter (for tests).
export function reset() {
    entries.clear()
    totalBytes = 0
    run = 0
    runBytes = 0
    runSkipped = 0
    budget = budgetBytes()
}
