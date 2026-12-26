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


class _OrtStem:
    __slots__ = ("data",)

    def __init__(self, data):
        self.data = data


class _OrtSepResult:
    __slots__ = ("stems", "sample_rate")

    def __init__(self, data, sample_rate):
        self.stems = (_OrtStem(data),)
        self.sample_rate = int(sample_rate)


class OrtUvrSeparator:
    """Direct ONNX Runtime UVR-MDX-NET separator with CPU arena disabled.

    Replaces sherpa_onnx.OfflineSourceSeparation (which keeps a 1.2-2.4 GB BFC arena and
    batches multi-chunk calls into ~2.4 GB peak commit) with exact bit-for-bit parity
    (corr=1.000000, max_abs_diff=0.000000), ~119 MB steady RSS, ~614 MB peak commit,
    and batch=1 sequential chunking with allow_spinning=0.
    """

    def __init__(self, model_path, threads=2):
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.intra_op_num_threads = max(1, int(threads))
        so.inter_op_num_threads = 1
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        so.add_session_config_entry("session.intra_op.allow_spinning", "0")
        so.enable_cpu_mem_arena = False
        so.enable_mem_pattern = False
        self.sess = ort.InferenceSession(model_path, so, providers=["CPUExecutionProvider"])
        self.in_name = self.sess.get_inputs()[0].name
        meta = self.sess.get_modelmeta().custom_metadata_map or {}
        self.sample_rate = int(meta.get("sample_rate", SEP_SAMPLE_RATE))
        self.n_fft = int(meta.get("n_fft", 4096))
        self.hop = int(meta.get("hop_length", 1024))
        self.dim_f = int(meta.get("dim_f", 2048))
        self.dim_t = int(meta.get("dim_t", 256))
        self.n_bins = self.n_fft // 2 + 1
        self.win = np.hanning(self.n_fft + 1)[:-1].astype(np.float32)
        self.w2 = self.win ** 2
        self.chunk_size = self.hop * (self.dim_t - 1)
        self.trim = self.n_fft // 2
        self.gen_size = self.chunk_size - 2 * self.trim

    def _stft_chunk(self, wav2):
        pad = self.n_fft // 2
        wp = np.pad(wav2, ((0, 0), (pad, pad)), mode="reflect")
        out = np.empty((1, 4, self.dim_f, self.dim_t), dtype=np.float32)
        for ch in range(2):
            frames = np.lib.stride_tricks.as_strided(
                wp[ch],
                shape=(self.dim_t, self.n_fft),
                strides=(wp.strides[1] * self.hop, wp.strides[1]),
            ) * self.win
            sp = np.fft.rfft(frames, axis=1).T[:self.dim_f, :]
            out[0, ch * 2, :, :] = sp.real.astype(np.float32)
            out[0, ch * 2 + 1, :, :] = sp.imag.astype(np.float32)
        return out

    def _istft_chunk(self, spec4):
        pad = self.n_fft // 2
        full_len = self.chunk_size + 2 * pad
        out = np.zeros((2, self.chunk_size), dtype=np.float32)
        for ch in range(2):
            full = np.zeros((self.n_bins, self.dim_t), dtype=np.complex64)
            full[:self.dim_f, :] = spec4[0, ch * 2] + 1j * spec4[0, ch * 2 + 1]
            frames = np.fft.irfft(full.T, n=self.n_fft, axis=1).astype(np.float32) * self.win
            buf = np.zeros(full_len, dtype=np.float32)
            wsum = np.zeros(full_len, dtype=np.float32)
            for t in range(self.dim_t):
                s0 = t * self.hop
                buf[s0:s0 + self.n_fft] += frames[t]
                wsum[s0:s0 + self.n_fft] += self.w2
            buf /= np.maximum(wsum, 1e-8)
            out[ch] = buf[pad:pad + self.chunk_size]
        return out

    def process(self, sample_rate, stereo):
        arr = np.asarray(stereo, dtype=np.float32)
        if arr.ndim == 1:
            arr = np.stack([arr, arr], axis=0)
        total = arr.shape[1]
        pad_tail = (self.gen_size - (total % self.gen_size)) if (total % self.gen_size) else 0
        wave_p = np.pad(arr, ((0, 0), (self.trim, self.trim + pad_tail)), mode="constant")
        n_chunks = (total + pad_tail) // self.gen_size
        res = np.empty((2, n_chunks * self.gen_size), dtype=np.float32)
        for i in range(n_chunks):
            c = wave_p[:, i * self.gen_size:i * self.gen_size + self.chunk_size]
            y = self.sess.run(None, {self.in_name: self._stft_chunk(c)})[0]
            y_wav = self._istft_chunk(y)
            res[:, i * self.gen_size:(i + 1) * self.gen_size] = y_wav[:, self.trim:-self.trim]
        return _OrtSepResult(res[:, :total], sample_rate)


def build_vocal_separator(model_dir=None, threads=2):
    """Load optional UVR_MDXNET_1_9703.onnx via low-RAM ORT (arena disabled), falling back to sherpa_onnx."""
    d = model_dir or default_vocal_model_dir()
    model_path = os.path.join(d, VOCAL_MODEL_FILENAME)
    if not os.path.isfile(model_path):
        return None
    if os.environ.get("VV_UVR_ENGINE", "ort").lower() != "sherpa":
        try:
            return OrtUvrSeparator(model_path, threads=threads)
        except Exception as exc:
            sys.stderr.write(f"[vocal-iso] ORT UVR separator unavailable ({type(exc).__name__}); falling back to sherpa_onnx\n")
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


def _compute_uvr_gain(x, target_rms=0.12589254, max_gain=16.0, ceiling=0.891):
    """Return scalar gain g >= 1.0 lifting quiet feeds toward -18 dBFS (capped +24 dB, peak <= -1 dBFS).

    Never attenuates loud normal-level audio (g = 1.0), so existing tracks keep identical dB values.
    """
    arr = np.asarray(x, dtype=np.float32)
    if arr.size == 0:
        return 1.0, -100.0, -100.0
    rms = float(np.sqrt(np.mean(arr * arr)))
    peak = float(np.max(np.abs(arr)))
    rms_db = 20.0 * float(np.log10(max(rms, 1e-9)))
    pk_db = 20.0 * float(np.log10(max(peak, 1e-9)))
    if rms > 0.00177828 and rms < target_rms and 1e-6 < peak < ceiling:
        g = float(np.clip(target_rms / rms, 1.0, min(max_gain, ceiling / peak)))
        return g, rms_db, pk_db
    return 1.0, rms_db, pk_db


class IncrementalUvrBuffer:
    """1-chunk incremental overlap-add UVR stem cache for snappy Worship hops.

    UVR_MDXNET_1_9703 runtime is quantized at ~5.9 s MDX chunks (~0.7 s for <=5.8 s vs ~1.5 s for
    6-11.5 s on CPU). On each hop <= 4.6 s, this separates only the newest 5.0 s (+ 0.5 s reflect
    right-pad = 5.5 s, 1 chunk) and Hann-crossfades over the previous tail so every frame older than
    0.5 s is replaced with genuine two-sided MDX separation — 2x faster with zero extra lag.
    """

    def __init__(self, sr=SAMPLE_RATE, chunk_core_sec=5.3, rpad_sec=0.5, fade_sec=0.4, max_step_sec=4.4):
        self.sr = int(sr)
        self.core_n = int(round(chunk_core_sec * self.sr))
        self.rpad_n = int(round(rpad_sec * self.sr))
        self.fade_n = int(round(fade_sec * self.sr))
        self.max_step_n = int(round(max_step_sec * self.sr))
        self._raw_stem = None
        self._last_t = None
        self._last_gain_db = 0.0
        self._last_in_rms_db = -100.0
        self._last_in_pk_db = -100.0
        self._last_uv_rms_db = -100.0
        self._last_full = False

    def reset(self):
        self._raw_stem = None
        self._last_t = None
        self._last_gain_db = 0.0
        self._last_in_rms_db = -100.0
        self._last_in_pk_db = -100.0
        self._last_uv_rms_db = -100.0
        self._last_full = False

    def last_raw_stem(self):
        return self._raw_stem

    def last_stats(self):
        return {
            "rawRmsDb": round(self._last_in_rms_db, 1),
            "rawPkDb": round(self._last_in_pk_db, 1),
            "uvGainDb": round(self._last_gain_db, 1),
            "uvRmsDb": round(self._last_uv_rms_db, 1),
            "uvFull": bool(self._last_full),
        }

    def isolate(self, sep, win_16k, t_audio, single_chunk_only=False):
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
            and (new_n + self.rpad_n + self.fade_n) <= self.core_n + 1
        )
        if not can_inc and single_chunk_only and n > self.core_n:
            # Stay strictly at 1 MDX chunk (never enter a 2-chunk uvFull -> qDrop -> step>max_step -> uvFull loop under K>=2).
            self._last_full = False
            core = x[-self.core_n:]
            g, rms_db, pk_db = _compute_uvr_gain(core)
            padded = np.pad(core, (0, self.rpad_n), mode="reflect")
            vc = _raw_uvr_16k(sep, padded * g if g > 1.0 else padded, sr=self.sr)
            if g > 1.0:
                vc = vc / g
            vc = vc[:self.core_n] if len(vc) >= self.core_n else np.pad(vc, (0, self.core_n - len(vc)))
            shifted = np.zeros(n, dtype=np.float32)
            core_start = n - self.core_n
            taper = min(self.fade_n, max(1, self.sr // 40))  # 25 ms taper if there is a zero gap
            if self._raw_stem is not None and 0 < new_n < n:
                prev = self._raw_stem
                prev_end = n - new_n
                take = min(len(prev), prev_end)
                if take > 0:
                    dest0_prev = prev_end - take
                    shifted[dest0_prev:prev_end] = prev[-take:]
                    if prev_end > core_start:
                        fn = min(self.fade_n, prev_end - core_start, self.core_n)
                        if fn > 0:
                            tt = np.linspace(0.0, 1.0, fn, dtype=np.float32)
                            w = 0.5 - 0.5 * np.cos(np.pi * tt)
                            shifted[core_start:core_start + fn] = (
                                shifted[core_start:core_start + fn] * (1.0 - w) + vc[:fn] * w
                            )
                            if self.core_n > fn:
                                shifted[core_start + fn:n] = vc[fn:]
                        else:
                            shifted[core_start:n] = vc
                    else:
                        # Short taper on both sides of the dropped gap to prevent FFT ringing
                        tp = min(taper, take, self.core_n)
                        if tp > 0:
                            tt = np.linspace(0.0, 1.0, tp, dtype=np.float32)
                            w = 0.5 - 0.5 * np.cos(np.pi * tt)
                            shifted[prev_end - tp:prev_end] *= (1.0 - w)
                            vc = vc.copy()
                            vc[:tp] *= w
                        shifted[core_start:n] = vc
                else:
                    shifted[core_start:n] = vc
            else:
                tp = min(taper, self.core_n)
                if tp > 0:
                    tt = np.linspace(0.0, 1.0, tp, dtype=np.float32)
                    w = 0.5 - 0.5 * np.cos(np.pi * tt)
                    vc = vc.copy()
                    vc[:tp] *= w
                shifted[core_start:n] = vc
            self._raw_stem = shifted
            self._last_t = float(t_audio)
        elif not can_inc:
            self._last_full = True
            g, rms_db, pk_db = _compute_uvr_gain(x)
            voc_raw = _raw_uvr_16k(sep, x * g if g > 1.0 else x, sr=self.sr)
            if g > 1.0:
                voc_raw = voc_raw / g
            if len(voc_raw) != n:
                voc_raw = voc_raw[:n] if len(voc_raw) > n else np.pad(voc_raw, (0, n - len(voc_raw)))
            self._raw_stem = voc_raw
            self._last_t = float(t_audio)
        else:
            self._last_full = False
            core = x[-self.core_n:]
            g, rms_db, pk_db = _compute_uvr_gain(core)
            padded = np.pad(core, (0, self.rpad_n), mode="reflect")
            vc = _raw_uvr_16k(sep, padded * g if g > 1.0 else padded, sr=self.sr)
            if g > 1.0:
                vc = vc / g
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
        self._last_in_rms_db = rms_db
        self._last_in_pk_db = pk_db
        self._last_gain_db = 20.0 * float(np.log10(max(g, 1.0)))
        uv_rms = float(np.sqrt(np.mean(self._raw_stem[-min(n, self.sr * 2):] ** 2))) if len(self._raw_stem) else 0.0
        self._last_uv_rms_db = 20.0 * float(np.log10(max(uv_rms, 1e-9)))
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
