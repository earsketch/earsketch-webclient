**This is an early pre-release of the EarSketch desktop app.** It works like EarSketch on the web without an account: no login, no sharing, and your scripts are saved on this computer.

## Download

| Computer | File |
| --- | --- |
| Mac with Apple silicon (M1 or later) | `EarSketch-<version>-mac-arm64.dmg` |
| Mac with Intel processor | `EarSketch-<version>-mac-x64.dmg` |
| Windows (64-bit) | `EarSketch-<version>-win-x64.exe` |
| Linux (64-bit) | `EarSketch-<version>-linux-x86_64.AppImage` |

## Installing

This pre-release isn't signed by Apple or Microsoft yet, so your computer will warn you the first time you open it.

**Mac**

1. Open the `.dmg` and drag **EarSketch** into **Applications**.
2. Open EarSketch. macOS says it can't verify the developer. Click **Done**.
3. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to the EarSketch message. Confirm with your password.

You only need to do this once.

**Windows**

1. Run the installer. If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**.

**Linux**

1. Make the file executable: `chmod +x EarSketch-*.AppImage`, then run it.
2. On Ubuntu 22.04 and later, AppImages need `libfuse2`: `sudo apt install libfuse2` (on 24.04: `libfuse2t64`).

## Good to know

- **Internet is required.** Sounds and the curriculum still load from earsketch.gatech.edu.
- **Scripts are stored inside the app**, not as files you can see. Uninstalling the app or clearing its data deletes them. To keep a copy, use **Download** in a script's menu (☰).
- **No automatic updates.** Download new versions from this page.
- Found a problem? Use **Help → Report a Problem** in the app.
