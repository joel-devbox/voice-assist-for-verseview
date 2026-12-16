# User Guide — Voice Assist for VerseVIEW

Every spoken phrase and feature in this guide is verified directly against the release parser (`v2`) by `npm run test:docs` (source: [test/docs-examples.json](../test/docs-examples.json)) and audited in [docs/feature-inventory.md](feature-inventory.md).

![Voice Assist for VerseVIEW animated walkthrough](media/demo.gif)

---

## 1. Quick Start

1. **Install:** Download **`VoiceAssist-for-VerseVIEW-<version>-Setup.exe`** from [GitHub Releases](https://github.com/joel-devbox/voice-assist-for-verseview/releases) and run it (per-user install, **no admin rights**, Windows 10/11 64-bit). Nothing else needs to be installed first: the installer carries its own Node.js and Python with SHA-256-verified packages. *(Windows SmartScreen may show "Windows protected your PC" because the release is not code-signed yet: click **More info → Run anyway**, after checking the file against `SHA256SUMS.txt` on the release page.)*
2. **Speech models (one-time download, internet needed once):** The installer has two ticked checkboxes — the **English** speech models (~800 MB) and the **Malayalam (Beta)** models (~760 MB) — and downloads and SHA-256-verifies them into `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\models\`. After that, **everything runs offline**.
   - *Skipped or failed download?* No problem: the app shows a yellow banner with a **Download** button and a progress bar the first time it needs a model (for example the first time you pick *Malayalam + English*).
   - *Offline church PC?* Copy the model folders onto a USB stick and run `runtime\node\node.exe scripts\download-models.js --models-dir "E:\Models"` (and `scripts\download-malayalam-model.js --all --models-dir "E:\Models"`) from the install folder.
   - **VerseVIEW 10 or 11** must be installed on the same PC; Voice Assist reads its Bibles and songs from there.
3. **Enable Remote Control in VerseVIEW 10 / 11:**
   - Open VerseVIEW → **Tools → Remote Control** (Remote Connection settings).
   - Enable **Remote Control** and note the **Port** (default `50010`) and **PIN** (if set).
4. **Connect Voice Assist to VerseVIEW (top bar):**
   - **Host / IP:** Leave as **`localhost`** (or `127.0.0.1`) when running on the same computer — it works out of the box. If VerseVIEW is on another PC on your church LAN, enter that PC's IP address.
   - **Port:** Enter the same port shown in VerseVIEW (default `50010`).
   - **PIN:** Enter your 4-digit PIN (or leave blank if none is set).
   - Click **Test VerseVIEW** — the status badge turns green (**Connected to VerseVIEW**).
5. **Choose the language, the audio source and start:** Pick **English** or **Malayalam + English (Beta)** in the language list (next to the microphone list). Select your **Mic / Line-In** or **System Audio (WASAPI Loopback — No Mic)** from the dropdown and click **Start Listening**. Keep the laptop plugged into **AC power**.

---

## 2. A Tour of the Screen

![Annotated tour of the Voice Assist for VerseVIEW screen](media/screen-tour.png)

1. **Top Bar (Connection & Utilities):** VerseVIEW status dot, Host/Port/PIN fields, **Test VerseVIEW**, **`?` Help** (voice cheat sheet & first-run tour), **About**, and **Quit**.
2. **Audio & Toggles Bar:** **Start/Stop Listening**, the Mic / Loopback dropdown, the **language list** (*English* / *Malayalam + English (Beta)*), the live input level meter, the battery warning badge, and the three operator toggles (**Live Preview**, **Follow Reading**, **Auto-Present ≥80%**). A yellow **model download banner** appears here only when a speech model is missing. *(Engine badges and the typed Detect box are developer tools and are hidden in the release build.)*
3. **Transcript (Left):** Joined thought blocks with clickable blue reference chips (Malayalam speech is shown in Latin letters, "Manglish"), a subtle **⚑** report-missed-verse icon, the **Export ▾** menu (VTT / SRT / Diagnostic Logs), and the **VerseVIEW Screen** control bar (`Prev Verse`, `Next Verse`, `Blank`, `Logo`, `Theme`). Rude words that a speech engine mishears from music or crowd noise are always shown as `***`.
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
| *"യോഹന്നാൻ 3:16"* or *"yohannan munnam adhyayam pathinaram vakyam"* | **John 3:16** | Malayalam works in **Malayalam + English (Beta)** mode (spoken or typed). Malayalam cards are never auto-presented: you click **Present**. |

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

## 7. Bilingual Services (English + Malayalam)

- **English mode:** listens for references spoken in English. When Malayalam speech is heard it stays quiet rather than guess.
- **Malayalam + English (Beta) mode:** pick it in the language list. Two Malayalam speech engines run next to the English one, so references spoken in Malayalam (*"yohannan munnam adhyayam pathinaram vakyam"*), in English, or mixed within one sentence are found. The transcript shows Malayalam in Latin letters (Manglish). **Malayalam cards are never presented automatically** — you click **Present**. It also recognises a verse **read aloud** even when its reference was never announced, and shows it as an amber dashed **"Heard being read"** suggestion card. A suggestion is never projected automatically and has no `Ctrl+1/2/3` shortcut: check it, then click **Present**. (In our test on three Malayalam sermons this found about half of the verses that were read aloud; most of the extra cards were genuine verses the preacher also quoted.) While Malayalam is selected the grey live line says *Listening?* instead of showing English guesses; the Malayalam text appears, in Latin letters, when the sentence ends.
- Cards show **both** your Primary and Secondary Bible versions (for example Malayalam BSI + English KJV) from your local VerseVIEW installation.
- First use of Malayalam downloads the Malayalam models (~760 MB) once if the installer did not. It needs about 1 GB more memory and more CPU than English mode: keep the laptop on **AC power**; on battery a yellow badge is shown and cards can take up to about 2 seconds.
- Honest limits (Beta): Malayalam book names and numbers are sometimes garbled by the speech engines, especially when spoken fast over music. Say the chapter and verse clearly, and use the **⚑** report icon on any miss.

---

## 8. Worship Mode (Experimental): Following Songs

Worship mode follows the songs you scheduled in VerseVIEW and shows — or, if you allow it, switches to — the slide the congregation is singing. It is **off until you enable it**, uses no CPU while off, and never touches VerseVIEW unless you tick **Switch slides automatically**.

### 8.1 Turn it on
1. Click **About** (top right) and tick **Enable experimental Worship mode (songs)**.

   ![About dialog with the experimental Worship switch](media/worship-1-enable.png)

2. Close the dialog. A **Worship (beta)** bar appears under the controls. The choice is remembered.

### 8.2 Test it (10 minutes, no choir needed)
1. **In VerseVIEW**, schedule two or three songs into an event (for example "Sunday Worship"). Malayalam songs from the VV Malayalam songbook work best.
2. **In Voice Assist**, choose **Malayalam + English (Beta)** for Malayalam songs (English mode for English songs).
3. In the Worship bar pick the event and click **Start Worship mode**. Leave **Switch slides automatically** *unticked* for the first test.

   ![The Worship bar with an event selected](media/worship-2-bar.png)

4. Choose the audio source: your mic for a live band, or **System Audio (WASAPI Loopback)** and play a recording or YouTube video of one of the scheduled songs on the same PC. Click **Start Listening**.
5. Watch the right-hand panel. It lists your songs, marks the one it hears (**DETECTED**), shows the slide it thinks is being sung (**LIVE**) with a confidence percentage, and highlights **NEXT UP** when the singers reach the last line of a slide.

   ![Worship mode following a song](media/worship-3-live.png)

6. When the suggestions look right, tick **Switch slides automatically**: it then changes the slide in VerseVIEW for you (**Sent to VerseVIEW** appears on the card).

### 8.3 How it behaves
- **It stays on the song once it has locked on.** A worship leader saying *Hallelujah*, *Amen*, *Sthothram*, a greeting or a prayer over the singing does not move it, and it only leaves a song when a different scheduled song is clearly heard for several lines in a row and the first one has gone quiet.
- **Any order works:** chorus, verse, chorus again, or jumping back to verse 2.
- **A leader's cue:** if the leader sings the first line of the next verse or chorus alone, it moves there a little early and corrects itself if the singing carries on with the old slide.
- **Songs that are not scheduled are ignored.** It lets go after about 20 seconds of an unscheduled song.
- **Bible detection pauses** while Worship mode runs (lyrics would otherwise produce false verse cards). **Stop Worship mode** brings it back.
- **You stay in control:** **Ctrl+Shift+Space** (works from any window) pauses automatic switching at once; closing or blanking the VerseVIEW screen also pauses it. Click **Resume Auto-Switch** to continue. A warning appears if the language list does not match the songs (for example Malayalam songs while *English* is selected).
- **Be aware (Beta):** it was tested on recorded Malayalam worship, not yet on many live services. Singing with loud music is recognised much less well than speech. Expect to correct it by hand sometimes, and tell us what happened with **About → Export Logs**.

---

## 9. Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| **`Ctrl+1`**, **`Ctrl+2`**, **`Ctrl+3`** | Project the 1st, 2nd, or 3rd **confirmed** card in the queue to VerseVIEW |
| **`←` / `→` (Left / Right Arrow)** | Step backward/forward through the verse tiles on the top range card *(when not typing in a text box)* |

---

## 10. Troubleshooting

| Symptom | What to do |
|---|---|
| **VerseVIEW not found / Test VerseVIEW fails** | Open VerseVIEW → **Tools → Remote Control**, make sure Remote Control is **enabled**, confirm **Port** (`50010`) and **PIN**, and leave Host as `localhost` (`127.0.0.1`) on the same PC. Click **Test VerseVIEW** again. |
| **No microphone / quiet mic level** | Click **Refresh**, pick your WASAPI microphone (or **System Audio (WASAPI Loopback)** for speaker/livestream audio), and check Windows **Settings → Privacy & security → Microphone** allows desktop apps. |
| **Windows SmartScreen warning** | Release candidates are not code-signed yet (the free open-source signing programme asked us to come back when the project is more established). Verify the file hash against `SHA256SUMS.txt` on the release page, then click **More info → Run anyway**. |
| **Yellow "models not installed" banner** | Click **Download** and wait for the progress bar (needs internet once). If it says *Download failed*, check the connection and click **Retry**. For an offline PC see Quick Start step 2. |
| **Malayalam mode is slow or cards are late** | Plug into **AC power**, close heavy apps, or switch back to *English* mode for an English-only service. |
| **Worship mode does not follow the song** | Check the language list matches the songs (Malayalam songs need *Malayalam + English*), that the songs are in the event you picked, and that the audio level meter moves. Singing over loud music is hard for speech recognition; use **Switch slides automatically** only when the suggestions are right. |
| **Worship bar is missing** | It is off by default: **About → Enable experimental Worship mode (songs)**. |
| **`***` in the transcript** | Rude words that the speech engines mishear from music or noise are always masked on the screen, in logs and in exports. |
| **Yellow battery warning badge** | Plug the laptop into **AC power** — Windows battery-saver throttles CPU threads and adds recognition delay. |
| **`Pass-1 only` badge** | The CPU fell behind on an utterance and skipped the Pass-2 refiner. Plug into AC power and close heavy background apps. |
| **Wrong verse or missed reference** | Click the subtle **⚑** flag icon on the card (or **⚑** in the Transcript header), then choose **Export ▾ → Diagnostic Logs (.zip)** (or **About → Export Logs**) to save a zero-audio `.zip` and attach it to a GitHub issue. |

---

## 11. Privacy Summary & Known Limitations

- **100% Offline & Private:** All speech recognition runs locally on your CPU. No audio is ever uploaded or saved to disk. The only internet use is the **one-time download of the speech models** (from GitHub Releases / Hugging Face, SHA-256 verified) and the optional update check you click yourself. See [PRIVACY.md](../PRIVACY.md).
- **Zero Background Footprint:** No Windows services or startup tasks. Closing the browser tab stops the mic in 3 s and exits cleanly in 12 s.
- **Known Limitations (v1.0 pre-release):** Windows 10/11 (64-bit) only; VerseVIEW 10/11 required; recommended quad-core x64 CPU + 8 GB RAM on AC power (Malayalam mode needs about 1 GB more memory). Malayalam recognition and Worship mode are **Beta/experimental**: book names and numbers spoken fast over music can be garbled, and Worship mode has been tested on recordings rather than many live services. The first release candidates are not code-signed, so Windows SmartScreen shows a warning.
