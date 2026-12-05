// playwright-cli run-code: main-thread load of the DAW with a big script open (visual_load.py).
// Run on a page with the script open in the editor, before pressing Run. Returns one row per phase.
async page => {
  const out = []
  await page.evaluate(() => {
    window.__lt = []
    new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lt.push([e.startTime, e.duration]) }).observe({ type: "longtask" })
    window.__frames = []
    const tick = t => { window.__frames.push(t); requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  })
  const now = () => page.evaluate(() => performance.now())
  const stats = (label, t0, t1) => page.evaluate(([label, a, b]) => {
    const lt = window.__lt.filter(([s]) => s >= a && s < b)
    const fr = window.__frames.filter(t => t >= a && t < b)
    const gaps = fr.slice(1).map((t, i) => t - fr[i])
    return { label, seconds: +((b - a) / 1000).toFixed(1), longTasks: lt.length,
      longTaskMs: Math.round(lt.reduce((x, [, d]) => x + d, 0)), busyPct: Math.round(100 * lt.reduce((x, [, d]) => x + d, 0) / (b - a)),
      maxTaskMs: Math.round(Math.max(0, ...lt.map(([, d]) => d))), fps: +(fr.length / ((b - a) / 1000)).toFixed(1),
      worstFrameGapMs: Math.round(Math.max(0, ...gaps)) }
  }, [label, t0, t1])

  // 1. Run until the DAW shows the clips.
  let t0 = await now()
  await page.getByRole("button", { name: "Run", exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll(".dawAudioClipContainer").length > 20000, null, { timeout: 120000, polling: 200 })
  await page.waitForTimeout(1000)
  out.push(await stats("run (click Run until clips drawn, +1 s)", t0, await now()))
  out.push(await page.evaluate(() => ({ label: "DOM", clipButtons: document.querySelectorAll(".dawAudioClipContainer").length,
    canvases: document.querySelectorAll("canvas").length, elements: document.getElementsByTagName("*").length })))

  // 2. Idle.
  t0 = await now(); await page.waitForTimeout(5000)
  out.push(await stats("idle 5 s", t0, await now()))

  // 3. Move the editor cursor between lines (each line change is a Redux dispatch every Clip subscribes to).
  await page.locator(".cm-content").click()
  await page.keyboard.press("Control+Home")
  await page.waitForTimeout(1000)
  t0 = await now()
  for (let i = 0; i < 10; i++) { await page.keyboard.press(i % 2 ? "ArrowUp" : "ArrowDown"); await page.waitForTimeout(300) }
  await page.waitForTimeout(1000)
  out.push(await stats("editor: 10 cursor line changes, 300 ms apart", t0, await now()))

  // 4. Play 10 s.
  t0 = await now()
  await page.getByRole("button", { name: "Play", exact: true }).click()
  await page.waitForTimeout(10000)
  out.push(await stats("playing 10 s (incl. Play click)", t0, await now()))
  const t1 = await now()
  await page.getByRole("button", { name: "Pause", exact: true }).click().catch(() => page.getByRole("button", { name: "Play" }).click())
  await page.waitForTimeout(3000)
  out.push(await stats("after pause 3 s", t1, await now()))
  return out
}
