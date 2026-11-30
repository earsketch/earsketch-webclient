#!/usr/bin/env bash
# Helpers for driving EarSketch in the playwright-cli session used for audio perf testing.
# Usage: source pw.sh; es_open; es_load path/to/script.py [KEY=VALUE ...]; es_run; es_play; es_probe
# Overrides like TRACKS=40 replace the matching top-level assignment in the script.
SESSION=${SESSION:-claude-earsketch}
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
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
