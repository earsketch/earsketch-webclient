// Live-change scenarios while looping (plan-loop-graph.md), run in the app page by `es_scenario` in pw.sh.
// Plays the same synthetic project as loop_check.js (steady 440 Hz sine, VOLUME ramp -40 -> 0 dB over 4 measures
// at 120 BPM, plus a REVERB) with Loop on, and performs timed actions through the app's player module:
//   [seconds, "loop", { selection: true, start: 2, end: 4 }]   change the loop (merged into the current loop)
//   [seconds, "seek", measure]                                 setPosition
//   [seconds, "rerun"]                                         setDAWData with the same project (like Run)
//   [seconds, "mute", [trackIndexes]]                          setMutedTracks
// Prints one line per sample: seconds, output dB, play position, running ConstantSourceNodes and
// AudioBufferSourceNodes. Look for gaps (-inf), doubling (a ~+6 dB jump), and the position landing where expected.
// On a branch without the leak fix, each handover (selection change, seek, re-run) leaves one leaked graph,
// so the running ConstantSourceNode count steps up then; it should not change at loop passes.
async ({ actions = [], seconds = 20, step = 100 } = {}) => {
    const player = await import("/src/audio/player.ts")
    const context = (await import("/src/audio/context.ts")).default
    const es = window.__es
    const sr = context.sampleRate, length = 8 * sr
    const audio = new AudioBuffer({ length, sampleRate: sr, numberOfChannels: 1 })
    const s = audio.getChannelData(0)
    for (let i = 0; i < length; i++) s[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
    const point = (measure, value, shape = "square") => ({ measure, value, shape, sourceLines: [] })
    const clip = { filekey: "SINE", loopChild: false, measure: 1, start: 1, end: 5, audio, sourceAudio: audio, silence: 0, track: 1, loop: false, scale: 1, sourceLines: [] }
    const data = { length: 4, transformedClips: {}, tracks: [
        { clips: [], effects: { TEMPO: { TEMPO: [point(1, 120)] } } },
        { clips: [clip], effects: { VOLUME: { GAIN: [point(1, -40, "linear"), point(5, 0)] }, REVERB: { MIX: [point(1, 0.3)] } } },
    ] }
    player.pause()
    player.setDAWData(data, [], {})
    let loop = { on: true, selection: false, start: 1, end: 5 }
    player.setLoop(loop)
    player.play(1)
    const t0 = context.currentTime
    const out = []
    const stop = performance.now() + seconds * 1000
    const pending = [...actions]
    while (performance.now() < stop) {
        await new Promise(r => setTimeout(r, step))
        const t = context.currentTime - t0
        while (pending.length && pending[0][0] <= t) {
            const [, what, arg] = pending.shift()
            if (what === "loop") { loop = { ...loop, ...arg }; player.setLoop(loop) }
            if (what === "seek") player.setPosition(arg)
            if (what === "rerun") player.setDAWData(data, [], {})
            if (what === "mute") player.setMutedTracks(arg)
            out.push(`  [${t.toFixed(2)}] ${what} ${JSON.stringify(arg ?? "")}`)
        }
        const p = es.probe()
        out.push(`${t.toFixed(2)} ${p.rms > 0 ? (20 * Math.log10(p.rms)).toFixed(1) : "-inf"} pos=${player.getPosition().toFixed(2)} csn=${p.running.ConstantSourceNode ?? 0} absn=${p.running.AudioBufferSourceNode ?? 0}`)
    }
    player.pause()
    await new Promise(r => setTimeout(r, 300))
    const p = es.probe()
    out.push(`after pause: csn=${p.running.ConstantSourceNode ?? 0} absn=${p.running.AudioBufferSourceNode ?? 0}`)
    return out.join("\n")
}
