import { describe, expect, it } from "vitest"
import { scheduleAutomation } from "../../../../src/audio/effects"
import { Effect } from "../../../../src/audio/effectlibrary"
import { TempoMap } from "../../../../src/app/tempo"
import type { Envelope, Track } from "../../../../src/types/common"

// 120 BPM, 4/4: one measure is 2 seconds.
const tempoMap = new TempoMap([{ measure: 1, tempo: 120 }])

// FILTER_FREQ has no scaling, so scheduled values equal envelope values.
function schedule(envelope: Envelope, startMeasure: number, endMeasure: number, waStartTime: number) {
    const calls: [string, number, number][] = []
    const effects = {
        FILTER: {
            parameters: {
                FILTER_FREQ: {
                    setValueAtTime: (value: number, time: number) => calls.push(["set", value, time]),
                    linearRampToValueAtTime: (value: number, time: number) => calls.push(["ramp", value, time]),
                },
            },
        } as unknown as Effect,
    }
    const track = { clips: [], effects: { FILTER: { FILTER_FREQ: envelope } } } as unknown as Track
    scheduleAutomation(effects, track, tempoMap, tempoMap.measureToTime(startMeasure), tempoMap.measureToTime(endMeasure), waStartTime)
    return calls
}

const point = (measure: number, value: number, shape: "square" | "linear" = "square") => ({ measure, value, shape, sourceLines: [] })

describe("scheduleAutomation", () => {
    it("schedules points inside the pass relative to its start", () => {
        const calls = schedule([point(1, 100), point(2, 200), point(3, 300)], 1, 5, 10)
        expect(calls).toEqual([["set", 100, 10], ["set", 200, 12], ["set", 300, 14]])
    })

    it("schedules nothing after the end of the pass", () => {
        const calls = schedule([point(1, 100), point(3, 300), point(7, 700)], 1, 5, 10)
        expect(calls).toEqual([["set", 100, 10], ["set", 300, 14]])
    })

    it("keeps a point exactly at the end of the pass", () => {
        const calls = schedule([point(1, 100), point(5, 500)], 1, 5, 10)
        expect(calls).toEqual([["set", 100, 10], ["set", 500, 18]])
    })

    it("ends a ramp that crosses the end of the pass at the value it reaches there", () => {
        // Ramp from 100 at measure 1 to 900 at measure 9; the pass ends at measure 5, halfway.
        const calls = schedule([point(1, 100, "linear"), point(9, 900)], 1, 5, 10)
        expect(calls).toEqual([["set", 100, 10], ["ramp", 500, 18]])
    })

    it("starts a later pass from the interpolated value", () => {
        // Same ramp, pass from measure 3 to 5: starts at 300.
        const calls = schedule([point(1, 100, "linear"), point(9, 900)], 3, 5, 20)
        expect(calls).toEqual([["set", 300, 20], ["ramp", 500, 24]])
    })

    it("starts mid-ramp at the value the ramp passes through, in scaled units", () => {
        // VOLUME GAIN is in dB but ramps in gain. Ramp from -40 dB (0.01) at measure 1 to 0 dB (1.0) at measure 5;
        // from measure 2 the ramp is at 0.01 + 0.99 / 4 = 0.2575, not at -30 dB (0.0316).
        const calls: [string, number, number][] = []
        const record = (kind: string) => (value: number, time: number) => calls.push([kind, value, time])
        const effects = {
            VOLUME: { parameters: { GAIN: { setValueAtTime: record("set"), linearRampToValueAtTime: record("ramp") } } } as unknown as Effect,
        }
        const track = { clips: [], effects: { VOLUME: { GAIN: [point(1, -40, "linear"), point(5, 0)] } } } as unknown as Track
        scheduleAutomation(effects, track, tempoMap, tempoMap.measureToTime(2), tempoMap.measureToTime(5), 0)
        expect(calls[0][1]).toBeCloseTo(0.2575)
        expect(calls[1]).toEqual(["ramp", 1, 6])
    })

    it("lets consecutive loop passes share a parameter", () => {
        // Loop measures 1-3 of a ramp over measures 1-5. Each pass ramps 100 -> 300, then jumps back.
        const envelope = [point(1, 100, "linear"), point(5, 500)]
        const pass1 = schedule(envelope, 1, 3, 10)
        const pass2 = schedule(envelope, 1, 3, 14)
        expect([...pass1, ...pass2]).toEqual([
            ["set", 100, 10], ["ramp", 300, 14],
            ["set", 100, 14], ["ramp", 300, 18],
        ])
    })
})
