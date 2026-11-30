// Time-stretch audio buffers to fit a tempo map.
// The actual stretching (Kali, a JS implementation of WSOLA) happens in a pool of Web Workers (see timestretch.worker.ts),
// so that stretching clips after a script run doesn't block the main thread.
import { TempoMap } from "./tempo"
import type { StretchRequest, StretchResponse } from "./timestretch.worker"

interface PoolWorker {
    worker: Worker
    pending: Map<number, { resolve: (output: Float32Array) => void, reject: (error: Error) => void }>
}

// Leave a core for the main thread (and the audio thread), but don't spin up more workers than we're likely to use.
const MAX_WORKERS = Math.max(1, Math.min(4, (window.navigator.hardwareConcurrency ?? 2) - 1))
const pool: PoolWorker[] = []
let nextId = 0

function createWorker() {
    const poolWorker: PoolWorker = {
        worker: new Worker(new URL("./timestretch.worker.ts", import.meta.url), { type: "module" }),
        pending: new Map(),
    }
    poolWorker.worker.onmessage = ({ data }: MessageEvent<StretchResponse>) => {
        const job = poolWorker.pending.get(data.id)!
        poolWorker.pending.delete(data.id)
        if ("output" in data) {
            job.resolve(data.output)
        } else {
            job.reject(new Error(`Timestretch failed: ${data.error}`))
        }
    }
    poolWorker.worker.onerror = event => {
        // The worker failed outside of a job (e.g. it couldn't load). Fail its jobs and replace it next time.
        event.preventDefault()
        const error = new Error(`Timestretch worker error: ${event.message}`)
        for (const job of poolWorker.pending.values()) {
            job.reject(error)
        }
        poolWorker.worker.terminate()
        const index = pool.indexOf(poolWorker)
        if (index !== -1) pool.splice(index, 1)
    }
    pool.push(poolWorker)
    return poolWorker
}

function getWorker() {
    // Use an idle worker if there is one, start a new worker if we can, or else queue on the least busy worker.
    const idle = pool.find(w => w.pending.size === 0)
    if (idle) return idle
    if (pool.length < MAX_WORKERS) return createWorker()
    return pool.reduce((a, b) => b.pending.size < a.pending.size ? b : a)
}

function timestretch(input: Float32Array, sampleRate: number, sourceTempo: number, targetTempoMap: TempoMap, start: number) {
    const { worker, pending } = getWorker()
    const id = nextId++
    // Copy the input: source buffers are cached and reused, so we can't transfer them.
    const request: StretchRequest = { id, input: input.slice(), sampleRate, sourceTempo, tempoPoints: targetTempoMap.points, start }
    return new Promise<Float32Array>((resolve, reject) => {
        pending.set(id, { resolve, reject })
        worker.postMessage(request, [request.input.buffer])
    })
}

export async function timestretchBuffer(input: AudioBuffer, sourceTempo: number, targetTempoMap: TempoMap, start: number) {
    // Stretch all channels in parallel. The first channel determines the buffer length.
    const channels = []
    for (let c = 0; c < input.numberOfChannels; c++) {
        channels.push(timestretch(input.getChannelData(c), input.sampleRate, sourceTempo, targetTempoMap, start))
    }
    const stretched = await Promise.all(channels)
    const stretchedBuffer = new AudioBuffer({ numberOfChannels: input.numberOfChannels, length: stretched[0].length, sampleRate: input.sampleRate })
    for (const [c, channel] of stretched.entries()) {
        stretchedBuffer.copyToChannel(channel, c)
    }
    return stretchedBuffer
}
