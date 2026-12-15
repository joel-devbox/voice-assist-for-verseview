# User Guide — Voice Assist for VerseVIEW

Every spoken phrase and feature in this guide is verified directly against the release parser (`v2`) by `npm run test:docs` (source: [test/docs-examples.json](../test/docs-examples.json)) and audited in [docs/feature-inventory.md](feature-inventory.md).

![Voice Assist for VerseVIEW animated walkthrough](media/demo.gif)

---

## 1. Quick Start

1. **Install:** Download and run **`VoiceAssist-for-VerseVIEW-<version>-Setup.exe`** from GitHub Releases (per-user install, no admin rights required). It bundles Node.js and Python with SHA-256-verified packages.
2. **First-run models:** On first run (or during setup), the installer downloads and SHA-256-verifies the two offline ONNX speech models (~750 MB, one-time) into `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\models\`.
   - *Offline church PC?* Copy the two model folders onto a USB stick and run `node scripts\download-models.js --models-dir "E:\Models"`.
3. **Enable Remote Control in VerseVIEW 10 / 11:**
   - Open VerseVIEW → **Tools → Remote Control** (Remote Connection settings).
   - Enable **Remote Control** and note the **Port** (default `50010`) and **PIN** (if set).
4. **Connect Voice Assist to VerseVIEW (top bar):**
   - **Host / IP:** Leave as **`localhost`** (or `127.0.0.1`) when running on the same computer — it works out of the box. If VerseVIEW is on another PC on your church LAN, enter that PC's IP address.
   - **Port:** Enter the same port shown in VerseVIEW (default `50010`).
   - **PIN:** Enter your 4-digit PIN (or leave blank if none is set).
   - Click **Test VerseVIEW** — the status badge turns green (**Connected to VerseVIEW**).
5. **Choose an audio source & start:** Select your **Mic / Line-In** or **System Audio (WASAPI Loopback — No Mic)** from the dropdown and click **Start Listening**. Keep the laptop plugged into **AC power**.

---

## 2. A Tour of the Screen

![Annotated tour of the Voice Assist for VerseVIEW screen](media/screen-tour.png)

1. **Top Bar (Connection & Utilities):** VerseVIEW status dot, Host/Port/PIN fields, **Test VerseVIEW**, **`?` Help** (voice cheat sheet & first-run tour), **About**, and **Quit**.
2. **Audio & Toggles Bar:** **Start/Stop Listening**, WASAPI Mic / Loopback dropdown, live input level meter, status badges (`Two-Pass Offline`, `Pass-1 only`, `Malayalam / non-English speech`, battery warning), and the three operator toggles (**Live Preview**, **Follow Reading**, **Auto-Present ≥80%**).
3. **Transcript (Left):** Joined thought blocks with clickable blue reference chips, manual **Detect** test box, subtle **⚑** report-missed-verse icon, **Export ▾** menu (VTT / SRT / Diagnostic Logs), and the **VerseVIEW Screen** control bar (`Prev Verse`, `Next Verse`, `Blank`, `Logo`, `Theme`). *(Developer diagnostics **"Why not?"** is tucked neatly inside **About**.)*
4. **Detected Verses Queue (Right):** Active **Context** badge with **Pin Anchor**, **Back to …**, and **Reset**, followed by confirmed cards (clean confidence percentage, subtle **⚑** report icon, **Present** button, and interactive range tiles when a range is detected).

---

## 3. What You Can Say

Every example below is tested automatically against the release parser (`npm run test:docs`):

| What you say | Result | Notes |
|---|---|---|
| *"Turn to John chapter 3 verse 16"* | **John 3:16** | Full explicit reference with cue — highest confidence (qualifies for Auto-Present ≥ 80%). |
| *"Romans chapter 8 verse 28"* | **Romans 8:28** | Direct book + chapter + verse without needing a cue phrase. |
| *"Jude verse 3"* | **Jude 1:3** | Single-chapter books (Obadiah, Philemon, 2 John, 3 John, Jude) default to chapter 1. |
| *"Turn to John chapter 3 verse 16 to 18"* | **John 3:16-18** | Single card with clickable verse tiles (`v.16`, `v.17`, `v.18`) and `<` `>` buttons. |
| *"First Corinthians 13 verses 4 through 7"* | **1 Corinthians 13:4-7** | Supports `to`, `through`, and `and` for consecutive ranges. |
| *"Psalm 23 verses 4, 5 and 6"* | **Psalm 23:4-6** | Consecutive verse lists collapse into one interactive range card. |
| *"John 3:16"* … *(pause)* … *"to 18"* | **John 3:16** → **John 3:16-18** | Upgrades the recently emitted card in place after a pause. |
| *"The 23rd Psalm verse 1"* | **Psalm 23:1** | Ordinal + book forms resolve cleanly to chapter + verse. |
| *"Look at Esther verse 2 and 3 from chapter 1"* | **Esther 1:2-3** | Inverted verse-before-chapter phrasing is supported. |
| *"Turn to the book of John"* … *"chapter 3"* … *"verse 16"* | **John 3:16** | Stitches split references across natural sermon pauses. |
| *"Turn to Psalm 23"* … *"verse 4"* | **Psalm 23:4** | Chapter-only mention sets context; bare *"verse N"* resolves to it. |
| **`"next verse"`** *(after Psalm 23:1)* | **Psalm 23:2** | Steps forward +1 verse in the active chapter. |
| **`"previous verse"`** *(after Psalm 23:4)* | **Psalm 23:3** | Steps back −1 verse in the active chapter. |
| *"Psalm 23:1"* → *"Exodus 20:3"* (brief aside) → *"verse 4"* | **Psalm 23:1**, **Exodus 20:3**, **Psalm 23:4** | Brief cross-references do not hijack your main sermon chapter. |
| *"Next week we will meet at 3:15"* | *(ignored)* | Bare *"next"* (without *"verse"*) and clock times (`at 3:15`) never trigger. |
| *"Mark scored 22 points and James arrived at 4:30"* | *(ignored)* | Ordinary names and numbers without Bible structure are ignored. |
| *"യോഹന്നാൻ 3:16"* *(typed in Detect box)* | **John 3:16** | Malayalam Unicode/Manglish works in the typed **Detect** box (live spoken Malayalam ASR is planned for v2). |

### Tips for Clear Detection
- **Say `"chapter"` and `"verse"` when switching books:** *"John chapter 3 verse 16"* is more reliable than *"John 3:16 to 18 and also 20"*.
- **Say `"next verse"` / `"previous verse"`** (not bare *"next"* or *"go back"* — bare *"next"* is intentionally ignored so everyday speech never misfires).
- **Keep VerseVIEW's Bible synced:** Cards automatically mirror whatever Primary and Secondary Bibles are selected in VerseVIEW 10/11.

---

## 4. How Confidence & Auto-Present Work

- **Provisional (outlined) cards:** Generated quickly by Pass-1 while the speaker finishes a sentence. They have a dashed outline, `Present` is disabled, and **provisional cards never reach the VerseVIEW screen** (never auto-presented and excluded from `Ctrl+1/2/3`). Live Preview automatically pauses if audio is clipping or noisy.
- **Confirmed (solid) cards:** Produced by Pass-2 (or typed input) after scoring book evidence, chapter/verse structure, cues, and Bible validity:
  `confidence = clamp(65%, 98%, 55% + (score − 2.35) × 25%)`.
- **Auto-Present (≥80%):** Off by default. When turned on, Voice Assist automatically projects a card **only** when:
  1. The card is **confirmed** (never provisional), **and**
  2. Its confidence is **≥ 80%** (`score ≥ 3.35`).
- **When it will NOT auto-present:** Provisional previews, low-margin/ambiguous matches below 80%, or repeats of the verse already live in VerseVIEW / at the top of the queue (Smart Deduplication).

---

## 5. Ranges & Lists (Flicking Through Tiles)

When a consecutive verse range is detected (e.g., **John 3:16–18**), the card shows:
- Individual **verse tiles** (`v.16`, `v.17`, `v.18`) and **`<` / `>` step buttons**.
- **Click any tile** or **`<` / `>`** (or press **`←` / `→` arrow keys**) to preview that single verse on the card and project it to VerseVIEW immediately.
- **Click `Present`** on the card header to project the currently selected verse of that card.
- *(Note: non-consecutive lists like "verses 4 and 6" currently open on the first verse; say each verse separately if you want separate cards.)*

---

## 6. Context, Pin Anchor & Side Cross-References

- **Context badge (`Context: Psalm 23:1`):** Shows the active book and chapter used to resolve bare references like *"verse 4"* or *"next verse"*. Changing books always resets the chapter so a verse from an old chapter can never be shown under a new book.
- **Asides / side cross-references:** A brief mention of another book (e.g., *"as Exodus 20:3 says"*) emits its card without overwriting your main sermon chapter, so the next *"verse 4"* stays in your main passage.
- **`Pin Anchor`:** Locks the current book and chapter explicitly so even explicit side references won't move your anchor until you unpin or reset.
- **`Back to …`:** Appears after a book switch so you can snap back to your previous chapter in one click.
- **`Reset`:** Clears the active context back to `None`.

---

## 7. Bilingual Services

- Spoken Bible references must be in **English** in v1.0.
- When non-English / Malayalam speech is detected, the blue **`Malayalam / non-English speech — listening for English references`** badge appears and ambiguous guesses are suppressed (`0` false triggers/hr in our testing).
- Cards still show **both** your Primary and Secondary Bible versions (for example, Malayalam BSI + English NIV) automatically from your local VerseVIEW installation.

> [!NOTE]
> **Draft — Experimental Malayalam Mode (v1.1, not yet enabled in the UI):** Spoken Malayalam recognition (`ml` mode) is **experimental** and requires an optional offline model download. Always keep the laptop plugged into **AC power** when using Malayalam mode; on battery power, the yellow battery badge is shown and verse cards may take up to about **2 seconds** after the speaker finishes.

---

## 8. Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| **`Ctrl+1`**, **`Ctrl+2`**, **`Ctrl+3`** | Project the 1st, 2nd, or 3rd **confirmed** card in the queue to VerseVIEW |
| **`←` / `→` (Left / Right Arrow)** | Step backward/forward through the verse tiles on the top range card *(when not typing in a text box)* |

---

## 9. Troubleshooting

| Symptom | What to do |
|---|---|
| **VerseVIEW not found / Test VerseVIEW fails** | Open VerseVIEW → **Tools → Remote Control**, make sure Remote Control is **enabled**, confirm **Port** (`50010`) and **PIN**, and leave Host as `localhost` (`127.0.0.1`) on the same PC. Click **Test VerseVIEW** again. |
| **No microphone / quiet mic level** | Click **Refresh**, pick your WASAPI microphone (or **System Audio (WASAPI Loopback)** for speaker/livestream audio), and check Windows **Settings → Privacy & security → Microphone** allows desktop apps. |
| **Windows SmartScreen warning** | Release candidates are unsigned while open-source code signing is being arranged. Verify the file hash against `SHA256SUMS.txt`, then click **More info → Run anyway**. |
| **Yellow battery warning badge** | Plug the laptop into **AC power** — Windows battery-saver throttles CPU threads and adds recognition delay. |
| **`Pass-1 only` badge** | The CPU fell behind on an utterance and skipped the Pass-2 refiner. Plug into AC power and close heavy background apps. |
| **Wrong verse or missed reference** | Click the subtle **⚑** flag icon on the card (or **⚑** in the Transcript header), then choose **Export ▾ → Diagnostic Logs (.zip)** (or **About → Export Logs**) to save a zero-audio `.zip` and attach it to a GitHub issue. |

---

## 10. Privacy Summary & Known Limitations

- **100% Offline & Private:** All speech recognition runs locally on your CPU. No audio is ever uploaded or saved to disk. See [PRIVACY.md](../PRIVACY.md).
- **Zero Background Footprint:** No Windows services or startup tasks. Closing the browser tab stops the mic in 3 s and exits cleanly in 12 s.
- **Known Limitations (v1.0):** English spoken references only; Windows 10/11 (64-bit) only; VerseVIEW 10/11 required; provisional minimum spec of quad-core x64 CPU + 8 GB RAM on AC power.
