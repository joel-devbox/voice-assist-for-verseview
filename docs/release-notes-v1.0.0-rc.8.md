# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.8` (Pre-release)

> **Experimental Malayalam + Worship Update** — Adds Malayalam sermon phrasing guards, verse-first Chorus/Pallavi detection, split-verse anticipation, and single-volunteer booth safety controls.

## What's New in `v1.0.0-rc.8`

### Bible Reference Detection (Malayalam + English)
- **Sub-verse `bhaagam` / `part` guard:** Prevents phrases like *"randaam bhaagam"* or *"second part"* from being misread as chapter 2 or verse 2.
- **Disambiguation & author decoys:** Resolves *"Yohannaan"* vs. *"Velipaadu"* (Revelation) / *"Lekhanam"* (1–3 John) using a 4-word lookahead, and ignores author-first mentions (*"Paulos"*, *"Daaveedu"*, *"Shalamon"*, *"Moshe"*).
- **6-second right-to-left binding:** Buffers bookless chapter+verse references with explicit markers (*adhyaayam*, *vaakyam*, *muthal...vare*) for up to 6 seconds so reversed phrasing (*"7th chapter 1 to 3, Acts"*) binds cleanly when the book arrives at the end.
- **Downward & return cues:** Supports *"5 muthal thaazhottu / keezhottu"*, *"thottu thaazhe"*, and *"thirichu varaam"* (highlights **Return to Anchor** in the UI; shows a preview-only card when paired with a passage noun).

### Experimental Worship Mode
- **Pallavi return & tail anticipation:** Defaults to returning to the Chorus (Pallavi) after each stanza, anticipates from the second half of single-utterance stanzas, and holds song lock across instrumental gaps.
- **Verse-first & labelled Chorus detection:** Recognizes Choruses on Slide 1 in verse-first decks (`1 ...` → Chorus → `2 ...`), explicit `Pallavi:` / `Chorus:` / `Refrain` labels, 2-slide Pallavi/Anupallavi blocks, and duplicated Chorus slides — while preserving strophic hymns.
- **Split-verse guard:** Advances from Part A to Part B instead of snapping early to Pallavi when Part A ends on a non-finite suffix (*-umbol*, *-aayi*, *-enkil*, *-aal*) and Part B opens with a continuation word (*enkilum*, *pakshe*, *appol*, etc.).
- **Medley & prayer cues:** Boosts Slide 0 / Pallavi in unscheduled song suggestions, down-weights generic worship clichés, speeds up suggestion on explicit song-change cues (*"oru paattu koodi"*), and checks active song lyrics before letting *"aaraadhikkaam"* / *"praarthikkaam"* trigger a prayer hold.
- **Booth safety UX:** Adds **Operator-Wins** (6.5 s auto-switch cooldown when the volunteer manually changes slides in VerseVIEW), a **Jump to Pallavi** button, and 18 s sticky suggestion cards with 2-line Manglish previews.
