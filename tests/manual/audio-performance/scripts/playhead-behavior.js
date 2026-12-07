// playwright-cli run-code: check everything that sets the play position, from the outside (the playhead on screen).
// Run makebeat_density.py with MEASURES=32 HITS=1 first (one clip per measure: clip k starts at measure k + 1), then:
//   playwright-cli -s=<session> --raw run-code --filename=tests/manual/audio-performance/scripts/playhead-behavior.js
// Returns [{ check, ok, detail }]. Tempo 120: one measure = 2 s.
async page => {
    const results = []
    const check = (name, ok, detail) => results.push({ check: name, ok: !!ok, detail })
    const wait = ms => page.waitForTimeout(ms)
    const button = name => page.getByRole("button", { name, exact: true })
    const isPlaying = () => button("Pause").isVisible().catch(() => false)
    const pause = async () => { if (await isPlaying()) { await button("Pause").click(); await wait(300) } }
    const play = async () => { if (!(await isPlaying())) await button("Play").click() }

    // Screen x of measure m, from the clips (left edge of clip m - 1 is measure m); playhead measure from its x.
    const geometry = () => page.evaluate(() => {
        const clips = [...document.querySelectorAll(".dawAudioClipContainer")]
        const a = clips[0].getBoundingClientRect().left, b = clips[1].getBoundingClientRect().left
        const marker = document.querySelector("div.daw-marker").getBoundingClientRect().left
        const c = document.getElementById("daw-container").getBoundingClientRect()
        return { x1: a, pxPerMeasure: b - a, marker, viewLeft: c.left, viewRight: c.right }
    })
    const position = async () => { const g = await geometry(); return 1 + (g.marker - g.x1) / g.pxPerMeasure }
    const xOf = async m => { const g = await geometry(); return g.x1 + (m - 1) * g.pxPerMeasure }
    const trackY = async () => { const r = await page.locator(".daw-track").last().boundingBox(); return r.y + r.height / 2 }
    const clickAt = async (m, settle = 400) => { const x = await xOf(m) + 3, y = await trackY(); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.up(); await wait(settle) }
    const near = (a, b, tol) => Math.abs(a - b) <= tol
    const f = x => +x.toFixed(2)

    await pause()
    // Zoom all the way out so every measure is on screen (clicks need visible targets, and nothing autoscrolls).
    for (let i = 0; i < 10; i++) { await page.locator("#horz-zoom-slider-container .zoom-out").click(); await wait(100) }
    const fits = await page.evaluate(() => { const c = document.getElementById("daw-container"); return c.scrollWidth <= c.clientWidth + 1 })
    check("setup: the whole song fits in the view", fits, fits)
    await page.getByTitle("Reset", { exact: true }).click(); await wait(400)
    let p = await position()
    check("reset while paused puts the playhead at measure 1", near(p, 1, 0.1), f(p))

    await play(); await wait(2200)
    p = await position()
    check("playing moves the playhead (~2.1 after 2.2 s)", p > 1.7 && p < 2.6, f(p))
    await pause(); const paused = await position(); await wait(1000); p = await position()
    check("pause holds the playhead", near(p, paused, 0.02), `${f(paused)} -> ${f(p)}`)

    await clickAt(9); p = await position()
    check("click-to-seek while paused moves the playhead to measure 9", near(p, 9, 0.1), f(p))
    await play(); await wait(1100); p = await position(); await pause()
    check("playing after the seek starts from measure 9 (~9.5 after 1.1 s)", p > 9.25 && p < 9.9, f(p))

    await play(); await wait(600)
    await clickAt(20, 50)
    const sched = await page.locator(".daw-sched-marker").count() // shown until the next bar starts
    await wait(3150); p = await position(); await pause()
    check("click-to-seek while playing shows the pending marker, then plays from 20", sched === 1 && p > 20 && p < 21.5, `pending marker ${sched}, position ${f(p)}`)

    const slider = page.locator('[role=slider][aria-label^="Navigate measures"]')
    await slider.focus()
    for (let i = 0; i < 40; i++) await page.keyboard.press("ArrowLeft")
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Enter"); await wait(400); p = await position()
    check("measure line: arrows + Enter while paused seeks to measure 5", near(p, 5, 0.1), f(p))

    // Loop selection by dragging from 12 to 16 while paused: the playhead jumps to the loop start.
    let y = await trackY()
    await page.mouse.move(await xOf(12) + 3, y); await page.mouse.down()
    for (let m = 13; m <= 16; m++) { await page.mouse.move(await xOf(m) + 3, y); await wait(50) }
    await page.mouse.up(); await wait(400); p = await position()
    check("loop drag while paused puts the playhead at the loop start (12)", near(p, 12, 0.1), f(p))
    await play(); await wait(1500); p = await position(); await pause()
    check("playing inside the loop stays in 12-17", p >= 12 && p <= 17, f(p))
    await clickAt(3); p = await position() // a click without a drag clears the selection and seeks
    check("click without drag clears the loop and seeks to 3", near(p, 3, 0.1), f(p))
    const loopSwitch = page.getByRole("switch", { name: "Loop Project" })
    if (await loopSwitch.getAttribute("aria-checked") === "true") await loopSwitch.click() // the drag turned looping on
    check("setup: project loop off", await loopSwitch.getAttribute("aria-checked") === "false", await loopSwitch.getAttribute("aria-checked"))

    // Play at the end: before audio-perf-daw-playhead-ref it reset the state but played from the stale position, which
    // played nothing on a fresh page (loop off). After the loop steps above, the old code restarted too, so this check
    // only tells the builds apart on a fresh page.
    await clickAt(33); p = await position()
    check("seek to the end (measure 33)", near(p, 33, 0.15), f(p))
    await play(); await wait(1200); p = await position(); const playingAfterEnd = await isPlaying(); await pause()
    check("Play at the end restarts from measure 1", playingAfterEnd && p > 1.3 && p < 2, `playing ${playingAfterEnd}, position ${f(p)}`)

    // Zoom while playing: the playhead stays where the audio is.
    await clickAt(5)
    await play(); const t0 = Date.now(); await wait(500)
    for (let i = 0; i < 3; i++) { await page.locator("#horz-zoom-slider-container .zoom-in").click(); await wait(250) }
    p = await position(); const expected = 5 + (Date.now() - t0) / 2000
    check("zoom while playing keeps the playhead on the audio position", near(p, expected, 0.35), `${f(p)} vs ~${f(expected)}`)
    await pause()

    // Autoscroll: zoom in further, play from measure 8 past the middle of the view; the view must follow the playhead.
    for (let i = 0; i < 12; i++) { await page.locator("#horz-zoom-slider-container .zoom-in").click(); await wait(150) }
    await page.getByTitle("Reset", { exact: true }).click(); await wait(400)
    await clickAt(8)
    const s0 = await page.evaluate(() => document.getElementById("daw-container").scrollLeft)
    await play(); await wait(4000)
    const g = await geometry()
    const sync = await page.evaluate(() => {
        const c = document.getElementById("daw-container"), x = document.getElementById("daw-x-scroll")
        return { container: c.scrollLeft / (c.scrollWidth - c.clientWidth), bar: x.scrollLeft / (x.scrollWidth - x.clientWidth), scrollLeft: c.scrollLeft }
    })
    await pause()
    check("autoscroll follows playback (view scrolled, playhead inside it)", sync.scrollLeft > s0 + 50 && g.marker > g.viewLeft && g.marker < g.viewRight,
        `scrollLeft ${Math.round(s0)} -> ${Math.round(sync.scrollLeft)}, playhead x ${Math.round(g.marker)} in ${Math.round(g.viewLeft)}-${Math.round(g.viewRight)}`)
    check("container scroll matches the scrollbar", near(sync.container, sync.bar, 0.01), `${sync.container.toFixed(3)} vs ${sync.bar.toFixed(3)}`)

    // Zoom back out for the next run.
    for (let i = 0; i < 20; i++) { await page.locator("#horz-zoom-slider-container .zoom-out").click(); await wait(100) }
    return results
}
