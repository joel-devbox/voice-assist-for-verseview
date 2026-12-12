# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.2` (Pre-Release)

> **Pre-Release Notice:** `v1.0.0-rc.2` is a public release candidate ready for real-world church testing before promoting to `v1.0.0`.


## Changes since rc.1
- Every launcher, script and the native launcher now uses the **Voice Assist** name (`VoiceAssist.exe`, `Install/Start/Stop/Uninstall Voice Assist.bat`).
- The per-user data folder is now `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\`. If you installed rc.1, your existing `VerseVIEWListener` folder (models, logs, exports) is moved across automatically on first launch, so the models are not downloaded again.

## Highlights
- **One-click Windows installer (`Setup.exe`, no admin required):** Bundles portable Node.js v22.14.0, embedded Python 3.12.10, and hash-verified wheels — no `winget` or PowerShell required.
- **Native Windows launcher (`VoiceAssist.exe`):** Zero console window, single-instance protection, automatic process cleanup when the browser tab closes.
- **RefParse v2 default parser:** Rolling slot-filling decoder with Bible validity checks, cross-book chapter-reset invariant, smart deduplication, and `0.0/10k` unambiguous adversarial false positives in our testing.
- **Windows WASAPI Mic & Loopback:** Clean WASAPI-only mic selection with 12× adaptive AGC for quiet laptop mics, plus zero-mic **WASAPI Loopback** for livestream/mixer audio.
- **Automatic VerseVIEW language sync:** Mirrors whatever Primary and Secondary Bibles you have configured in VerseVIEW 10/11 (English-only, Malayalam, Tamil, Hindi, Telugu, Spanish, etc.).
- **Supportability built in:** "Wrong verse" / "Missed" feedback buttons, one-click **Export Logs** (`.zip`, zero audio), visible Pass-1-only and non-English speech status indicators, and About modal with full attributions.

## First-Time Setup: Connecting to VerseVIEW
Before clicking **Present** or enabling **Auto-Present**, enable Remote Control in VerseVIEW:
1. Open **VerseVIEW 10 or 11** and go to **Tools → Remote Control** (or Remote Connection settings).
2. **Enable Remote Control** and note the **Port** (default `50010`) and **PIN** (if you set one).
3. In **Voice Assist for VerseVIEW** (top bar):
   - **Host / IP:** Leave as **`localhost`** (or `127.0.0.1`) if VerseVIEW runs on the same computer — it works out of the box. If VerseVIEW is on another computer on the church LAN, enter that PC's IP address.
   - **Port:** Enter the same port shown in VerseVIEW (default `50010`).
   - **PIN:** Enter your VerseVIEW Remote Control PIN (or leave blank if no PIN is set).
4. Click **Test VerseVIEW** — the status badge should turn green (**Connected to VerseVIEW**).

## Known Limitations (v1.0)
- **English spoken references only:** Spoken Bible references must be in English. Non-English / Malayalam speech is safely ignored (`0` false triggers/hr in our testing) while Malayalam/secondary verse text is still displayed on cards from your local VerseVIEW install. Malayalam speech recognition is planned for v2.
- **Windows 10 / 11 (64-bit) only:** macOS and Linux are not supported in v1.0.
- **VerseVIEW 10 / 11 required:** Requires VerseVIEW installed on the same PC with HTTP Remote Control enabled.
- **Provisional hardware spec:** Tested on modern Intel CPUs (and 4 E-core affinity proxy); older church quad-core laptops are still being validated during the release candidates. Always keep the laptop plugged into **AC power**.
- **Unsigned RC binary (Windows SmartScreen):** `v1.0.0-rc.2` is unsigned while open-source code signing (SignPath Foundation) is being arranged. On Windows SmartScreen, click **More info → Run anyway**, and verify the file hash against `SHA256SUMS.txt`.

## Verification Summary (`v1.0.0-rc.2`)
- **Automated gates:** `52/52` unit tests, `VV_RELEASE=1 -> parser=v2`, `360/360` adversarial positive recall (`100%`), `0.0/10k` unambiguous adversarial false positives, `0` protocol schema violations, `0` invariant violations.
- **Installer & launcher:** Verified clean per-user install of `VoiceAssist-for-VerseVIEW-1.0.0-rc.2-Setup.exe` (`51.1 MB`, bundled Node `v22.14.0` + embedded Python `3.12.10` with hash-verified wheels), launch with `parser=v2`, token-protected shutdown (`0` leftover processes), and WASAPI mic/loopback source switching on Windows 11.
- **Remaining before `v1.0.0` GA:** 2-hour AC power soak, clean install/uninstall check on Windows 10, validation on an older quad-core church laptop, human label verification for published accuracy figures, and live use in 1–2 church services.
