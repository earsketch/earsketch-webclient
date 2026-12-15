# EarSketch Desktop (proof of concept)

An Electron shell around the web client. It runs EarSketch in **anonymous mode only**: no login, no notifications. Scripts are saved in the app's own localStorage, the same way logged-out web users' scripts are.

Version one still depends on remote services:

| What | From |
| --- | --- |
| Sound metadata and audio | EarSketch API and `earsketch.gatech.edu/backend-static` |
| Curriculum and its landing-page media | `earsketch.gatech.edu`, proxied through `app://earsketch/curriculum/` and `/landing/` |

## How it works

- `scripts/build-web.mjs` builds the web client with `vite build --mode desktop` into `desktop/web/`. That mode loads `../.env.desktop`, which sets `ES_WEB_DESKTOP=true` and turns off analytics and the competition banner.
- `main.mjs` serves `web/` from a custom privileged scheme, `app://earsketch/`. A stable secure origin keeps localStorage (and therefore scripts) across launches. A `file://` URL wouldn't do that, and it would break fetch and module loading.
- Links that open a new window (`target="_blank"`) open in the system browser.

## Commands

Run these in `desktop/`:

```bash
npm install
npm start            # build the web client, then launch Electron
npm run start:nobuild  # launch using the existing desktop/web build
npm run dist:dir     # unpacked app in desktop/dist (quick packaging check)
npm run dist         # installers for this OS (on a Mac: arm64 + x64 .dmg, ad-hoc signed)
```

For faster iteration, use Vite's dev server. Note it has its own localStorage, separate from the `app://` origin:

```bash
npm run dev:desktop                                          # repo root, :8888, dev API
ES_DESKTOP_DEV_URL=http://localhost:8888 npm run start:nobuild  # desktop/
```

Point the build at another API with `ES_API_HOST=... npm run build:web`. The default is production.

## Releasing

`.github/workflows/desktop-release.yml` builds on macOS, Windows and Linux runners.

1. Bump `version` in `desktop/package.json` and merge it.
2. Push a matching tag, for example `git tag desktop-v0.1.0 && git push origin desktop-v0.1.0`.
3. The workflow creates a **draft pre-release** with the DMGs, Windows installer and AppImage. The notes come from `RELEASE_NOTES.md`, with `<version>` filled in.
4. Check the draft on GitHub, then publish it. It's marked pre-release and not "Latest", so the web client's `v2.x` releases are unaffected.

To build without releasing, run the workflow by hand from the Actions tab; the files are kept as workflow artifacts.

Signing status:

- **macOS** builds are ad-hoc signed (`identity: "-"`, hardened runtime off). Users see "unidentified developer" and use **Open Anyway** in Privacy & Security. Real Developer ID signing and notarization will also need hardened runtime and a microphone entitlement.
- **Windows** builds are unsigned, so SmartScreen warns on first run.

## Known gaps / next steps

- Anonymous mode already disables Share, History and Add sound, and `.env.desktop` turns off competition submit. `ES_WEB_DESKTOP` hides the Shared Scripts section.
- Scripts live in localStorage, not files. The next step is a storage abstraction with a file-system implementation through a preload/IPC bridge.
- No analytics is sent (`ES_WEB_ANALYTICS=false`; the `dev` New Relic file is empty; the UI logger needs a login). The desktop build also leaves out the Google tag script.
- No Developer ID signing, notarization or auto-update yet.
- App icon: `build/icon.png` (1024 px, made from `build/icon.svg`). electron-builder turns it into `.icns`/`.ico`. The waveform blurs below ~32 px; a simplified small-size icon may help later.
