# Release Notes — Voice Assist for VerseVIEW `v1.0.0-rc.9` (Pre-release)

> **Church-Laptop Hotfix** — Fixes repeated `"AND"` hallucinations during room silence in `Malayalam + English (Beta)` mode and adds live MB/% download progress during Setup.

## What's Fixed in `v1.0.0-rc.9`

- **Silence hallucination fix (`Malayalam + English` mode):** Stopped falling back to Pass-1 Zipformer text when Pass-2 Parakeet and IndicConformer cleanly return empty on silence, and gated silent buffers (`peak < 0.0015`) before enqueuing or emitting partials. Eliminates repeated `"AND"` / `"AHEM"` / `"HE"` transcripts when the microphone is idle.
- **Installer live download progress:** Removed the hidden console flag during model downloads and added a live `%` / `MB` progress readout (`[1/2] 42% (130.4 / 310.4 MB)`) so Setup no longer looks stuck at a frozen 100% progress bar for 5 minutes while downloading speech models.
