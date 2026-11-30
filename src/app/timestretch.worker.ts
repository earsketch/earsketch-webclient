// Web Worker that time-stretches one channel of audio at a time with Kali.
// Runs off the main thread so that stretching clips after a script run doesn't block the UI.
import "@lib/kali.min" // assigns globalThis.Kali
import { TempoMap } from "./tempo"

export interface StretchRequest {
    id: number
    input: Float32Array
    sampleRate: number
    sourceTempo: number
    tempoPoints: TempoMap["points"]
    start: number
}

export type StretchResponse = { id: number, output: Float32Array } | { id: number, error: string }

// The DOM typings don't include worker globals, but a Worker has the same `onmessage`/`postMessage` shape.
const ctx = globalThis as unknown as Worker
const Kali = (globalThis as any).Kali

ctx.onmessage = ({ data }: MessageEvent<StretchRequest>) => {
    const { id, input, sampleRate, sourceTempo, tempoPoints, start } = data
    let response: StretchResponse
    try {
        const output = timestretch(input, sampleRate, sourceTempo, new TempoMap(tempoPoints), start)
        response = { id, output }
    } catch (error: any) {
        response = { id, error: error?.stack ?? String(error) }
    }
    ctx.postMessage(response, "output" in response ? [response.output.buffer] : [])
}

function timestretch(input: Float32Array, sampleRate: number, sourceTempo: number, targetTempoMap: TempoMap, start: number) {
    // Use Kali, a JS implementation of the WSOLA timestretch algorithm
    const kali = new Kali(1)
    const USE_QUICK_SEARCH_ALG = true
    kali.setup(sampleRate, 1, USE_QUICK_SEARCH_ALG)
    // For reasons unknown, Kali tends to output a discontinuity at the start.
    // So, we warm it up by feeding in (and then dropping) some silence.
    const padding = new Float32Array(1024)
    kali.input(padding)
    kali.process()
    kali.output(padding)

    // Feed the input buffer to Kali a little bit at a time,
    // calling `kali.setTempo` over the duration of the buffer to respond to tempo changes.
    const CHUNK_SIZE = 128 // granularity of tempo updates
    const startTime = targetTempoMap.measureToTime(start)
    let samples = 0
    for (let i = 0; i < input.length; i += CHUNK_SIZE) {
        const factor = targetTempoMap.getTempoAtTime(startTime + samples / sampleRate) / sourceTempo
        kali.setTempo(factor)
        // May be shorter than CHUNK_SIZE if this is the last chunk.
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
