import { beforeEach, describe, expect, it } from "vitest"
import * as audioCache from "../../../../src/app/audioCache"

const MB = 2 ** 20
const GB = 2 ** 30

// Size of each test entry in bytes.
let entrySize = MB

// Only length and numberOfChannels matter to the cache.
const buffer = () => ({ length: entrySize / 4, numberOfChannels: 1 }) as AudioBuffer

// Simulate one run that uses the given keys (creating missing entries).
function run(...keys: string[]) {
    audioCache.startRun()
    for (const key of keys) {
        if (audioCache.getClip(key) === undefined) audioCache.setClip(key, buffer())
    }
    audioCache.endRun()
}

// Pretend to be a 2 GB device and size entries so that 3 of them fit the budget, but not 4.
function useSmallBudget() {
    window.localStorage.setItem(audioCache.DEVICE_MEMORY_OVERRIDE_KEY, "2")
    audioCache.reset()
    entrySize = Math.floor(audioCache.stats().budget / 3.5 / 4) * 4
}

beforeEach(() => {
    window.localStorage.removeItem(audioCache.DEVICE_MEMORY_OVERRIDE_KEY)
    audioCache.reset()
    entrySize = MB
})

describe("three strikes", () => {
    it("keeps an unused entry for two runs and evicts it on the third", () => {
        run("a")
        run()
        run()
        expect(audioCache.getClip("a")).toBeDefined() // missed by 2 runs
        audioCache.reset()

        run("a")
        run()
        run()
        run()
        expect(audioCache.stats().entries).toBe(0) // missed by 3 runs
    })

    it("resets the count when an entry is used again", () => {
        run("a", "b")
        run()
        run()
        run("a") // "b" has now missed 3 runs
        expect(audioCache.stats().entries).toBe(1)
        run()
        run()
        expect(audioCache.getClip("a")).toBeDefined()
        expect(audioCache.getClip("b")).toBeUndefined()
    })

    it("counts lookups between runs as the previous run", () => {
        run("a")
        run()
        audioCache.getClip("a") // e.g. analyzeTrack during the next script's execution: counts as run 2
        run()
        run()
        expect(audioCache.stats().entries).toBe(1)
        run()
        expect(audioCache.stats().entries).toBe(0)
    })

    it("tracks bytes as entries are added and evicted", () => {
        run("a", "b")
        expect(audioCache.stats().bytes).toBe(2 * MB)
        run("a")
        run("a")
        run("a")
        expect(audioCache.stats().bytes).toBe(MB)
    })

    it("never evicts entries used in the current run", () => {
        for (let i = 0; i < 10; i++) run("a")
        expect(audioCache.getClip("a")).toBeDefined()
    })
})

describe("budget", () => {
    it("is sized from device memory with the square-root formula and the RAM/2 cap", () => {
        expect(audioCache.budgetBytes(2) / GB).toBeCloseTo(0.3 * 1.77 * Math.sqrt(2))
        expect(audioCache.budgetBytes(32) / GB).toBeCloseTo(0.3 * 1.77 * Math.sqrt(32))
        expect(audioCache.budgetBytes(0.25) / GB).toBeCloseTo(0.125) // capped at RAM/2
    })

    it("uses the localStorage override, then navigator.deviceMemory, then the default", () => {
        expect(audioCache.deviceMemory()).toEqual({ gb: audioCache.DEFAULT_DEVICE_MEMORY_GB, source: "default" })
        Object.defineProperty(window.navigator, "deviceMemory", { value: 8, configurable: true })
        expect(audioCache.deviceMemory()).toEqual({ gb: 8, source: "navigator" })
        window.localStorage.setItem(audioCache.DEVICE_MEMORY_OVERRIDE_KEY, "2")
        expect(audioCache.deviceMemory()).toEqual({ gb: 2, source: "override" })
        delete (window.navigator as any).deviceMemory
    })

    it("evicts least recently used entries past the budget", () => {
        useSmallBudget()
        run("a", "b")
        run("c")
        run("b") // order of last use: a, c, b
        run("d") // 4 entries: evict "a"
        expect(audioCache.stats().entries).toBe(3)
        expect(audioCache.stats().bytes).toBe(3 * entrySize)
        run("e") // evict "c"
        expect(audioCache.getClip("a")).toBeUndefined()
        expect(audioCache.getClip("c")).toBeUndefined()
        expect(audioCache.getClip("b")).toBeDefined()
    })

    it("never evicts the current run's entries, and stops caching once the run alone passes the budget", () => {
        useSmallBudget()
        run("old")
        audioCache.startRun()
        for (const key of ["a", "b", "c", "d", "e"]) {
            audioCache.setClip(key, buffer())
        }
        const { skipped } = audioCache.endRun()
        expect(skipped).toBe(2)
        expect(audioCache.getClip("old")).toBeUndefined()
        expect(["a", "b", "c"].every(key => audioCache.getClip(key) !== undefined)).toBe(true)
        expect(audioCache.getClip("d")).toBeUndefined()
        expect(audioCache.stats().bytes).toBe(3 * entrySize)
    })

    it("counts cache hits toward the run's share of the budget", () => {
        useSmallBudget()
        run("a", "b")
        audioCache.startRun()
        audioCache.getClip("a")
        audioCache.getClip("b")
        expect(audioCache.setClip("c", buffer())).toBe(true)
        expect(audioCache.setClip("d", buffer())).toBe(false)
        expect(audioCache.endRun().skipped).toBe(1)
        // The next run starts a fresh count.
        audioCache.startRun()
        expect(audioCache.setClip("d", buffer())).toBe(true)
        expect(audioCache.endRun().skipped).toBe(0)
    })
})

describe("sounds", () => {
    // Stand-in for audioLibrary.cache.sounds: names whose buffers are still held.
    let held: Set<string>
    const addSound = (name: string) => {
        held.add(name)
        audioCache.setSound(name, buffer(), () => held.delete(name))
    }

    beforeEach(() => {
        held = new Set()
    })

    it("follows three strikes and calls onEvict", () => {
        audioCache.startRun()
        addSound("A")
        addSound("A|SLICE1:2")
        audioCache.endRun()
        run()
        audioCache.useSound("A") // e.g. a preview between runs
        run()
        run()
        expect([...held]).toEqual(["A"])
        expect(audioCache.stats().kinds.sound.entries).toBe(1)
        expect(audioCache.stats().kinds.transformed.entries).toBe(0)
    })

    it("shares the budget with clips", () => {
        useSmallBudget()
        audioCache.startRun()
        addSound("A")
        addSound("B")
        audioCache.endRun()
        run("c", "d") // 4 entries: evict "A"
        expect([...held]).toEqual(["B"])
        expect(audioCache.stats().totalBytes).toBe(3 * entrySize)
    })

    it("counts sounds toward the run's share of the budget", () => {
        useSmallBudget()
        audioCache.startRun()
        addSound("A")
        addSound("B")
        addSound("C")
        expect(audioCache.setClip("c", buffer())).toBe(false)
        expect(audioCache.endRun().skipped).toBe(1)
    })

    it("never evicts the sound being previewed", () => {
        audioCache.startRun()
        addSound("A")
        audioCache.endRun()
        audioCache.setPreviewing("A")
        for (let i = 0; i < 5; i++) run()
        expect(held.has("A")).toBe(true)
        audioCache.setPreviewing(null)
        run()
        expect(held.has("A")).toBe(false)
    })

    it("forgets sounds without calling onEvict when the sound cache is cleared", () => {
        audioCache.startRun()
        addSound("A")
        audioCache.setClip("c", buffer())
        audioCache.endRun()
        audioCache.forgetSounds()
        expect(held.has("A")).toBe(true)
        expect(audioCache.stats().totalBytes).toBe(entrySize)
        expect(audioCache.stats().entries).toBe(1)
    })
})
