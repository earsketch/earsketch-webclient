// Loop-point check for the player (plan-loop-graph.md), run in the app page by `es_loopcheck` in pw.sh.
// Plays a synthetic project through the app's own player module: one track with a steady 440 Hz sine over
// 4 measures at 120 BPM (8 s), with a VOLUME ramp from -40 dB to 0 dB over the whole project. Loop is on,
// optionally with a selection. The output level is sampled every STEP ms.
// Expected: within each pass the level follows the ramp, and at each loop point it drops straight back to the
// pass's starting level. A gap shows as -inf, a doubled pass as a jump of about +6 dB.
// Expected level in dBFS (no reverb, master volume at 0 dB): 20*log10(0.5 * gain / sqrt(2)), where gain ramps
// linearly in amplitude from 0.01 at measure 1 to 1.0 at measure 5.
async ({ seconds = 20, step = 100, selection = null } = {}) => {
    const player = await import("/src/audio/player.ts")
    const context = (await import("/src/audio/context.ts")).default
    const es = window.__es
    const sr = context.sampleRate
    const length = 8 * sr
    const audio = new AudioBuffer({ length, sampleRate: sr, numberOfChannels: 1 })
    const samples = audio.getChannelData(0)
    for (let i = 0; i < length; i++) samples[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sr)
    const point = (measure, value, shape = "square") => ({ measure, value, shape, sourceLines: [] })
    const clip = { filekey: "SINE", loopChild: false, measure: 1, start: 1, end: 5, audio, sourceAudio: audio,
        silence: 0, track: 1, loop: false, scale: 1, sourceLines: [] }
    const data = {
        length: 4,
        transformedClips: {},
        tracks: [
            { clips: [], effects: { TEMPO: { TEMPO: [point(1, 120)] } } },
            { clips: [clip], effects: { VOLUME: { GAIN: [point(1, -40, "linear"), point(5, 0)] } } },
        ],
    }
    player.pause()
    player.setDAWData(data, [], {})
    const [start, end] = selection ?? [1, 5]
    player.setLoop({ on: true, selection: !!selection, start, end })
    player.play(start)
    const t0 = context.currentTime
    const out = []
    const stop = performance.now() + seconds * 1000
    while (performance.now() < stop) {
        await new Promise(resolve => setTimeout(resolve, step))
        const { rms } = es.probe()
        out.push([+(context.currentTime - t0).toFixed(2), rms > 0 ? +(20 * Math.log10(rms)).toFixed(1) : null])
    }
    player.pause()
    return JSON.stringify(out)
}
