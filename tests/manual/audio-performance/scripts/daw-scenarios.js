// playwright-cli run-code: measure the DAW interactions from plan-daw-redraw.md for the script open in the editor.
// Open the script first (logged in, tour closed), then:
//   playwright-cli -s=<session> --raw run-code --filename=tests/manual/audio-performance/scripts/daw-scenarios.js
// Each scenario records a Chrome trace (main-thread busy time, longest task, frames, style/layout/paint/layerize)
// and a CPU profile (time inside DAW components and known hot spots). Best on a production build that isn't
// minified, so component names survive (see daw-measurements.md).
async page => {
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Profiler.enable")
    await cdp.send("Profiler.setSamplingInterval", { interval: 250 })

    // Functions whose inclusive time we report (component bodies include their t() calls).
    // The DAW's Clip is bundled as "Clip$1" (the sound browser also has a Clip); report both as DAWClip.
    const ALIASES = { Clip$1: "DAWClip", Clip: "DAWClip" }
    const INCLUSIVE = ["DAWClip", "Track", "MixTrack", "Automation", "EffectParameter", "Timeline", "Measureline", "DAW", "Header",
        "fixedT", "axis", "drawWaveform", "updatePlayArrows", "updatePlayPositionAndScroll", "prepareWaveforms", "setDAWData",
        "renderRootSync", "renderRootConcurrent", "commitRoot", "postRun"]

    const summarizeProfile = profile => {
        const byId = new Map(profile.nodes.map(n => [n.id, n]))
        const parent = new Map()
        for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
        const incl = Object.fromEntries(INCLUSIVE.map(k => [k, 0]))
        let js = 0, native = 0, gc = 0, idle = 0
        profile.samples.forEach((id, i) => {
            const dt = profile.timeDeltas[i] ?? 0
            const leaf = byId.get(id).callFrame.functionName
            if (leaf === "(idle)") { idle += dt; return }
            if (leaf === "(program)") { native += dt; return }
            if (leaf === "(garbage collector)") { gc += dt; return }
            js += dt
            const seen = new Set()
            for (let n = id; n !== undefined; n = parent.get(n)) {
                const raw = byId.get(n).callFrame.functionName
                const name = ALIASES[raw] ?? raw
                if (name in incl && !seen.has(name)) { seen.add(name); incl[name] += dt }
            }
        })
        const ms = us => Math.round(us / 1000)
        return { jsMs: ms(js), nativeMs: ms(native), gcMs: ms(gc), inclusiveMs: Object.fromEntries(Object.entries(incl).filter(([, v]) => v > 0).map(([k, v]) => [k, ms(v)])) }
    }

    const summarizeTrace = events => {
        const threads = events.filter(e => e.name === "thread_name" && e.args?.name === "CrRendererMain")
        const count = new Map()
        for (const e of events) if (e.ph === "X") count.set(`${e.pid}:${e.tid}`, (count.get(`${e.pid}:${e.tid}`) ?? 0) + 1)
        const main = threads.sort((a, b) => (count.get(`${b.pid}:${b.tid}`) ?? 0) - (count.get(`${a.pid}:${a.tid}`) ?? 0))[0]
        const mine = events.filter(e => e.ph === "X" && main && e.pid === main.pid && e.tid === main.tid)
        // Main-thread busy time: union of top-level tasks.
        const tasks = mine.filter(e => (e.cat ?? "").includes("toplevel")).map(e => [e.ts, e.ts + (e.dur ?? 0)]).sort((a, b) => a[0] - b[0])
        let busy = 0, end = -Infinity, longest = 0
        for (const [s, f] of tasks) {
            longest = Math.max(longest, f - s)
            if (f <= end) continue
            busy += f - Math.max(s, end); end = f
        }
        const sum = name => mine.filter(e => e.name === name).reduce((a, e) => a + (e.dur ?? 0), 0)
        const commits = mine.filter(e => e.name === "Commit").map(e => e.ts).sort((a, b) => a - b)
        const ms = us => Math.round(us / 1000)
        return {
            busyMs: ms(busy), longestTaskMs: ms(longest), frames: commits.length,
            styleMs: ms(sum("UpdateLayoutTree")), layoutMs: ms(sum("Layout")), prePaintMs: ms(sum("PrePaint")),
            paintMs: ms(sum("Paint")), layerizeMs: ms(sum("Layerize")),
        }
    }

    const measure = async (label, action) => {
        const events = []
        const onData = e => events.push(...e.value)
        cdp.on("Tracing.dataCollected", onData)
        const done = new Promise(r => cdp.once("Tracing.tracingComplete", r))
        await cdp.send("Tracing.start", { categories: "toplevel,devtools.timeline,disabled-by-default-devtools.timeline", transferMode: "ReportEvents" })
        await cdp.send("Profiler.start")
        const t0 = Date.now()
        await action()
        const wallMs = Date.now() - t0
        const { profile } = await cdp.send("Profiler.stop")
        await cdp.send("Tracing.end")
        await done
        cdp.off("Tracing.dataCollected", onData)
        const trace = summarizeTrace(events)
        return { label, wallMs, busyPct: Math.round(100 * trace.busyMs / wallMs), ...trace, ...summarizeProfile(profile) }
    }

    const out = { scenarios: [] }
    const add = r => out.scenarios.push(r)
    const settle = ms => page.waitForTimeout(ms)
    const clipCount = () => page.evaluate(() => document.querySelectorAll(".dawAudioClipContainer").length)

    // 1. Run, until the DAW has drawn the clips and is quiet.
    await page.evaluate(() => performance.clearMeasures())
    add(await measure("run", async () => {
        await page.getByRole("button", { name: "Run", exact: true }).click()
        await page.waitForFunction(() => performance.getEntriesByName("es:postRun").length > 0, null, { timeout: 180000, polling: 250 })
        let prev = -1
        for (;;) { const n = await clipCount(); if (n === prev && n > 0) break; prev = n; await settle(500) }
        await settle(1500)
    }))
    out.runMeasures = await page.evaluate(() => Object.fromEntries(performance.getEntriesByType("measure").filter(m => m.name.startsWith("es:")).map(m => [m.name, Math.round(m.duration)])))
    out.dom = await page.evaluate(() => ({
        clips: document.querySelectorAll(".dawAudioClipContainer").length,
        canvases: document.querySelectorAll(".dawAudioClipContainer canvas").length,
        elements: document.getElementsByTagName("*").length,
        dawWidthPx: document.getElementById("daw-container")?.scrollWidth,
    }))

    // 2. Idle.
    add(await measure("idle 3 s", () => settle(3000)))

    // 3. Playback (play position re-render every 60 ms, play arrows).
    add(await measure("playing 5 s", async () => {
        await page.getByRole("button", { name: "Play", exact: true }).click()
        await settle(5000)
    }))
    await page.getByRole("button", { name: "Pause", exact: true }).click()
    await settle(1500)

    // 4. Editor cursor moving between lines (every Clip subscribes to the cursor line).
    await page.locator(".cm-content").click()
    await page.keyboard.press("Control+Home")
    await settle(1500)
    add(await measure("cursor: 5 line changes", async () => {
        for (let i = 0; i < 5; i++) { await page.keyboard.press(i % 2 ? "ArrowUp" : "ArrowDown"); await settle(400) }
        await settle(800)
    }))

    // 5. Mouse hover across the DAW (cursorPosition state on the root).
    const track = await page.locator(".daw-track").first().boundingBox()
    const dawBox = await page.locator("#daw-container").boundingBox()
    const y = track.y + track.height / 2
    const x0 = dawBox.x + 130, x1 = dawBox.x + dawBox.width - 30
    await page.mouse.move(x0, y)
    await settle(800)
    add(await measure("hover: sweep across the DAW, 40 moves", async () => {
        for (let i = 1; i <= 40; i++) { await page.mouse.move(x0 + (x1 - x0) * i / 40, y); await settle(50) }
        await settle(800)
    }))
    await page.mouse.move(dawBox.x + 5, dawBox.y - 20)
    await settle(800)

    // 6. Solo and mute (soloMute selector in every Clip).
    add(await measure("solo on/off, mute on/off", async () => {
        const solo = page.locator(".dawSoloButton").first(), mute = page.locator(".dawMuteButton").first()
        for (const b of [solo, solo, mute, mute]) { await b.click(); await settle(400) }
        await settle(800)
    }))

    // 7. Metronome (metronome selector in every Clip).
    add(await measure("metronome on/off", async () => {
        for (let i = 0; i < 2; i++) { await page.locator("#dawMetronomeButton").click(); await settle(400) }
        await settle(800)
    }))

    // 8. Zoom in, 3 steps (xScale changes: every Clip re-renders and redraws its canvas).
    add(await measure("zoom in, 3 steps", async () => {
        for (let i = 0; i < 3; i++) { await page.locator("#horz-zoom-slider-container .zoom-in").click(); await settle(500) }
        await settle(800)
    }))
    out.domAfterZoom = await page.evaluate(() => ({ dawWidthPx: document.getElementById("daw-container")?.scrollWidth }))

    // 9. Horizontal scroll (xScroll state on the root, set per scroll event).
    add(await measure("scroll right, 20 steps", async () => {
        for (let i = 1; i <= 20; i++) {
            await page.evaluate(i => { const s = document.getElementById("daw-x-scroll"); s.scrollLeft = (s.scrollWidth - s.clientWidth) * i / 40 }, i)
            await settle(60)
        }
        await settle(800)
    }))

    // 10. Drag a loop selection (local loop state on the root, per measure crossed).
    const t2 = await page.locator(".daw-track").first().boundingBox()
    const d2 = await page.locator("#daw-container").boundingBox()
    const ly = t2.y + t2.height / 2, lx0 = d2.x + 150, lx1 = d2.x + Math.min(d2.width - 40, 700)
    await page.mouse.move(lx0, ly)
    add(await measure("loop drag, 20 moves", async () => {
        await page.mouse.down()
        for (let i = 1; i <= 20; i++) { await page.mouse.move(lx0 + (lx1 - lx0) * i / 20, ly); await settle(50) }
        await page.mouse.up()
        await settle(800)
    }))
    return out
}
