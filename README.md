# Voice Assist for VerseVIEW

**100% offline, CPU-only, real-time Bible reference assistant for VerseVIEW 10 / 11 on Windows.**

![Voice Assist for VerseVIEW walkthrough](docs/media/demo.gif)

> **New here?** Read the full [**User Guide**](docs/user-guide.md) (voice commands, range tiles, Auto-Present, keyboard shortcuts, and troubleshooting) or click the **`?` Help** button inside the app anytime.

Listens to live speech (via microphone, mixer line-in, or **Windows WASAPI Loopback**), detects spoken Bible references in **English**, and — in the optional **Malayalam + English (Beta)** mode — in **Malayalam** too (typically under **1.5 seconds** for English on AC power), automatically mirrors the Primary + Secondary Bible versions configured in your local VerseVIEW installation (English-only, Malayalam, Tamil, Hindi, Telugu, Spanish, etc.), and sends verses to VerseVIEW with one click (or `Ctrl+1/2/3`). An **experimental Worship mode** can also follow the songs you scheduled in VerseVIEW and show (or switch to) the slide being sung.

- **100% Offline & Private:** No cloud APIs, no internet needed during services (a one-time model download at install), no audio leaves the laptop.
- **CPU-Only:** Designed for quad-core Windows 10/11 church laptops with no GPU required.
- **Automatic VerseVIEW Language Sync:** Reads your active Primary and Secondary Bibles directly from VerseVIEW's own settings (`config.json` & `version.json`). If VerseVIEW is set to English-only, cards show English; if set to dual-language, cards automatically show both translations side by side.
- **Bilingual-Safe:** Designed for bilingual services where non-English speech alternates with English (`0` false triggers/hr on non-English spans in our testing).

---

## Hardware & Power Recommendations

- **OS:** Windows 10 or Windows 11 (64-bit)
- **Provisional Minimum Spec:** Quad-core x64 CPU, 8 GB RAM, ≥ 2 GB free disk space *(provisional — subject to beta validation on older church laptops)*
- **Power:** **Keep the laptop plugged into AC power** during services (Windows battery-saver throttles background CPU threads and adds latency).

---

## Step 1: Check Prerequisites

> **Using the Windows installer (Option A below)? Skip this step.** The installer carries its own Node.js and Python; the only thing you need on the PC is **VerseVIEW 10 or 11**. This step is for running from source (Option B).

Open **PowerShell** (Start menu → type `PowerShell` → open **Windows PowerShell**), copy the block below, right-click in PowerShell to paste, and press Enter:

```powershell
Write-Host "Node.js: " -NoNewline; try { node --version } catch { Write-Host "NOT INSTALLED" -ForegroundColor Red }
Write-Host "Python:  " -NoNewline; try { py -3.12 --version } catch { try { python --version } catch { Write-Host "NOT INSTALLED" -ForegroundColor Red } }
Write-Host "Git:     " -NoNewline; try { git --version } catch { Write-Host "NOT INSTALLED (optional if using Download ZIP)" -ForegroundColor Yellow }
Write-Host "VerseVIEW Bible: " -NoNewline; if ((Test-Path "$env:APPDATA\VerseVIEW11\vvdata\bible\version.json") -or (Test-Path "$env:APPDATA\VerseVIEW10\vvdata\bible\version.json")) { Write-Host "FOUND" -ForegroundColor Green } else { Write-Host "NOT FOUND (install VerseVIEW 10/11 first)" -ForegroundColor Red }
```

### What you need installed:
1. **VerseVIEW 10 or 11** installed on this PC.
2. **Node.js `v22.5.0` or newer** (LTS).
3. **Python `3.10`, `3.11`, or `3.12`**.
4. **Git** *(optional — skip if using **Code → Download ZIP**)*.

### Install any missing prerequisite (copy-paste in PowerShell)
Run only the line(s) for what showed **NOT INSTALLED** above (then **close and reopen PowerShell**):

```powershell
# Install Node.js LTS (22+)
winget install -e --id OpenJS.NodeJS.LTS
```

```powershell
# Install Python 3.12
winget install -e --id Python.Python.3.12
```

```powershell
# Optional: Install Git
winget install -e --id Git.Git
```

*(Or download directly from [nodejs.org](https://nodejs.org/) (LTS) and [python.org/downloads/windows](https://www.python.org/downloads/windows/) — tick **"Add python.exe to PATH"** during Python setup.)*

---

## Step 2: Download & Install

### Option A — Self-Contained Windows Installer (Recommended, No Admin Needed)
1. Go to [**Releases**](https://github.com/joel-devbox/voice-assist-for-verseview/releases) and download **`VoiceAssist-for-VerseVIEW-<version>-Setup.exe`** *(or the Portable ZIP)* and, if you like, `SHA256SUMS.txt` to check it.
2. Run **`VoiceAssist-for-VerseVIEW-<version>-Setup.exe`** — it bundles portable Node.js and embedded Python with SHA-256-verified packages (no admin rights, no `winget`, no PowerShell needed). Windows SmartScreen may warn because the release candidates are not code-signed yet: **More info → Run anyway**.
3. During setup (two checkboxes, both ticked by default) it downloads and SHA-256-verifies the English speech models (~800 MB) and the optional Malayalam (Beta) models (~760 MB), one time, into `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\models\`. If a download was skipped or failed, the app shows a **Download** button with a progress bar the first time it needs the models (for example when you pick *Malayalam + English* in the language list). After that everything runs offline.

### Option B — From Source / ZIP (Developers)
1. Click the green **`<> Code`** button → **Download ZIP**.
2. Extract to **`C:\VoiceAssist`** *(avoid OneDrive / Google Drive synced folders)*.
3. Open `C:\VoiceAssist` and **double-click `Install Voice Assist.bat`**.
   - Checks CPU/RAM/disk specs first, creates `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\venv`, downloads & SHA-256-verifies the two offline English speech models (~800 MB, one-time), creates a Desktop shortcut, and runs the self-check. Add `-Malayalam` to `scripts\setup.ps1` (or pick Malayalam in the app and click **Download**) for the Malayalam (Beta) models.

### Option C — Offline USB Stick Model Copy (No Internet Download Needed)
If you already copied the model folders (`sherpa-onnx-streaming-zipformer-en-2023-06-26`, `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8` and, for Malayalam, `sherpa-onnx-indicconformer-ml-int8` / `sherpa-onnx-sravaani-ml-ctc-int8`) onto a USB drive (e.g. `E:\Models`), run from the install folder:

```powershell
runtime\node\node.exe scripts\download-models.js --models-dir "E:\Models"
runtime\node\node.exe scripts\download-malayalam-model.js --all --models-dir "E:\Models"
```

---

## Step 3: Launch & Connect to VerseVIEW

1. **Double-click `Voice Assist for VerseVIEW`** on your Desktop or Start Menu *(or double-click `Start Voice Assist.bat` in the folder)*.
2. Your browser opens automatically to `http://127.0.0.1:3737`.
3. **Enable Remote Connection in VerseVIEW 10/11:** Open VerseVIEW → **Tools → Remote Control**, enable Remote Control, and note the **Port** (default `50010`) and **PIN** (if set).
4. **Configure connection in Voice Assist (top bar):**
   - **Host / IP:** You can leave it as **`localhost`** (or `127.0.0.1`) when running on the same computer and it will work out of the box — or enter the VerseVIEW PC's LAN IP if running on another machine.
   - **Port:** Match VerseVIEW's Remote Control port (default `50010`).
   - **PIN:** Enter the PIN if configured in VerseVIEW.
   - Click **Test VerseVIEW** to confirm the green **Connected to VerseVIEW** badge.
5. Pick your audio source from the dropdown (**Mic / Line-In** or **System Audio (WASAPI Loopback)**), choose **English** or **Malayalam + English (Beta)** in the language selector, and click **Start Listening**.
   - **Outlined (provisional) cards** are preview-only and never auto-project.
   - **Confirmed cards** project with one click, `Ctrl+1/2/3`, or optional **Auto-Present**.
   - Use **Export** anytime to save `.vtt` / `.srt` subtitles or diagnostic `.zip` logs (zero audio) to `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\exports\`.
   - **Experimental Worship mode (songs):** Off by default — **About → Enable experimental Worship mode (songs)**. It follows the songs scheduled in a VerseVIEW event and suggests (or, if you tick *Switch slides automatically*, switches) the slide being sung. Uses zero CPU when off. How to turn it on and test it, with screenshots: [User Guide → Worship Mode](docs/user-guide.md#8-worship-mode-experimental-following-songs).
   - Rude words that a speech engine mishears from music or noise are always masked (`***`) on the screen, in logs and in exports.

---

## Stopping & Uninstalling (Zero Background Footprint)

Voice Assist for VerseVIEW installs **no Windows services, no startup tasks, and no background daemons**. Nothing runs when closed:
- **Closing the browser tab** releases the mic after **3 seconds** and cleanly exits Node + Python after **12 seconds** (when launched from the Desktop shortcut).
- **Manual Stop:** Double-click **`Stop Voice Assist.bat`** anytime to terminate any running listener processes (`0` background RAM/CPU).
- **Clean Uninstall:** Double-click **`Uninstall Voice Assist.bat`** (or run `scripts\uninstall.ps1`). Stops any running processes, removes the Desktop shortcut, and deletes `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\` without touching VerseVIEW 10/11 or its Bible databases.

---

## Author, Data & Licences

- **Author:** Joel James ([joel-devbox](https://github.com/joel-devbox))
- **Code:** Apache License 2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). Any redistribution or fork must retain `LICENSE` and `NOTICE` and clearly mark modified files.
- **Bible Databases (Not Bundled):** This repository does **not** include any Bible databases. At runtime, the app reads your configured Primary and Secondary Bible databases directly from your local VerseVIEW installation.
- **Offline ASR Models (Downloaded & SHA-256 verified on setup into `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\models\`):**
  - `sherpa-onnx` runtime & `sherpa-onnx-streaming-zipformer-en-2023-06-26` (Apache-2.0)
  - `sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8` (CC-BY-4.0)
  - Malayalam (Beta) models, downloaded by the installer or in the app: AI4Bharat `IndicConformer-ml` int8 (MIT / CC-BY-4.0) and ARTPARK-IISc `SraVaani-1.0` int8 CTC (MIT), mirrored on this project's GitHub releases (`models-ml-1`, `models-ml-2`)

## Code Signing Policy

- **Status:** the release candidates are **not code-signed yet**, so Windows SmartScreen may show "Windows protected your PC" (click **More info → Run anyway**). An application to **SignPath Foundation** (free signing for open-source projects) was declined because the project is still too new; we will re-apply once it has more users and history. See [docs/code-signing.md](docs/code-signing.md) for the options and what we do meanwhile (published SHA-256 hashes, a `winget` package, Microsoft Defender/SmartScreen submissions).
- **Check your download:** compare the SHA-256 of the installer with `SHA256SUMS.txt` on the release page: `Get-FileHash .\VoiceAssist-for-VerseVIEW-<version>-Setup.exe -Algorithm SHA256`.
- **Privacy:** This application is 100% offline and does not transmit audio, transcripts, or personal data to any external server. See [PRIVACY.md](PRIVACY.md).
- **Build process:** All release binaries (`Setup.exe` and the portable ZIP) are built on GitHub-hosted `windows-latest` runners via [.github/workflows/ci-release.yml](.github/workflows/ci-release.yml) from this public Apache-2.0 repository, with SHA-256 checksums published in `SHA256SUMS.txt`.
- **Roles:** Committers, Reviewers, and Approvers: Joel James ([joel-devbox](https://github.com/joel-devbox), MFA enabled).

---

*Disclaimer: Voice Assist for VerseVIEW is an independent, open-source community companion tool and is not officially affiliated with VerseVIEW.*
