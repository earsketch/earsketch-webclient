// playwright-cli run-code: play the song that's already run in the DAW and report what playback looks and sounds like.
// Set options first (all optional), then run:
//   playwright-cli -s=<session> --raw eval "window.__probeOpts = { seconds: 5, throttle: 10, blockMain: false }"
//   playwright-cli -s=<session> --raw run-code --filename=tests/manual/audio-performance/scripts/playback-probe.js
// Needs instrument.js (pw.sh's es_open) for window.__es.ctx.
//
// Reports:
// - audio: underruns from AudioContext.playbackStats over the window (the audio thread missing its deadline)
// - audioClock: how smoothly context.currentTime advanced per animation frame (it jumps when the audio thread stalls)
// - playhead: how often the playhead element actually moved on screen, and the longest gap between moves
// - frames: animation-frame gaps (main-thread jank), and long tasks
// throttle: CPU slowdown via CDP (main thread only; the audio thread isn't throttled).
// blockMain: spin the main thread for the window, so nothing on it (DAW, React, timers) runs; only the audio numbers
// are measured then. A control: if underruns don't change, the main thread isn't causing them.
async page => {
    const opts = { seconds: 5, throttle: 1, blockMain: false, ...(await page.evaluate(() => window.__probeOpts ?? {})) }
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: opts.throttle })
    const stats = () => page.evaluate(() => {
        const c = window.__es.ctx, s = c.playbackStats
        return { t: performance.now(), events: s?.underrunEvents ?? null, dur: s?.underrunDuration ?? null, total: s?.totalDuration ?? null,
            baseLatency: c.baseLatency, outputLatency: c.outputLatency, sampleRate: c.sampleRate }
    })
    try {
        const pause = page.getByRole("button", { name: "Pause", exact: true })
        if (await pause.isVisible().catch(() => false)) { await pause.click(); await page.waitForTimeout(500) } // left playing by an earlier run
        await page.getByRole("button", { name: "Play", exact: true }).click()
        await page.waitForTimeout(1000) // past the scheduling burst at Play

        // In-page sampler: one record per animation frame.
        if (!opts.blockMain) {
            await page.evaluate(seconds => {
                const ctx = window.__es.ctx, marker = () => document.querySelector("div.daw-marker")
                const rec = window.__probeRec = { frames: [], longTasks: [] }
                const obs = new PerformanceObserver(l => { for (const e of l.getEntries()) rec.longTasks.push(e.duration) })
                obs.observe({ type: "longtask" })
                const end = performance.now() + seconds * 1000
                const tick = () => {
                    rec.frames.push([performance.now(), ctx.currentTime, marker()?.style.left ?? null])
                    if (performance.now() < end) requestAnimationFrame(tick); else { obs.disconnect(); rec.done = true }
                }
                requestAnimationFrame(tick)
            }, opts.seconds)
        }
        const s0 = await stats()
        if (opts.blockMain) {
            // Spin the main thread for the whole window: no React, no DAW, no playhead timer, no paint. The audio
            // thread runs on its own, so its underruns here are its own. (Hiding the page doesn't idle the main thread
            // under Playwright, which launches Chrome with background throttling off.)
            await page.evaluate(ms => { const end = performance.now() + ms; while (performance.now() < end) { /* spin */ } }, opts.seconds * 1000)
        } else {
            await page.waitForFunction(() => window.__probeRec?.done, null, { timeout: opts.seconds * 1000 * opts.throttle + 30000, polling: 250 })
        }
        const s1 = await stats()
        const rec = opts.blockMain ? null : await page.evaluate(() => window.__probeRec)
        await page.getByRole("button", { name: "Pause", exact: true }).click()

        const wallS = (s1.t - s0.t) / 1000
        const out = {
            opts,
            clips: await page.evaluate(() => document.querySelectorAll(".dawAudioClipContainer").length),
            audio: {
                underrunEvents: s1.events === null ? null : s1.events - s0.events,
                underrunMs: s1.dur === null ? null : Math.round((s1.dur - s0.dur) * 1000),
                underrunPct: s1.dur === null ? null : +(100 * (s1.dur - s0.dur) / wallS).toFixed(1),
                baseLatencyMs: +(s1.baseLatency * 1000).toFixed(1), outputLatencyMs: +(s1.outputLatency * 1000).toFixed(1), sampleRate: s1.sampleRate,
            },
        }
        if (rec) {
            const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) }
            const fr = rec.frames, gaps = [], clockErr = [], moves = []
            let lastLeft = fr[0]?.[2], lastMove = fr[0]?.[0]
            for (let i = 1; i < fr.length; i++) {
                const dt = fr[i][0] - fr[i - 1][0], da = (fr[i][1] - fr[i - 1][1]) * 1000
                gaps.push(dt)
                clockErr.push(Math.abs(da - dt)) // audio clock vs wall clock over one frame
                if (fr[i][2] !== lastLeft) { moves.push(fr[i][0] - lastMove); lastMove = fr[i][0]; lastLeft = fr[i][2] }
            }
            out.frames = { count: fr.length, fps: +(fr.length / opts.seconds).toFixed(1), gapP50: q(gaps, 0.5), gapP95: q(gaps, 0.95), gapMax: q(gaps, 1) }
            out.audioClock = { errP50Ms: q(clockErr, 0.5), errP95Ms: q(clockErr, 0.95), errMaxMs: q(clockErr, 1) }
            out.playhead = { moves: moves.length, movesPerSec: +(moves.length / opts.seconds).toFixed(1), gapP50: q(moves, 0.5), gapP95: q(moves, 0.95), gapMax: q(moves, 1) }
            out.longTasks = { count: rec.longTasks.length, totalMs: Math.round(rec.longTasks.reduce((a, b) => a + b, 0)), maxMs: Math.round(Math.max(0, ...rec.longTasks)) }
        }
        return out
    } finally {
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 })
        await cdp.detach()
    }
}
