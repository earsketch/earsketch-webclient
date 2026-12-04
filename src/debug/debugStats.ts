// Lightweight performance instrumentation for the Debug panel.
// Installed on import (before any playback), it wraps Web Audio constructors and scheduling to count nodes,
// running sources, live effect graphs, and AudioBuffers, and observes main-thread long tasks.
// It adds no audio nodes, so it costs nothing on the audio thread; main-thread cost is a counter bump
// per node created/started.
// See tests/manual/audio-performance/ for the experiments these numbers come from.

export interface BufferStats {
    created: number
    createdBytes: number
    live: number // not yet garbage-collected (includes garbage that GC hasn't reached yet)
    liveBytes: number
}

const created: { [type: string]: number } = {}
const running: { [type: string]: number } = {}
const buffers: BufferStats = { created: 0, createdBytes: 0, live: 0, liveBytes: 0 }
const longTasks: { start: number, duration: number }[] = []

// Effect graphs: every effect parameter starts ConstantSourceNodes as the graph is built, and the player
// builds a whole project graph synchronously. So ConstantSourceNodes started in the same task belong to one
// graph. A graph counts as alive until all of its sources have ended (leaked graphs never end).
interface GraphGroup { running: number }
const graphs = new Set<GraphGroup>()
let currentGraph: GraphGroup | null = null

const bump = (counts: { [type: string]: number }, key: string, delta = 1) => {
    counts[key] = (counts[key] ?? 0) + delta
}

const NODE_TYPES = [
    "GainNode", "DelayNode", "BiquadFilterNode", "ConstantSourceNode", "OscillatorNode", "AudioBufferSourceNode",
    "ChannelMergerNode", "ChannelSplitterNode", "WaveShaperNode", "DynamicsCompressorNode", "AudioWorkletNode",
] as const

const FACTORIES: { [method: string]: string } = {
    createGain: "GainNode",
    createDelay: "DelayNode",
    createBiquadFilter: "BiquadFilterNode",
    createConstantSource: "ConstantSourceNode",
    createOscillator: "OscillatorNode",
    createBufferSource: "AudioBufferSourceNode",
    createDynamicsCompressor: "DynamicsCompressorNode",
}

function install() {
    const w = window as any
    if (w.__esDebugStatsInstalled) return
    w.__esDebugStatsInstalled = true

    // Node construction counts (`new XNode(...)` and `context.createX()`).
    for (const name of NODE_TYPES) {
        const Real = w[name]
        if (!Real) continue
        const Wrapped = class extends Real {
            constructor(...args: any[]) {
                super(...args)
                bump(created, name)
            }
        }
        Object.defineProperty(Wrapped, "name", { value: name })
        w[name] = Wrapped
    }
    for (const [method, name] of Object.entries(FACTORIES)) {
        const proto = BaseAudioContext.prototype as any
        const real = proto[method]
        proto[method] = function (...args: any[]) {
            bump(created, name)
            return real.apply(this, args)
        }
    }

    // Running sources: started and not yet ended. Sources that are never stopped never end,
    // so a steadily growing ConstantSourceNode count means leaked effect graphs.
    // AudioBufferSourceNode declares its own start(when, offset, duration), which shadows the base class's,
    // so patch every prototype in the chain that owns `start`.
    const patched = new Set<object>()
    const patchStart = (proto: any) => {
        for (let p = proto; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
            if (!Object.prototype.hasOwnProperty.call(p, "start") || patched.has(p)) continue
            patched.add(p)
            const realStart = p.start
            p.start = function (this: AudioScheduledSourceNode, ...args: any[]) {
                const type = this.constructor.name
                bump(running, type)
                let graph: GraphGroup | null = null
                if (type === "ConstantSourceNode") {
                    if (currentGraph === null) {
                        currentGraph = { running: 0 }
                        graphs.add(currentGraph)
                        window.queueMicrotask(() => { currentGraph = null })
                    }
                    graph = currentGraph
                    graph.running++
                }
                this.addEventListener("ended", () => {
                    bump(running, type, -1)
                    if (graph && --graph.running === 0) graphs.delete(graph)
                }, { once: true })
                return realStart.apply(this, args)
            }
            return // only the nearest owner runs for instances of this type
        }
    }
    patchStart(AudioScheduledSourceNode.prototype)
    patchStart(w.AudioBufferSourceNode.prototype)

    // AudioBuffers: created, and live until garbage-collected.
    const finalizer = new FinalizationRegistry<number>(bytes => {
        buffers.live--
        buffers.liveBytes -= bytes
    })
    const track = (buffer: AudioBuffer) => {
        const bytes = buffer.length * buffer.numberOfChannels * 4
        buffers.created++
        buffers.createdBytes += bytes
        buffers.live++
        buffers.liveBytes += bytes
        finalizer.register(buffer, bytes)
        return buffer
    }
    const RealAudioBuffer = w.AudioBuffer
    w.AudioBuffer = class extends RealAudioBuffer {
        constructor(...args: any[]) {
            super(...args)
            track(this as unknown as AudioBuffer)
        }
    }
    const contextProto = BaseAudioContext.prototype as any
    const realCreateBuffer = contextProto.createBuffer
    contextProto.createBuffer = function (...args: any[]) {
        return track(realCreateBuffer.apply(this, args))
    }
    const realDecode = contextProto.decodeAudioData
    contextProto.decodeAudioData = function (...args: any[]) {
        return realDecode.apply(this, args).then(track)
    }

    // Main-thread long tasks (> 50 ms).
    try {
        new PerformanceObserver(list => {
            for (const entry of list.getEntries()) {
                longTasks.push({ start: entry.startTime, duration: entry.duration })
            }
            const cutoff = window.performance.now() - 60_000
            while (longTasks.length && longTasks[0].start < cutoff) longTasks.shift()
        }).observe({ type: "longtask", buffered: true })
    } catch {
        // Long task timing is not supported in this browser.
    }
}

install()

export const getCreated = () => ({ ...created })
export const getRunning = () => ({ ...running })
export const getBuffers = (): BufferStats => ({ ...buffers })
// Effect graphs whose parameter sources are still running (including leaked ones).
export const getLiveEffectGraphs = () => graphs.size

// Main-thread long tasks over the last `windowMs`.
export function getLongTasks(windowMs: number) {
    const since = window.performance.now() - windowMs
    const recent = longTasks.filter(t => t.start + t.duration >= since)
    const busyMs = recent.reduce((sum, t) => sum + Math.min(t.duration, t.start + t.duration - since), 0)
    return {
        count: recent.length,
        busyFraction: busyMs / windowMs,
        maxMs: recent.reduce((max, t) => Math.max(max, t.duration), 0),
    }
}

// Most recent duration of a `window.performance.measure` entry (see runner.run).
export function getLastMeasure(name: string) {
    const entries = window.performance.getEntriesByName(name, "measure")
    return entries.length ? entries[entries.length - 1].duration : null
}
