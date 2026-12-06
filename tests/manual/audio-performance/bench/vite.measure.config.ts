// Measurement build: production React, not minified (component names stay in profiles), local API on :8080,
// served on :8893 (or $MEASURE_PORT) with `vite preview`, Debug panel stubbed out (main has no Debug panel). Usage in daw-measurements.md.
import base from "../../../../vite.config"

const S = process.env.MEASURE_DIR ?? "/tmp/es-measure"  // DebugStub.tsx and build output live here
const PORT = +(process.env.MEASURE_PORT ?? 8893)  // another port when several agents measure at once

export default (env: { mode: string, command: string }) => {
    const config: any = base(env as any)
    config.base = "/"
    config.define.URL_DOMAIN = JSON.stringify("http://localhost:8080/EarSketchWS")
    config.define.SITE_BASE_URI = JSON.stringify(`http://localhost:${PORT}`)
    config.build = { ...config.build, minify: false, outDir: process.env.MEASURE_OUT ?? `${S}/dist-measure`, emptyOutDir: true }
    config.resolve.alias = [
        { find: /^\.\.\/debug\/Debug$/, replacement: new URL("./DebugStub.tsx", import.meta.url).pathname },
        ...Object.entries(config.resolve.alias).map(([find, replacement]) => ({ find, replacement })),
    ]
    config.preview = { port: PORT, strictPort: true }
    config.server = { ...(config.server ?? {}), port: PORT, strictPort: true, watch: { ignored: ["**/.claude/**", "**/.playwright-cli/**"] } }
    return config
}
