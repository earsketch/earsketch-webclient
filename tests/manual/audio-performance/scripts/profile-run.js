// CPU-profile one click of Run (until the Run button is enabled again) via CDP and attribute time to
// categories by call stack. Usage: playwright-cli -s=<session> run-code --filename=<this file>
// Each sample is counted once per category it falls in (inclusive time), so categories can nest:
// "fixClips" includes "slice", "stretch", and "envelope".
async page => {
    const categories = {
        skulpt: f => /skulpt/i.test(f.url),
        passthrough: f => f.url.includes("/src/api/"),
        postRun: f => f.functionName === "postRun",
        loadBuffers: f => /^loadBuffers/.test(f.functionName),
        fixClips: f => f.functionName === "fixClips",
        slice: f => f.functionName === "sliceAudioBuffer",
        stretch: f => /^timestretch/.test(f.functionName),
        kali: f => /kali/i.test(f.url),
        tempoMap: f => f.url.includes("/src/app/tempo"),
        envelope: f => f.functionName === "applyEnvelope",
        dawRender: f => f.url.includes("/src/daw/"),
        react: f => /react-dom|chunk-.*\.js/.test(f.url) && !f.url.includes("/src/"),
        gc: f => f.functionName === "(garbage collector)",
    }

    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Profiler.enable")
    await cdp.send("Profiler.setSamplingInterval", { interval: 100 }) // microseconds
    await cdp.send("Profiler.start")
    const t0 = Date.now()
    await page.locator("button#run-button").click()
    await page.waitForTimeout(300)
    await page.locator("button#run-button:not([disabled])").waitFor({ timeout: 120000 })
    await page.waitForTimeout(500) // let the DAW render settle
    const wallMs = Date.now() - t0
    const { profile } = await cdp.send("Profiler.stop")
    await cdp.detach()

    const byId = new Map(profile.nodes.map(n => [n.id, n]))
    const parent = new Map()
    for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id)

    const totals = Object.fromEntries(Object.keys(categories).map(k => [k, 0]))
    let busy = 0
    profile.samples.forEach((id, i) => {
        const dt = (profile.timeDeltas[i + 1] ?? 0) / 1000 // ms attributed to this sample
        if (byId.get(id).callFrame.functionName === "(idle)") return
        busy += dt
        const hit = new Set()
        for (let cur = id; cur !== undefined; cur = parent.get(cur)) {
            const f = byId.get(cur).callFrame
            for (const [k, test] of Object.entries(categories)) if (test(f)) hit.add(k)
        }
        for (const k of hit) totals[k] += dt
    })
    const round = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]))
    return JSON.stringify({ wallMs, busyMs: Math.round(busy), ...round(totals) })
}
