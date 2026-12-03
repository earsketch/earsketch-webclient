import { beforeEach, describe, expect, it } from "vitest"
import * as audioCache from "../../../../src/app/audioCache"

const MB = 2 ** 20

// Only length and numberOfChannels matter to the cache.
const buffer = (mb = 1) => ({ length: mb * MB / 4, numberOfChannels: 1 }) as AudioBuffer

// Simulate one run that uses the given keys (creating missing entries).
function run(...keys: string[]) {
    audioCache.startRun()
    for (const key of keys) {
        if (audioCache.getClip(key) === undefined) audioCache.setClip(key, buffer())
    }
    audioCache.endRun()
}

beforeEach(() => {
    audioCache.reset()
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
