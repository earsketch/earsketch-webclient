// playwright-cli run-code: paints at idle with clip canvases, labels or whole clips hidden (run after Run).
async page => {
  const cdp = await page.context().newCDPSession(page)
  const paints = async () => {
    const events = []
    cdp.on("Tracing.dataCollected", e => events.push(...e.value))
    const done = new Promise(r => cdp.once("Tracing.tracingComplete", r))
    await cdp.send("Tracing.start", { categories: "devtools.timeline", transferMode: "ReportEvents" })
    await page.waitForTimeout(2000)
    await cdp.send("Tracing.end"); await done
    cdp.removeAllListeners("Tracing.dataCollected")
    const main = events.find(e => e.name === "thread_name" && e.args?.name === "CrRendererMain")
    const p = events.filter(e => e.ph === "X" && e.name === "Paint" && (!main || (e.pid === main.pid && e.tid === main.tid)))
    return `${p.length} paints in 2 s, ${Math.round(p.reduce((a, e) => a + e.dur, 0) / 1000)} ms`
  }
  const style = css => page.evaluate(css => { let s = document.getElementById("ab-style"); if (!s) { s = document.createElement("style"); s.id = "ab-style"; document.head.append(s) } s.textContent = css }, css)
  const out = {}
  await style(""); out.asIs = await paints()
  await style(".clipWrapper canvas { display: none }"); out.canvasesHidden = await paints()
  await style(".clipName { display: none }"); out.labelsHidden = await paints()
  await style(".dawAudioClipContainer { display: none }"); out.clipsHidden = await paints()
  await style(""); out.restored = await paints()
  out.focused = await page.evaluate(() => document.activeElement?.className?.toString().slice(0, 60))
  return out
}
