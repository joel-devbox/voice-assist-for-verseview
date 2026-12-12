# Privacy Policy — Voice Assist for VerseVIEW

Voice Assist for VerseVIEW is designed to be **100% offline and private**:

- **No cloud speech APIs:** All speech recognition (`sherpa-onnx` Zipformer EN + NVIDIA Parakeet-TDT 0.6B v2) runs locally on your Windows CPU.
- **No audio uploaded or stored by default:** Live microphone or WASAPI loopback audio is processed in RAM and immediately discarded. The app does not record or save `.wav` files.
- **Zero telemetry or background network calls:** The app never phones home, never sends analytics, and never checks for updates in the background. Clicking **Check for Updates** simply opens the GitHub Releases page in your browser.
- **One-time model downloads only:** During initial setup (unless using an offline USB model pack), the installer downloads the two open-source ONNX models from official `k2-fsa/sherpa-onnx` GitHub Releases and verifies their SHA-256 checksums.
- **Local logs and exports:** Text-only session logs (`.jsonl`) and optional transcript exports (`.vtt`, `.srt`, or diagnostic `.zip` containing zero audio) are written strictly to `%LOCALAPPDATA%\VoiceAssistForVerseVIEW\`. Running the uninstaller removes runtime files and asks whether you also want to delete saved logs and exports.
