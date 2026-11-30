// Check that time stretching in Web Workers produces exactly what the old main-thread implementation did.
import { describe, expect, it } from "vitest"

import "@lib/kali.min" // assigns globalThis.Kali, for the reference implementation below
import { TempoMap } from "../../../src/app/tempo"
import { timestretchBuffer } from "../../../src/app/timestretch"

// The main-thread implementation from before the move to Web Workers, kept here as a reference.
function referenceTimestretch(input, sampleRate, sourceTempo, targetTempoMap, start) {
    const kali = new globalThis.Kali(1)
    kali.setup(sampleRate, 1, true)
    const padding = new Float32Array(1024)
    kali.input(padding)
    kali.process()
    kali.output(padding)
    const CHUNK_SIZE = 128
    const startTime = targetTempoMap.measureToTime(start)
    let samples = 0
    for (let i = 0; i < input.length; i += CHUNK_SIZE) {
        const factor = targetTempoMap.getTempoAtTime(startTime + samples / sampleRate) / sourceTempo
        kali.setTempo(factor)
        const chunk = input.subarray(i, i + CHUNK_SIZE)
        kali.input(chunk)
        kali.process()
        samples += chunk.length / factor
    }
    const output = new Float32Array(Math.round(samples))
    kali.flush()
    kali.output(output)
    return output
}

function makeBuffer(numberOfChannels, seconds, sampleRate = 44100) {
    const buffer = new AudioBuffer({ numberOfChannels, length: Math.round(seconds * sampleRate), sampleRate })
    for (let c = 0; c < numberOfChannels; c++) {
        const data = buffer.getChannelData(c)
        for (let i = 0; i < data.length; i++) {
            // A chord plus a click every quarter second, different per channel.
            const t = i / sampleRate
            data[i] = 0.3 * Math.sin(2 * Math.PI * (220 + 110 * c) * t) + 0.2 * Math.sin(2 * Math.PI * 331 * t) +
                (i % Math.round(sampleRate / 4) < 64 ? 0.4 : 0)
        }
    }
    return buffer
}

const cases = [
    { name: "constant tempo change", channels: 2, sourceTempo: 120, points: [{ measure: 1, tempo: 90 }], start: 1 },
    { name: "tempo ramp", channels: 2, sourceTempo: 100, points: [{ measure: 1, tempo: 65 }, { measure: 9, tempo: 178 }], start: 3.5 },
    { name: "mono", channels: 1, sourceTempo: 140, points: [{ measure: 1, tempo: 70 }, { measure: 3, tempo: 160 }], start: 1 },
]

describe("timestretchBuffer", () => {
    for (const { name, channels, sourceTempo, points, start } of cases) {
        it(`matches the main-thread implementation: ${name}`, async () => {
            const input = makeBuffer(channels, 2)
            const before = input.getChannelData(0).slice()
            const tempoMap = new TempoMap(points)
            const stretched = await timestretchBuffer(input, sourceTempo, tempoMap, start)

            const expected = referenceTimestretch(input.getChannelData(0), input.sampleRate, sourceTempo, tempoMap, start)
            expect(stretched.numberOfChannels).toBe(channels)
            expect(stretched.sampleRate).toBe(input.sampleRate)
            expect(stretched.length).toBe(expected.length)
            for (let c = 0; c < channels; c++) {
                const reference = referenceTimestretch(input.getChannelData(c), input.sampleRate, sourceTempo, tempoMap, start)
                expect(stretched.getChannelData(c)).toEqual(reference)
            }
            // The input is shared (cached), so it must not be transferred away or modified.
            expect(input.getChannelData(0)).toEqual(before)
        })
    }

    it("handles many concurrent stretches", async () => {
        const input = makeBuffer(2, 0.5)
        const tempoMap = new TempoMap([{ measure: 1, tempo: 80 }, { measure: 2, tempo: 150 }])
        const tempos = Array.from({ length: 12 }, (_, i) => 90 + i * 5)
        const results = await Promise.all(tempos.map(tempo => timestretchBuffer(input, tempo, tempoMap, 1)))
        for (const [i, result] of results.entries()) {
            expect(result.getChannelData(1)).toEqual(referenceTimestretch(input.getChannelData(1), input.sampleRate, tempos[i], tempoMap, 1))
        }
    })
})
