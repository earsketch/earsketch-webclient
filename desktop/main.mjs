// Electron main process for the EarSketch desktop app.
//
// The web client is built into ./web (see scripts/build-web.mjs) and served from a
// privileged custom scheme, app://earsketch/. A stable, secure origin (rather than file://)
// keeps localStorage — where anonymous-mode scripts live — persistent across launches, and
// lets the page use fetch, Web Audio, AudioWorklet and module scripts like it does on the web.

import { app, BrowserWindow, Menu, net, protocol, session, shell } from "electron"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const SCHEME = "app"
const HOST = "earsketch"
const APP_ORIGIN = `${SCHEME}://${HOST}`

const appDir = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.join(appDir, "web")
// Packaged builds get their icon from electron-builder (build/icon.png → .icns/.ico).
// This copy covers the Linux window icon and the macOS Dock icon in unpackaged runs.
const ICON = path.join(appDir, "build", "icon.png")

// Paths the web client expects next to it on earsketch.gatech.edu: the curriculum (loaded
// from "../curriculum") and landing-page media the curriculum embeds. Proxied for now.
const WEBSITE_ORIGIN = process.env.ES_WEBSITE_ORIGIN ?? "https://earsketch.gatech.edu"
const WEBSITE_PATHS = ["/curriculum/", "/landing/"]

// Static sound metadata is served same-origin on the website, so it has no CORS headers.
// Add them for the app's origin. (Matches getStaticAudioUrlDomain in src/app/audiolibrary.ts.)
const STATIC_AUDIO_URLS = [
    "https://earsketch.gatech.edu/backend-static/*",
    "https://earsketch-test.ersktch.gatech.edu/backend-static/*",
]

// Point at a running Vite server instead of the bundled build, e.g.
//   npm run dev:desktop   (in the repo root, serves on :8888)
//   ES_DESKTOP_DEV_URL=http://localhost:8888 npm run start:nobuild   (in desktop/)
const DEV_URL = process.env.ES_DESKTOP_DEV_URL

protocol.registerSchemesAsPrivileged([{
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
}])

async function handleAppRequest(request) {
    const { host, pathname } = new URL(request.url)
    if (host !== HOST) {
        return new Response("Not found", { status: 404 })
    }

    if (WEBSITE_PATHS.some(prefix => pathname.startsWith(prefix))) {
        return net.fetch(WEBSITE_ORIGIN + pathname)
    }

    const relative = decodeURIComponent(pathname === "/" ? "/index.html" : pathname)
    const file = path.normalize(path.join(webRoot, relative))
    if (!file.startsWith(webRoot + path.sep)) {
        return new Response("Forbidden", { status: 403 })
    }
    try {
        return await net.fetch(pathToFileURL(file).toString())
    } catch {
        return new Response("Not found", { status: 404 })
    }
}

// Replaces Electron's default menu, whose Help items link to electronjs.org.
// No page-zoom items: Cmd/Ctrl +/- is the DAW's horizontal zoom, and menu accelerators
// would take it. EarSketch has its own font-size control.
function buildMenu() {
    const isMac = process.platform === "darwin"
    const template = [
        ...(isMac
            ? [{
                label: app.name,
                submenu: [
                    { role: "about" },
                    { type: "separator" },
                    { role: "hide" },
                    { role: "hideOthers" },
                    { role: "unhide" },
                    { type: "separator" },
                    { role: "quit" },
                ],
            }]
            : [{ label: "File", submenu: [{ role: "quit" }] }]),
        { role: "editMenu" },
        {
            label: "View",
            submenu: [
                { role: "reload" },
                { role: "toggleDevTools" },
                { type: "separator" },
                { role: "togglefullscreen" },
            ],
        },
        { role: "windowMenu" },
        {
            role: "help",
            submenu: [
                { label: "EarSketch Website", click: () => shell.openExternal("https://earsketch.gatech.edu") },
                { label: "Report a Problem", click: () => shell.openExternal("https://github.com/earsketch/earsketch-webclient/issues") },
                ...(isMac ? [] : [{ type: "separator" }, { role: "about" }]),
            ],
        },
    ]
    return Menu.buildFromTemplate(template)
}

function isAppUrl(url) {
    return DEV_URL ? url.startsWith(DEV_URL) : url.startsWith(APP_ORIGIN + "/")
}

function createWindow() {
    const win = new BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 900,
        minHeight: 600,
        title: "EarSketch",
        icon: ICON,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    })

    // Links with target="_blank" (help pages, earsketch.gatech.edu, etc.) open in the system browser.
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//.test(url)) {
            shell.openExternal(url)
        }
        return { action: "deny" }
    })

    // Never navigate the app window itself away from the app.
    win.webContents.on("will-navigate", (event, url) => {
        if (!isAppUrl(url)) {
            event.preventDefault()
            if (/^https?:\/\//.test(url)) {
                shell.openExternal(url)
            }
        }
    })

    win.loadURL(DEV_URL ?? `${APP_ORIGIN}/`)
}

// One instance at a time, so two windows never write the same localStorage.
if (!app.requestSingleInstanceLock()) {
    app.quit()
} else {
    app.on("second-instance", () => {
        const [win] = BrowserWindow.getAllWindows()
        if (win) {
            if (win.isMinimized()) win.restore()
            win.focus()
        }
    })

    app.whenReady().then(() => {
        protocol.handle(SCHEME, handleAppRequest)
        app.setAboutPanelOptions({
            applicationName: "EarSketch",
            applicationVersion: app.getVersion(),
            website: "https://earsketch.gatech.edu",
            iconPath: ICON,
        })
        Menu.setApplicationMenu(buildMenu())
        if (process.platform === "darwin" && !app.isPackaged) {
            app.dock.setIcon(ICON)
        }
        session.defaultSession.webRequest.onHeadersReceived({ urls: STATIC_AUDIO_URLS }, (details, callback) => {
            const headers = Object.fromEntries(Object.entries(details.responseHeaders ?? {})
                .filter(([name]) => name.toLowerCase() !== "access-control-allow-origin"))
            headers["Access-Control-Allow-Origin"] = ["*"]
            callback({ responseHeaders: headers })
        })
        createWindow()
        app.on("activate", () => {
            if (BrowserWindow.getAllWindows().length === 0) createWindow()
        })
    })

    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") app.quit()
    })
}
