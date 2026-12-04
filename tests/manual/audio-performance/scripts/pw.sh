#!/usr/bin/env bash
# Helpers for driving EarSketch in the playwright-cli session used for audio perf testing.
# Usage: source pw.sh; es_open; es_load path/to/script.py [KEY=VALUE ...]; es_run; es_play; es_probe
# Overrides like TRACKS=40 replace the matching top-level assignment in the script.
SESSION=${SESSION:-claude-earsketch}
# Works when sourced from bash or zsh (from the repo root).
if [ -n "${BASH_SOURCE[0]}" ]; then DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; else DIR="$PWD/tests/manual/audio-performance/scripts"; fi
pw() { playwright-cli -s="$SESSION" "$@"; }

# Open a headed browser with instrumentation injected and load the app.
es_open() {
    pw open --headed about:blank >/dev/null
    pw run-code "async page => { await page.context().addInitScript({ path: '$DIR/instrument.js' }) }" >/dev/null
    pw goto "${ES_URL:-http://localhost:8889/}" >/dev/null
}

# Replace the editor contents with a script file, applying KEY=VALUE overrides.
es_load() {
    local file=$1; shift
    local code
    code=$(cat "$file")
    for kv in "$@"; do
        local k=${kv%%=*} v=${kv#*=}
        code=$(printf '%s' "$code" | sed -E "s/^$k = .*/$k = $v/")
    done
    local json
    json=$(printf '%s' "$code" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(s)))')
    pw --raw eval "(() => { const v = document.querySelector('.cm-content').cmTile.view; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: $json } }); return v.state.doc.length })()"
}

# Click Run and wait until the run finishes (Run button enabled again).
es_run() {
    pw run-code "async page => {
        const t0 = Date.now()
        await page.locator('button#run-button').click()
        await page.waitForTimeout(300)
        await page.locator('button#run-button:not([disabled])').waitFor({ timeout: 120000 })
        return Date.now() - t0
    }" | sed -n 's/^### Result//;/^[0-9]/p'
}

es_play() { pw click "button[title='Play']" >/dev/null; }
es_pause() { pw click "button[title='Pause']" >/dev/null; }
es_loop_on() {
    pw run-code "async page => {
        const b = page.getByRole('switch', { name: 'Loop Project' })
        if (await b.getAttribute('aria-checked') !== 'true') await b.click()
        return await b.getAttribute('aria-checked')
    }" | tail -1
}

# Print a one-line JSON probe of the audio state.
es_probe() { pw --raw eval "JSON.stringify(window.__es.probe())"; }

# Reload the app (fresh AudioContext, no leaked graphs) and dismiss the tour if shown.
es_reload() {
    pw goto "${ES_URL:-http://localhost:8889/}" >/dev/null
    pw run-code "async page => {
        await page.locator('.cm-content').waitFor()
        const close = page.getByRole('button', { name: 'Close tour' })
        if (await close.isVisible().catch(() => false)) await close.click()
    }" >/dev/null
}

# Underrun rate and render-quantum stats over N seconds (default 5) of whatever is currently playing.
es_rate() {
    pw --raw eval "(async () => {
        const c = window.__es.ctx
        const s0 = c.playbackStats, u0 = s0.underrunEvents, d0 = s0.underrunDuration, p = performance.now()
        await new Promise(r => setTimeout(r, ${1:-5} * 1000))
        const sec = (performance.now() - p) / 1000, s = c.playbackStats
        return JSON.stringify({ underrunsPerSec: +((s.underrunEvents - u0) / sec).toFixed(1),
            underrunFraction: +((s.underrunDuration - d0) / sec).toFixed(3),
            runningCSN: window.__es.sourcesRunning.ConstantSourceNode || 0 })
    })()"
}

# Fresh single-play measurement: es_measure KEY=VALUE ... (overrides for stress.py)
es_measure() {
    es_reload
    es_load "$DIR/stress.py" "$@" >/dev/null
    es_run >/dev/null
    es_play
    sleep 2
    es_rate 5
    es_pause
}

# Offline render timing through the app's own modules (served by Vite):
# es_offline KEY=VALUE ... -> {renderMs, audioSec, xRealtime} for stress.py with overrides.
# Run after es_reload so leaked real-time graphs don't compete for CPU.
es_offline() {
    local code
    code=$(cat "$DIR/stress.py")
    for kv in "$@"; do
        local k=${kv%%=*} v=${kv#*=}
        code=$(printf '%s' "$code" | sed -E "s/^$k = .*/$k = $v/")
    done
    local json
    json=$(printf '%s' "$code" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(s)))')
    pw --raw eval "(async () => {
        const runner = await import('/src/app/runner.ts')
        const renderer = await import('/src/audio/renderer.ts')
        const result = await runner.run('python', $json)
        const t0 = performance.now()
        const buf = await renderer.renderBuffer(result)
        const renderMs = performance.now() - t0
        return JSON.stringify({ renderMs: Math.round(renderMs), audioSec: +buf.duration.toFixed(2),
            xRealtime: +(buf.duration / (renderMs / 1000)).toFixed(1) })
    })()"
}

# Force a full garbage collection via CDP so FinalizationRegistry-based live counts are accurate.
es_gc() {
    pw run-code "async page => {
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('HeapProfiler.collectGarbage')
        await page.waitForTimeout(500)
        await cdp.send('HeapProfiler.collectGarbage')
        await cdp.detach()
    }" >/dev/null
}

# Create a new script via the UI: es_newscript name (without extension; uses current language).
es_newscript() {
    pw run-code "async page => {
        await page.getByRole('button', { name: 'New script' }).click()
        await page.getByRole('textbox', { name: 'Script Name' }).fill('$1')
        await page.getByRole('button', { name: 'CREATE' }).click()
        await page.getByRole('tab', { name: '$1.py' }).waitFor()
    }" >/dev/null
}

# Save the active script with Ctrl+S.
es_save() { pw click .cm-content >/dev/null; pw press Control+s >/dev/null; }

# Long tasks summary since a performance.now() timestamp.
es_now() { pw --raw eval "performance.now()"; }
es_longtasks() { pw --raw eval "JSON.stringify(window.__es.longTasksSince($1))"; }

# Output level trace: es_trace SECONDS [STEP_MS] -> one line per step, "seconds dB" of the output RMS,
# starting now.
es_trace() {
    pw --raw eval "(async () => {
        const es = window.__es, c = es.ctx, step = ${2:-100}, out = []
        const end = performance.now() + ${1:-10} * 1000, t0 = c.currentTime
        while (performance.now() < end) {
            const p = es.probe()
            out.push((c.currentTime - t0).toFixed(2) + ' ' + (p.rms > 0 ? (20 * Math.log10(p.rms)).toFixed(1) : '-inf'))
            await new Promise(r => setTimeout(r, step))
        }
        return out.join('\\n')
    })()"
}

# Loop-point level trace through the app's player (see loop_check.js):
# es_loopcheck '{ seconds: 20, step: 100, selection: [2, 4] }' -> JSON [[seconds, dB], ...]
es_loopcheck() {
    local code
    code=$(grep -v '^//' "$DIR/loop_check.js")
    pw --raw eval "($code)(${1:-{\}})"
}

# Timed live changes while looping (see loop_scenario.js):
# es_scenario '{ seconds: 22, step: 250, actions: [[3, "loop", { selection: true, start: 2, end: 4 }], [11.5, "loop", { on: false }]] }'
es_scenario() {
    local code
    code=$(grep -v '^//' "$DIR/loop_scenario.js")
    pw --raw eval "($code)(${1:-{\}})" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s)))'
}
