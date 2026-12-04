// Amplitude experiments: how loud do EarSketch mixes get, and what happens above full scale?
// Load from the running app (same origin as the dev server), e.g. in the console or via playwright-cli eval:
//   const amp = await import("/tests/manual/audio-performance/bench/amplitude.js")
//   await amp.soundLevels("DUBSTEP_BASS_WOBBLE_")     // peak/RMS of every sound with that prefix
//   await amp.mixSweep({ sounds: ["DUBSTEP_BASS_WOBBLE_001"], counts: [1, 2, 4, 8] })
// mixSweep renders each mix twice: "live" = the real-time playback graph (no limiter), and "export" =
// renderBuffer, which adds the DynamicsCompressor limiter that only exports get (src/audio/common.ts).
import * as runner from "/src/app/runner.ts"
import * as renderer from "/src/audio/renderer.ts"
import * as audiolibrary from "/src/app/audiolibrary.ts"
import { playTrack } from "/src/audio/common.ts"
import { TempoMap } from "/src/app/tempo.ts"
import pitchshiftWorkletURL from "/lib/pitchshift/worklet.js?url"

const db = x => x > 0 ? +(20 * Math.log10(x)).toFixed(1) : -Infinity

// Level statistics over all channels of a buffer. Over-1 counts samples a hard clip at +/-1 would change.
export function stats(buffer) {
    let peak = 0, sumSq = 0, over = 0, errSq = 0, n = 0
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        const d = buffer.getChannelData(c)
        for (let i = 0; i < d.length; i++) {
            const x = d[i], a = Math.abs(x)
            if (a > peak) peak = a
            sumSq += x * x
            if (a > 1) { over++; errSq += (a - 1) ** 2 }
            n++
        }
    }
    return {
        peak: +peak.toFixed(3),
        peakDb: db(peak),
        rmsDb: db(Math.sqrt(sumSq / n)),
        overPct: +(100 * over / n).toFixed(2),
        // Energy removed by a hard clip, relative to the signal: how much distortion clipping adds.
        clipDistortionDb: errSq > 0 ? db(Math.sqrt(errSq / sumSq)) : null,
    }
}

export async function soundLevels(prefix) {
    const { sounds } = await audiolibrary.getStandardSounds()
    const names = sounds.map(s => s.name).filter(n => n.startsWith(prefix)).sort()
    const rows = []
    for (const name of names) {
        const { buffer } = await audiolibrary.getSound(name)
        rows.push({ name, seconds: +buffer.duration.toFixed(2), ...stats(buffer) })
    }
    return rows
}

// Random sample of the whole standard library, to see how common full-scale sounds are.
export async function librarySample(count = 120, seed = 1) {
    const { sounds } = await audiolibrary.getStandardSounds()
    let s = seed
    const rand = () => (s = (s * 16807) % 2147483647) / 2147483647
    const pool = sounds.map(x => x.name)
    const picked = []
    while (picked.length < count && pool.length) picked.push(pool.splice(Math.floor(rand() * pool.length), 1)[0])
    const rows = []
    for (const name of picked) {
        try {
            const { buffer } = await audiolibrary.getSound(name)
            const { peakDb, rmsDb } = stats(buffer)
            rows.push({ name, peakDb, rmsDb })
        } catch (e) { rows.push({ name, error: e.message }) }
    }
    return rows
}

// The real-time playback graph, rendered offline: same playTrack wiring as player.ts, no limiter, no fade.
export async function renderLive(dawData) {
    const tempoMap = new TempoMap(dawData)
    const duration = tempoMap.measureToTime(dawData.length + 1)
    const context = new OfflineAudioContext(2, Math.ceil(44100 * duration), 44100)
    await context.audioWorklet.addModule(pitchshiftWorkletURL)
    const out = new GainNode(context) // player.ts master volume, slider at its default 0 dB
    out.connect(context.destination)
    const mix = new GainNode(context)
    for (const [i, track] of dawData.tracks.entries()) {
        const graph = playTrack(context, i, track, out, tempoMap, 0, duration, 0, mix, [])
        if (i === 0) graph.output.gain.value = 0 // metronome track
    }
    return context.startRendering()
}

// One script per mix: track k plays sounds[k % sounds.length] for `measures` measures.
function script(sounds, count, measures, effects) {
    const lines = ["from earsketch import *", "setTempo(140)"]
    for (let k = 0; k < count; k++) {
        lines.push(`fitMedia(${sounds[k % sounds.length]}, ${k + 1}, 1, ${1 + measures})`)
        if (effects) lines.push(effects.replaceAll("$T", k + 1))
    }
    return lines.join("\n")
}

export async function mixSweep({ sounds, counts = [1, 2, 4, 8, 16], measures = 4, effects = null }) {
    const rows = []
    for (const count of counts) {
        const dawData = await runner.run("python", script(sounds, count, measures, effects))
        const live = stats(await renderLive(dawData))
        const exp = stats(await renderer.renderBuffer(dawData))
        rows.push({ count, live, export: exp })
    }
    return rows
}

// WAV (16-bit, hard-clipped like the export encoder) as base64, for listening to a mix.
export async function wavBase64(sounds, count, measures = 4, which = "live") {
    const dawData = await runner.run("python", script(sounds, count, measures))
    const buffer = which === "live" ? await renderLive(dawData) : await renderer.renderBuffer(dawData)
    const interleaved = new Float32Array(buffer.length * 2)
    const L = buffer.getChannelData(0), R = buffer.getChannelData(1)
    for (let i = 0; i < buffer.length; i++) { interleaved[2 * i] = L[i]; interleaved[2 * i + 1] = R[i] }
    const blob = renderer.encodeWAV(interleaved, 44100, 2)
    const bytes = new Uint8Array(await blob.arrayBuffer())
    let bin = ""
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(bin)
}

// Run a script and report live-path levels per measure, e.g. for scripts/amplitude_crash.py.
export async function scriptLevels(code, language = "python") {
    const dawData = await runner.run(language, code)
    const buffer = await renderLive(dawData)
    const tempoMap = new TempoMap(dawData)
    const rows = []
    for (let m = 1; m <= dawData.length; m++) {
        const a = Math.floor(tempoMap.measureToTime(m) * 44100), b = Math.floor(tempoMap.measureToTime(m + 1) * 44100)
        const slice = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, Math.min(b, buffer.length) - a), sampleRate: 44100 })
        for (let c = 0; c < 2; c++) slice.copyToChannel(buffer.getChannelData(c).subarray(a, b), c)
        rows.push({ measure: m, ...stats(slice) })
    }
    return rows
}
