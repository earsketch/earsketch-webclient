// Builds the web client in "desktop" mode (loads .env.desktop, so ES_WEB_DESKTOP=true)
// into desktop/web, where main.mjs serves it from app://earsketch/.
//
// Override any of the env vars below to point at a different API, e.g.
//   ES_API_HOST=https://api-dev-gw.ersktch.gatech.edu npm run build:web

import { build } from "vite"
import path from "node:path"
import { fileURLToPath } from "node:url"

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const repoRoot = path.resolve(desktopDir, "..")

// vite.config.ts reads these when it's loaded, so set them first.
process.env.NODE_ENV = "production"
process.env.ES_API_HOST ??= "https://api.ersktch.gatech.edu"
process.env.ES_BASE_URI ??= "app://earsketch"
process.env.ES_BASE_URL ??= "/"
process.env.ES_BUILD_TYPE ??= "desktop"

// vite.config.ts loads .env files relative to the working directory.
process.chdir(repoRoot)

await build({
    root: repoRoot,
    mode: "desktop",
    build: {
        outDir: path.join(desktopDir, "web"),
        emptyOutDir: true,
    },
})
