// playwright-cli run-code: audio underruns (AudioContext.playbackStats, Chrome) at idle and over 8 s of playback.
async page => {
  const read = () => page.evaluate(async () => {
    const ctx = (await import("/src/audio/context.ts")).default
    const s = ctx.playbackStats
    return s ? { t: performance.now(), underrunEvents: s.underrunEvents, underrunDuration: s.underrunDuration, state: ctx.state, latency: s.averageLatency } : { t: performance.now(), unsupported: true, state: ctx.state }
  })
  const out = {}
  const idle0 = await read(); await page.waitForTimeout(4000); const idle1 = await read()
  out.idle = { seconds: (idle1.t - idle0.t) / 1000, underrunS: idle1.underrunDuration - idle0.underrunDuration, raw: idle1 }
  await page.getByRole("button", { name: "Play", exact: true }).click()
  await page.waitForTimeout(1000)
  const p0 = await read(); await page.waitForTimeout(8000); const p1 = await read()
  out.playing = { seconds: (p1.t - p0.t) / 1000, underrunS: p1.underrunDuration - p0.underrunDuration, underrunEvents: p1.underrunEvents - p0.underrunEvents, state: p1.state }
  out.playing.underrunPct = Math.round(100 * out.playing.underrunS / out.playing.seconds)
  await page.getByRole("button", { name: "Pause", exact: true }).click()
  return out
}
