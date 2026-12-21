"""
Worship-mode vocal isolation and audio cleanup for Voice Assist for VerseVIEW.

Pure NumPy + optional whisper-small-ml INT8 (~375 MB) / optional sherpa_onnx OfflineSourceSeparation (UVR-MDX-NET-Voc_FT.onnx).
Zero CPU and RAM cost when Worship mode is off: the separator is lazy-loaded only when
Worship mode starts and the optional model file is present.

Two layers:
  1. Always-on fallback (zero download): 300-4500 Hz FFT bandpass + mild presence boost +
     soft STFT spectral-floor subtraction + peak re-normalization AFTER drum removal.
     Cuts the ~52% sub-300 Hz kick-drum/bass boom measured in live church room-mic audio
     without killing spoken prayer consonants.
  2. Optional neural vocal separator (UVR-MDX-NET-Voc_FT.onnx via sherpa-onnx 2.0.3):
     Runs at ~0.27 RTF on CPU, eliminates band dropouts, and preserves singing lyrics
     (vowels + consonants). Applies only a light 120 Hz rumble trim after separation.
"""
import os
import re
import sys
import time
import numpy as np

_OTHER_INDIC_RE = re.compile(r"[\u0900-\u0CFF\u0D80-\u0DFF]+")

SAMPLE_RATE = 16000
SEP_SAMPLE_RATE = 44100
VOCAL_MODEL_DIRNAME = "uvr-mdxnet-1-9703"
VOCAL_MODEL_FILENAME = "UVR_MDXNET_1_9703.onnx"
VOCAL_WHISPER_DIRNAME = "whisper-small-ml"
VOCAL_WHISPER_FILES = ("encoder.int8.onnx", "decoder.int8.onnx", "tokens.txt")


def default_vocal_model_dir():
    local = os.environ.get("LOCALAPPDATA", "")
    return os.path.join(local, "VoiceAssistForVerseVIEW", "models", VOCAL_MODEL_DIRNAME)


def default_worship_whisper_dir():
    local = os.environ.get("LOCALAPPDATA", "")
    return os.path.join(local, "VoiceAssistForVerseVIEW", "models", VOCAL_WHISPER_DIRNAME)


def is_vocal_model_installed(model_dir=None):
    d = model_dir or default_vocal_model_dir()
    return os.path.isfile(os.path.join(d, VOCAL_MODEL_FILENAME))


def is_worship_whisper_installed(model_dir=None):
    d = model_dir or default_worship_whisper_dir()
    return all(os.path.isfile(os.path.join(d, f)) for f in VOCAL_WHISPER_FILES)


def _resample_fft(y, sr_in, sr_out):
    """Bandlimited FFT resampling (avoids linear-interpolation aliasing on sung consonants)."""
    if sr_in == sr_out or len(y) == 0:
        return np.asarray(y, dtype=np.float32)
    arr = np.asarray(y, dtype=np.float64)
    n_in = len(arr)
    n_out = max(1, int(round(n_in * float(sr_out) / float(sr_in))))
    spec = np.fft.rfft(arr)
    out_bins = n_out // 2 + 1
    out_spec = np.zeros(out_bins, dtype=np.complex128)
    k = min(len(spec), out_bins)
    out_spec[:k] = spec[:k]
    return (np.fft.irfft(out_spec, n=n_out) * (float(n_out) / float(n_in))).astype(np.float32)


def _resample_linear(y, sr_in, sr_out):
    return _resample_fft(y, sr_in, sr_out)


def clean_worship_audio(samples, sr=SAMPLE_RATE, lo=300.0, hi=4500.0, denoise_strength=0.60, boost_presence=True):
    """Pure-NumPy zero-dependency Worship vocal cleaner.

    Removes sub-300 Hz drum/bass boom and >4.5 kHz cymbal fizz, optionally applies soft
    STFT spectral subtraction (floor 0.18 so sung vowels are never muted), and re-normalizes
    peak AFTER drum removal so vocals regain headroom.
    """
    if samples is None or len(samples) < sr // 4:
        return np.asarray(samples if samples is not None else [], dtype=np.float32)
    x = np.asarray(samples, dtype=np.float32)
    n = len(x)
    freqs = np.fft.rfftfreq(n, 1.0 / sr)
    spec = np.fft.rfft(x)
    hp = 1.0 / np.sqrt(1.0 + (lo / np.maximum(freqs, 1.0)) ** 6)
    lp = 1.0 / np.sqrt(1.0 + (freqs / hi) ** 6)
    filt = hp * lp
    if boost_presence:
        filt = filt * (1.0 + 0.35 * np.exp(-0.5 * ((freqs - 2200.0) / 900.0) ** 2))
    xb = np.fft.irfft(spec * filt, n=n).astype(np.float32)

    if denoise_strength > 0.0 and n >= 1024:
        n_fft, hop = 512, 128
        win = np.hanning(n_fft).astype(np.float32)
        pad = n_fft // 2
        xp = np.pad(xb, (pad, pad))
        nf = 1 + (len(xp) - n_fft) // hop
        frames = np.lib.stride_tricks.as_strided(
            xp, shape=(nf, n_fft), strides=(xp.strides[0] * hop, xp.strides[0])
        ) * win
        S = np.fft.rfft(frames, axis=1)
        mag2 = (np.abs(S) ** 2).astype(np.float32)
        noise_psd = np.percentile(mag2, 18, axis=0, keepdims=True)
        snr = mag2 / (noise_psd + 1e-12)
        gain = np.maximum(0.18, 1.0 - denoise_strength / np.maximum(snr, 1e-6))
        if nf >= 3:
            gain[1:-1] = 0.25 * gain[:-2] + 0.5 * gain[1:-1] + 0.25 * gain[2:]
        rec = np.fft.irfft(S * gain, n=n_fft, axis=1) * win
        out = np.zeros(len(xp), dtype=np.float32)
        wsum = np.zeros(len(xp), dtype=np.float32)
        w2 = win ** 2
        for t in range(nf):
            s0 = t * hop
            out[s0:s0 + n_fft] += rec[t]
            wsum[s0:s0 + n_fft] += w2
        xb = (out / np.maximum(wsum, 1e-8))[pad:pad + n].astype(np.float32)

    peak = float(np.max(np.abs(xb)))
    if peak >= 0.002:
        xb = np.clip(xb * min(12.0, 0.85 / peak), -1.0, 1.0).astype(np.float32)
    return xb


def build_vocal_separator(model_dir=None, threads=2):
    """Load optional UVR-MDX-NET-Voc_FT.onnx via sherpa_onnx. Returns None if not installed or unsupported."""
    d = model_dir or default_vocal_model_dir()
    model_path = os.path.join(d, VOCAL_MODEL_FILENAME)
    if not os.path.isfile(model_path):
        return None
    try:
        import sherpa_onnx
        if not hasattr(sherpa_onnx, "OfflineSourceSeparation"):
            return None
        cfg = sherpa_onnx.OfflineSourceSeparationConfig(
            model=sherpa_onnx.OfflineSourceSeparationModelConfig(
                uvr=sherpa_onnx.OfflineSourceSeparationUvrModelConfig(model=model_path),
                num_threads=max(1, int(threads)),
                provider="cpu",
            )
        )
        return sherpa_onnx.OfflineSourceSeparation(cfg)
    except Exception as exc:
        sys.stderr.write(f"[vocal-iso] Failed to load vocal separator: {exc}\n")
        return None


def _raw_uvr_16k(sep, samples_16k, sr=SAMPLE_RATE):
    """Run UVR separation once and return raw mono 16 kHz vocal stem (no post-filter/renorm)."""
    mono = np.asarray(samples_16k, dtype=np.float32)
    if mono.ndim == 2:
        mono = mono.mean(axis=0)
    up = _resample_linear(mono, sr, SEP_SAMPLE_RATE)
    stereo = np.stack([up, up], axis=0).astype(np.float32)
    out = sep.process(SEP_SAMPLE_RATE, stereo)
    st0 = np.asarray(out.stems[0].data, dtype=np.float32)
    voc = st0.mean(axis=0) if st0.ndim == 2 else st0
    return _resample_fft(voc, out.sample_rate, sr)


def isolate_vocals(sep, samples_16k, sr=SAMPLE_RATE):
    """Run UVR vocal separation on mono 16 kHz audio, returning cleaned mono 16 kHz vocals and elapsed seconds."""
    t0 = time.perf_counter()
    voc_16k = _raw_uvr_16k(sep, samples_16k, sr=sr)
    # Mild presence boost + light spectral cleanup after FFT-resampled UVR separation
    voc_16k = clean_worship_audio(voc_16k, sr=sr, lo=220.0, hi=4800.0, denoise_strength=0.25, boost_presence=True)
    return voc_16k, (time.perf_counter() - t0)


class IncrementalUvrBuffer:
    """1-chunk incremental overlap-add UVR stem cache for snappy Worship hops.

    UVR_MDXNET_1_9703 runtime is quantized at ~5.9 s MDX chunks (~0.7 s for <=5.8 s vs ~1.5 s for
    6-11.5 s on CPU). On each hop <= 4.5 s, this separates only the newest 5.0 s (+ 0.5 s reflect
    right-pad = 5.5 s, 1 chunk) and Hann-crossfades over the previous tail so every frame older than
    0.5 s is replaced with genuine two-sided MDX separation — 2x faster with zero extra lag.
    """

    def __init__(self, sr=SAMPLE_RATE, chunk_core_sec=5.0, rpad_sec=0.5, fade_sec=0.4, max_step_sec=4.5):
        self.sr = int(sr)
        self.core_n = int(round(chunk_core_sec * self.sr))
        self.rpad_n = int(round(rpad_sec * self.sr))
        self.fade_n = int(round(fade_sec * self.sr))
        self.max_step_n = int(round(max_step_sec * self.sr))
        self._raw_stem = None
        self._last_t = None

    def reset(self):
        self._raw_stem = None
        self._last_t = None

    def last_raw_stem(self):
        return self._raw_stem

    def isolate(self, sep, win_16k, t_audio):
        t0 = time.perf_counter()
        x = np.asarray(win_16k, dtype=np.float32).reshape(-1)
        n = len(x)
        if n == 0:
            return x, 0.0
        new_n = int(round((float(t_audio) - self._last_t) * self.sr)) if self._last_t is not None else 0
        can_inc = (
            self._raw_stem is not None
            and 0 < new_n <= self.max_step_n
            and n > (self.core_n + self.rpad_n)
            and (new_n + self.rpad_n + self.fade_n) <= self.core_n
        )
        if not can_inc:
            voc_raw = _raw_uvr_16k(sep, x, sr=self.sr)
            if len(voc_raw) != n:
                voc_raw = voc_raw[:n] if len(voc_raw) > n else np.pad(voc_raw, (0, n - len(voc_raw)))
            self._raw_stem = voc_raw
            self._last_t = float(t_audio)
        else:
            core = x[-self.core_n:]
            padded = np.pad(core, (0, self.rpad_n), mode="reflect")
            vc = _raw_uvr_16k(sep, padded, sr=self.sr)
            vc = vc[:self.core_n] if len(vc) >= self.core_n else np.pad(vc, (0, self.core_n - len(vc)))
            # Shift cached stem left by new_n and align length to n
            prev = self._raw_stem
            if len(prev) >= n:
                shifted = np.empty(n, dtype=np.float32)
                keep = max(0, n - new_n)
                shifted[:keep] = prev[len(prev) - n + new_n:len(prev) - n + new_n + keep]
                shifted[keep:] = 0.0
            else:
                pad_left = max(0, n - new_n - len(prev))
                shifted = np.zeros(n, dtype=np.float32)
                take = min(len(prev), n - new_n)
                shifted[pad_left:pad_left + take] = prev[-take:]
            # Overwrite the newest (new_n + rpad_n) samples so the prior reflect tail gets true two-sided MDX,
            # crossfading smoothly across the fade_n samples immediately preceding it.
            repl_len = min(self.core_n, new_n + self.rpad_n + self.fade_n)
            dest0 = n - repl_len
            sub_new = vc[-repl_len:]
            fn = min(self.fade_n, repl_len)
            if fn > 0 and dest0 >= 0:
                tt = np.linspace(0.0, 1.0, fn, dtype=np.float32)
                w = 0.5 - 0.5 * np.cos(np.pi * tt)
                shifted[dest0:dest0 + fn] = shifted[dest0:dest0 + fn] * (1.0 - w) + sub_new[:fn] * w
                if repl_len > fn:
                    shifted[dest0 + fn:n] = sub_new[fn:]
            else:
                shifted[dest0:n] = sub_new
            self._raw_stem = shifted
            self._last_t = float(t_audio)
        voc_16k = clean_worship_audio(self._raw_stem, sr=self.sr, lo=220.0, hi=4800.0, denoise_strength=0.25, boost_presence=True)
        return voc_16k, (time.perf_counter() - t0)


def build_worship_whisper(model_dir=None, threads=4):
    """Lazy-load optional whisper-small-ml INT8 recognizer for async Worship-mode decoding."""
    d = model_dir or default_worship_whisper_dir()
    if not is_worship_whisper_installed(d):
        return None
    try:
        import sherpa_onnx
        return sherpa_onnx.OfflineRecognizer.from_whisper(
            encoder=os.path.join(d, "encoder.int8.onnx"),
            decoder=os.path.join(d, "decoder.int8.onnx"),
            tokens=os.path.join(d, "tokens.txt"),
            language="ml",
            task="transcribe",
            num_threads=max(1, int(threads)),
            provider="cpu",
        )
    except Exception as exc:
        sys.stderr.write(f"[vocal-iso] Failed to load worship Whisper model: {exc}\n")
        return None


def decode_worship_whisper(recognizer, samples_16k, sr=SAMPLE_RATE, max_tokens_per_second="12"):
    """Decode one raw 16 kHz Worship window with whisper-small-ml. Returns (text, elapsed_sec)."""
    if recognizer is None or samples_16k is None or len(samples_16k) < sr // 2:
        return "", 0.0
    audio = np.ascontiguousarray(samples_16k, dtype=np.float32)
    if float(np.max(np.abs(audio))) < 0.002:
        return "", 0.0
    t0 = time.perf_counter()
    stream = recognizer.create_stream()
    if hasattr(stream, "set_option"):
        stream.set_option("max_tokens_per_second", str(max_tokens_per_second))
    stream.accept_waveform(int(sr), audio)
    recognizer.decode_stream(stream)
    text = (stream.result.text or "").strip()
    if text:
        text = re.sub(r"\s+", " ", _OTHER_INDIC_RE.sub(" ", text)).strip()
    return text, (time.perf_counter() - t0)


def preprocess_worship_audio(samples_16k, sep=None, sr=SAMPLE_RATE):
    """Preprocess one Worship audio window: UVR when available, else zero-download bandpass + spectral denoise."""
    if sep is not None:
        try:
            voc, dt = isolate_vocals(sep, samples_16k, sr=sr)
            return voc, dt, True
        except Exception as exc:
            sys.stderr.write(f"[vocal-iso] Separation failed, falling back to bandpass: {exc}\n")
    t0 = time.perf_counter()
    cleaned = clean_worship_audio(samples_16k, sr=sr)
    return cleaned, (time.perf_counter() - t0), False


class RollingWorshipBuffer:
    """Sliding window buffer for Worship singing (bypasses Zipformer's 2.0 s silence chop).

    Accumulates incoming 16 kHz PCM chunks and yields a fixed `window_sec` clip every `hop_sec`.
    """

    def __init__(self, window_sec=8.0, hop_sec=3.0, sr=SAMPLE_RATE):
        self.sr = int(sr)
        self.win_samples = max(self.sr, int(round(window_sec * self.sr)))
        self.hop_samples = max(self.sr // 2, int(round(hop_sec * self.sr)))
        self._buf = np.zeros(0, dtype=np.float32)
        self._since_emit = 0

    def reset(self):
        self._buf = np.zeros(0, dtype=np.float32)
        self._since_emit = 0

    def set_hop_sec(self, hop_sec, min_sec=1.5, max_sec=8.0):
        clamped = max(float(min_sec), min(float(max_sec), float(hop_sec)))
        self.hop_samples = max(self.sr // 2, int(round(clamped * self.sr)))
        return self.hop_samples / float(self.sr)

    def push(self, chunk):
        arr = np.asarray(chunk, dtype=np.float32).reshape(-1)
        if len(arr) == 0:
            return None
        self._buf = np.concatenate([self._buf, arr])
        if len(self._buf) > self.win_samples:
            self._buf = self._buf[-self.win_samples:]
        self._since_emit += len(arr)
        # Emit first window once at least 4 s of audio are collected, then every hop_sec
        min_first = min(self.win_samples, max(self.sr * 4, self.hop_samples))
        if len(self._buf) >= min_first and self._since_emit >= self.hop_samples:
            self._since_emit = 0
            return self._buf.copy()
        return None
