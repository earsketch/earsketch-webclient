// Injected via page.addInitScript before the app loads. Does not modify app code.
// Exposes window.__es with node counters, the app's AudioContext, and an output probe.
(() => {
    const es = window.__es = {
        ctx: null,
        created: {},          // node type -> count constructed
        sourcesRunning: {},   // scheduled source type -> started minus stopped
        tap: null,            // AnalyserNode fed by everything connected to destination
        destInputs: 0,        // number of connect() calls into destination
        log: [],
    }
    const bump = (obj, k, d = 1) => { obj[k] = (obj[k] || 0) + d }

    // Capture the app's AudioContext.
    const RealAC = window.AudioContext
    window.AudioContext = class extends RealAC {
        constructor(...args) {
            super(...args)
            if (!es.ctx) {
                es.ctx = this
                es.tap = new AnalyserNode(this, { fftSize: 2048 })
            }
        }
    }

    // Count node construction (both `new XNode(ctx)` and `ctx.createX()` go through the constructors in Chrome,
    // but createX doesn't call the patched global, so patch both).
    const types = ["GainNode", "DelayNode", "BiquadFilterNode", "ConstantSourceNode", "OscillatorNode",
        "AudioBufferSourceNode", "ChannelMergerNode", "ChannelSplitterNode", "WaveShaperNode",
        "DynamicsCompressorNode", "AudioWorkletNode", "ConvolverNode", "AnalyserNode"]
    for (const name of types) {
        const Real = window[name]
        if (!Real) continue
        const Wrapped = class extends Real {
            constructor(...args) { super(...args); bump(es.created, name) }
        }
        Object.defineProperty(Wrapped, "name", { value: name })
        window[name] = Wrapped
    }
    const factories = { createGain: "GainNode", createDelay: "DelayNode", createBiquadFilter: "BiquadFilterNode",
        createConstantSource: "ConstantSourceNode", createOscillator: "OscillatorNode",
        createBufferSource: "AudioBufferSourceNode", createDynamicsCompressor: "DynamicsCompressorNode" }
    for (const [fn, name] of Object.entries(factories)) {
        const real = BaseAudioContext.prototype[fn]
        BaseAudioContext.prototype[fn] = function (...args) { bump(es.created, name); return real.apply(this, args) }
    }

    // Track running scheduled sources (started and not stopped / ended).
    // AudioBufferSourceNode declares its own start(when, offset, duration), shadowing the base class's,
    // so patch both. (Before 2026-11-30 only the base was patched, and clip sources were never counted.)
    const state = new WeakMap()
    const owners = new Set()
    for (const start of [AudioScheduledSourceNode.prototype, window.AudioBufferSourceNode.prototype]) {
        let p = start
        while (p && !Object.prototype.hasOwnProperty.call(p, "start")) p = Object.getPrototypeOf(p)
        if (p) owners.add(p)
    }
    for (const proto of owners) {
        const realStart = proto.start
        proto.start = function (...args) {
            const t = this.constructor.name
            state.set(this, "running")
            bump(es.sourcesRunning, t)
            this.addEventListener("ended", () => {
                if (state.get(this) === "running") { state.set(this, "ended"); bump(es.sourcesRunning, t, -1) }
            })
            return realStart.apply(this, args)
        }
    }

    // Tap everything connected to destination so we can inspect the final output.
    const realConnect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (target, ...rest) {
        if (es.ctx && target === es.ctx.destination) {
            es.destInputs++
            realConnect.call(this, es.tap)
        }
        return realConnect.call(this, target, ...rest)
    }

    // Track AudioBuffers: created count/bytes, and live bytes (via FinalizationRegistry, so force GC
    // with CDP HeapProfiler.collectGarbage before reading for an accurate live figure).
    es.buffers = { created: 0, createdBytes: 0, live: 0, liveBytes: 0 }
    const finalizer = new FinalizationRegistry(bytes => { es.buffers.live--; es.buffers.liveBytes -= bytes })
    const trackBuffer = buf => {
        const bytes = buf.length * buf.numberOfChannels * 4
        es.buffers.created++; es.buffers.createdBytes += bytes
        es.buffers.live++; es.buffers.liveBytes += bytes
        finalizer.register(buf, bytes)
        return buf
    }
    const RealAudioBuffer = window.AudioBuffer
    window.AudioBuffer = class extends RealAudioBuffer {
        constructor(...args) { super(...args); trackBuffer(this) }
    }
    const realCreateBuffer = BaseAudioContext.prototype.createBuffer
    BaseAudioContext.prototype.createBuffer = function (...args) { return trackBuffer(realCreateBuffer.apply(this, args)) }
    const realDecode = BaseAudioContext.prototype.decodeAudioData
    BaseAudioContext.prototype.decodeAudioData = function (...args) {
        return realDecode.apply(this, args).then(trackBuffer)
    }

    // Main-thread long tasks (>50 ms), which show up as UI jank.
    es.longTasks = []
    try {
        new PerformanceObserver(list => {
            for (const e of list.getEntries()) es.longTasks.push({ start: Math.round(e.startTime), ms: Math.round(e.duration) })
        }).observe({ type: "longtask", buffered: true })
    } catch {}
    // Summarize long tasks since a timestamp (performance.now()).
    es.longTasksSince = since => {
        const ts = es.longTasks.filter(t => t.start >= since)
        return { count: ts.length, totalMs: ts.reduce((a, t) => a + t.ms, 0), maxMs: Math.max(0, ...ts.map(t => t.ms)) }
    }

    // Probe output: RMS, peak, NaN/Infinity count over the last analyser window.
    es.probe = () => {
        const out = { state: es.ctx?.state, t: es.ctx?.currentTime }
        if (es.tap) {
            const buf = new Float32Array(es.tap.fftSize)
            es.tap.getFloatTimeDomainData(buf)
            let sum = 0, peak = 0, bad = 0
            for (const x of buf) {
                if (!Number.isFinite(x)) { bad++; continue }
                sum += x * x; peak = Math.max(peak, Math.abs(x))
            }
            Object.assign(out, { rms: Math.sqrt(sum / buf.length), peak, nonFinite: bad })
        }
        if (es.ctx?.playbackStats) {
            const s = es.ctx.playbackStats
            Object.assign(out, { underrunEvents: s.underrunEvents, underrunDuration: s.underrunDuration,
                averageLatency: s.averageLatency })
        }
        out.buffers = { ...es.buffers, createdMB: +(es.buffers.createdBytes / 2 ** 20).toFixed(1),
            liveMB: +(es.buffers.liveBytes / 2 ** 20).toFixed(1) }
        if (performance.memory) out.jsHeapMB = +(performance.memory.usedJSHeapSize / 2 ** 20).toFixed(1)
        out.created = { ...es.created }
        out.running = { ...es.sourcesRunning }
        return out
    }
})()
