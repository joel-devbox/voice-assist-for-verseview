"""
Two-Pass Offline Streaming ASR for Voice Assist for VerseVIEW:
  Pass 1 (Live Preview + Endpointing): sherpa-onnx streaming Zipformer int8 (CPU, ~50ms)
  Pass 2 (End-of-Utterance Self-Correction): persistent in-memory faster-whisper
         - Auto-selects small.en (CUDA float16, ~0.2s/utterance) when NVIDIA GPU is available
         - Falls back cleanly to base.en (CPU int8, ~0.8s/utterance) on CPU-only laptops

Emits JSONL events to stdout for the Node.js backend:
  {"type": "ready", "device": ..., "model": ...}
  {"type": "level", "rms": 0.04}
  {"type": "partial", "text": "...", "tAudio": 12.4, "tWall": 0.018}
  {"type": "final", "text": "...", "rawText": "...", "tAudio": 13.2, "tWall": 0.21}
"""
import argparse
from collections import deque
import ctypes
import glob
import json
import os
import queue
import re
import signal
import sys
import tempfile
import threading
import time
import wave

import numpy as np
import sounddevice as sd

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
if _THIS_DIR not in sys.path:
    sys.path.insert(0, _THIS_DIR)
from audio_sources import AudioSourceError, WavFileSource, create_audio_source, list_audio_sources

SAMPLE_RATE = 16000
BLOCK_SAMPLES = 3200  # 200 ms streaming frames
MAX_UTT_FRAMES = 40   # 8.0 seconds max per utterance buffer (split at lowest-energy frame in last 1s)
PRE_ROLL_FRAMES = 10  # 2.0s pre-roll so the first syllable/word is never clipped even with Zipformer lookahead
LIMITER_CEILING = 0.891  # -1 dBFS ceiling (10^(-1/20))


class HeadroomGain:
    """
    Headroom-safe running-RMS gain with a smooth tanh soft limiter capped at -1 dBFS (0.891).
    Prevents church PA / hot line-in clipping while lifting quiet speakers without pumping room noise.
    """

    def __init__(self, target_rms=0.12, max_gain=12.0, min_gain=0.5, ceiling=LIMITER_CEILING):
        self.target_rms = target_rms
        self.max_gain = max_gain
        self.min_gain = min_gain
        self.ceiling = ceiling
        self.gain = 2.0
        self.noise_rms = 0.002
        self.speech_rms = 0.06
        self.total_samples = 0
        self.clipped_samples = 0
        self.clipped_frames = 0
        self.total_frames = 0

    def process(self, raw):
        if raw is None or len(raw) == 0:
            return raw
        self.total_frames += 1
        self.total_samples += len(raw)
        raw_abs = np.abs(raw)
        raw_peak = float(np.max(raw_abs))
        rms = float(np.sqrt(np.mean(raw * raw)))

        # Track noise floor (slow) and speech level (medium) using a relative threshold
        # so quiet laptop mics (e.g. 5% Windows test volume, RMS ~0.005) still engage AGC like Chrome WebRTC
        speech_thresh = max(0.0025, self.noise_rms * 2.2)
        if rms < speech_thresh:
            self.noise_rms = 0.92 * self.noise_rms + 0.08 * max(rms, 1e-5)
        else:
            self.speech_rms = 0.85 * self.speech_rms + 0.15 * rms
            desired = self.target_rms / max(self.speech_rms, 1e-4)
            desired = max(self.min_gain, min(self.max_gain, desired))
            # Responsive attack upward for quiet mics, fast release downward for loud PA bursts
            alpha = 0.18 if desired > self.gain else 0.35
            self.gain = (1.0 - alpha) * self.gain + alpha * desired

        # Instant headroom clamp so peak never drives deep into limiter
        if raw_peak > 1e-5 and raw_peak * self.gain > self.ceiling:
            self.gain = max(self.min_gain, (self.ceiling * 0.95) / raw_peak)

        scaled = raw * self.gain
        # Soft limiter knee at 0.70, asymptote at ceiling (-1 dBFS = 0.891)
        knee = 0.70
        head = max(0.01, self.ceiling - knee)
        abs_s = np.abs(scaled)
        over = abs_s > knee
        if np.any(over):
            out = scaled.copy()
            out[over] = np.sign(scaled[over]) * (knee + head * np.tanh((abs_s[over] - knee) / head))
        else:
            out = scaled

        # Count raw input clipping (>=0.99)
        raw_clips = int(np.sum(raw_abs >= 0.99))
        if raw_clips > 0:
            self.clipped_samples += raw_clips
            self.clipped_frames += 1

        return out.astype(np.float32)

    def health(self, elapsed_sec):
        mins = max(elapsed_sec / 60.0, 1.0 / 60.0)
        clips_per_min = round(self.clipped_frames / mins, 2)
        snr_db = round(20.0 * float(np.log10(max(self.speech_rms, 1e-5) / max(self.noise_rms, 1e-5))), 1)
        return {
            "clipsPerMin": clips_per_min,
            "clippedFrames": self.clipped_frames,
            "snrDb": snr_db,
            "gain": round(self.gain, 3),
        }


# Priority-scheduling regex: utterances with any book name, number, chapter/verse cue run Pass-2 first
_PRIORITY_REF_RE = re.compile(
    r"\b(?:GENESIS|EXODUS|LEVITICUS|NUMBERS|DEUTERONOMY|JOSHUA|JUDGES|RUTH|SAMUEL|KINGS|CHRONICLES|"
    r"EZRA|NEHEMIAH|ESTHER|JOB|PSALMS?|PROVERBS?|ECCLESIASTES|SOLOMON|ISAIAH|JEREMIAH|LAMENTATIONS|"
    r"EZEKIEL|DANIEL|HOSEA|JOEL|AMOS|OBADIAH|JONAH|MICAH|NAHUM|HABAKKUK|ZEPHANIAH|HAGGAI|ZECHARIAH|"
    r"MALACHI|MATTHEW|MARK|LUKE|JOHN|ACTS|ROMANS|CORINTHIANS|GALATIANS|EPHESIANS|PHILIPPIANS|"
    r"COLOSSIANS|THESSALONIANS|TIMOTHY|TITUS|PHILEMON|HEBREWS|JAMES|PETER|JUDE|REVELATIONS?|"
    r"CHAPTER|VERSE|VERSES|BOOK|GOSPEL|SCRIPTURE|READ|TURN|OPEN|"
    r"ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|ELEVEN|TWELVE|THIRTEEN|FOURTEEN|FIFTEEN|"
    r"SIXTEEN|SEVENTEEN|EIGHTEEN|NINETEEN|TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY|"
    r"FIRST|SECOND|THIRD|\d+)\b",
    re.IGNORECASE,
)


def _is_priority_utterance(text):
    return bool(text and _PRIORITY_REF_RE.search(text))

# Lightweight regex hint for adaptive endpointing (0.4s silence after complete explicit reference)
_COMPLETE_REF_HINT_RE = re.compile(
    r"\b(?:GENESIS|EXODUS|LEVITICUS|NUMBERS|DEUTERONOMY|JOSHUA|JUDGES|RUTH|SAMUEL|KINGS|CHRONICLES|"
    r"EZRA|NEHEMIAH|ESTHER|JOB|PSALMS?|PROVERBS?|ECCLESIASTES|SOLOMON|ISAIAH|JEREMIAH|LAMENTATIONS|"
    r"EZEKIEL|DANIEL|HOSEA|JOEL|AMOS|OBADIAH|JONAH|MICAH|NAHUM|HABAKKUK|ZEPHANIAH|HAGGAI|ZECHARIAH|"
    r"MALACHI|MATTHEW|MARK|LUKE|JOHN|ACTS|ROMANS|CORINTHIANS|GALATIANS|EPHESIANS|PHILIPPIANS|"
    r"COLOSSIANS|THESSALONIANS|TIMOTHY|TITUS|PHILEMON|HEBREWS|JAMES|PETER|JUDE|REVELATIONS?)\b"
    r".{0,24}\b(?:VERSE|VERSES|\d+\s*:\s*\d+|\d+\s+\d+|"
    r"(?:ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|ELEVEN|TWELVE|THIRTEEN|FOURTEEN|FIFTEEN|"
    r"SIXTEEN|SEVENTEEN|EIGHTEEN|NINETEEN|TWENTY|THIRTY|FORTY|FIFTY)\s+"
    r"(?:ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|ELEVEN|TWELVE|THIRTEEN|FOURTEEN|FIFTEEN|"
    r"SIXTEEN|SEVENTEEN|EIGHTEEN|NINETEEN|TWENTY|THIRTY|FORTY|FIFTY))\b",
    re.IGNORECASE,
)


def _has_complete_ref_hint(text):
    return bool(text and _COMPLETE_REF_HINT_RE.search(text))


def _split_at_lowest_energy(utt_frames, tail_window=5):
    """Split utt_frames at the lowest-RMS frame in the last ~1s so long monologues don't cut mid-word."""
    if len(utt_frames) <= tail_window + 2:
        return utt_frames, []
    start = len(utt_frames) - tail_window
    min_idx = start
    min_rms = float("inf")
    for idx in range(start, len(utt_frames)):
        f = utt_frames[idx]
        rms = float(np.sqrt(np.mean(f * f))) if len(f) > 0 else 0.0
        if rms < min_rms:
            min_rms = rms
            min_idx = idx
    return utt_frames[: min_idx + 1], utt_frames[min_idx + 1 :]

HOTWORDS = [
    "GENESIS", "EXODUS", "LEVITICUS", "NUMBERS", "DEUTERONOMY", "JOSHUA", "JUDGES", "RUTH",
    "FIRST SAMUEL", "SECOND SAMUEL", "FIRST KINGS", "SECOND KINGS",
    "FIRST CHRONICLES", "SECOND CHRONICLES", "EZRA", "NEHEMIAH", "ESTHER", "JOB",
    "PSALM", "PSALMS", "PROVERBS", "ECCLESIASTES", "SONG OF SOLOMON",
    "ISAIAH", "JEREMIAH", "LAMENTATIONS", "EZEKIEL", "DANIEL", "HOSEA", "JOEL", "AMOS",
    "OBADIAH", "JONAH", "MICAH", "NAHUM", "HABAKKUK", "ZEPHANIAH", "HAGGAI", "ZECHARIAH", "MALACHI",
    "MATTHEW", "MARK", "LUKE", "JOHN", "ACTS", "ROMANS",
    "FIRST CORINTHIANS", "SECOND CORINTHIANS", "CORINTHIANS", "GALATIANS", "EPHESIANS",
    "PHILIPPIANS", "COLOSSIANS", "FIRST THESSALONIANS", "SECOND THESSALONIANS",
    "FIRST TIMOTHY", "SECOND TIMOTHY", "TITUS", "PHILEMON", "HEBREWS", "JAMES",
    "FIRST PETER", "SECOND PETER", "FIRST JOHN", "SECOND JOHN", "THIRD JOHN", "JUDE", "REVELATION",
    "CHAPTER", "VERSE", "VERSES", "BOOK OF", "GOSPEL OF",
]

BIBLE_HOTWORDS = (
    "Genesis Exodus Leviticus Numbers Deuteronomy Joshua Judges Ruth "
    "Samuel Kings Chronicles Ezra Nehemiah Esther Job Psalms Proverbs "
    "Ecclesiastes Song of Solomon Isaiah Jeremiah Lamentations Ezekiel Daniel "
    "Hosea Joel Amos Obadiah Jonah Micah Nahum Habakkuk Zephaniah Haggai "
    "Zechariah Malachi Matthew Mark Luke John Acts Romans Corinthians "
    "Galatians Ephesians Philippians Colossians Thessalonians Timothy Titus "
    "Philemon Hebrews James Peter Jude Revelation"
)

_emit_lock = threading.Lock()


def _set_keep_awake(active):
    """Prevent Windows idle throttling/sleep and EcoQoS E-core pinning ONLY while actively listening."""
    if os.name != "nt":
        return
    try:
        ES_CONTINUOUS = 0x80000000
        ES_SYSTEM_REQUIRED = 0x00000001
        flags = (ES_CONTINUOUS | ES_SYSTEM_REQUIRED) if active else ES_CONTINUOUS
        ctypes.windll.kernel32.SetThreadExecutionState(flags)
    except Exception:
        pass
    _set_power_throttling_optout(active)


def _set_power_throttling_optout(active):
    """Opt out of Windows EcoQoS execution-speed throttling and raise priority ONLY while listening."""
    if os.name != "nt":
        return False
    try:
        from ctypes import wintypes

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        k32.SetPriorityClass.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k32.SetPriorityClass.restype = wintypes.BOOL
        k32.SetProcessInformation.argtypes = [wintypes.HANDLE, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        k32.SetProcessInformation.restype = wintypes.BOOL

        class PROCESS_POWER_THROTTLING_STATE(ctypes.Structure):
            _fields_ = [
                ("Version", wintypes.ULONG),
                ("ControlMask", wintypes.ULONG),
                ("StateMask", wintypes.ULONG),
            ]

        h = k32.GetCurrentProcess()
        if active:
            # Version=1, ControlMask=PROCESS_POWER_THROTTLING_EXECUTION_SPEED(1), StateMask=0 (disable EcoQoS)
            st = PROCESS_POWER_THROTTLING_STATE(1, 1, 0)
            r1 = k32.SetProcessInformation(h, 4, ctypes.byref(st), ctypes.sizeof(st))
            r2 = k32.SetPriorityClass(h, 0x00008000)  # ABOVE_NORMAL_PRIORITY_CLASS
        else:
            # Restore OS-managed default throttling and NORMAL_PRIORITY_CLASS
            st = PROCESS_POWER_THROTTLING_STATE(1, 0, 0)
            r1 = k32.SetProcessInformation(h, 4, ctypes.byref(st), ctypes.sizeof(st))
            r2 = k32.SetPriorityClass(h, 0x00000020)  # NORMAL_PRIORITY_CLASS
        return bool(r1 and r2)
    except Exception:
        return False


def _get_physical_cores():
    """Return physical CPU core count on Windows without external dependencies."""
    logical = os.cpu_count() or 1
    if os.name != "nt":
        return max(1, logical // 2)
    try:
        from ctypes import wintypes

        class SYSTEM_LOGICAL_PROCESSOR_INFORMATION(ctypes.Structure):
            class _U(ctypes.Union):
                class _ProcessorCore(ctypes.Structure):
                    _fields_ = [("Flags", ctypes.c_ubyte)]

                class _NumaNode(ctypes.Structure):
                    _fields_ = [("NodeNumber", wintypes.DWORD)]

                class _Cache(ctypes.Structure):
                    _fields_ = [
                        ("Level", ctypes.c_ubyte),
                        ("Associativity", ctypes.c_ubyte),
                        ("LineSize", wintypes.WORD),
                        ("Size", wintypes.DWORD),
                        ("Type", ctypes.c_int),
                    ]

                _fields_ = [
                    ("ProcessorCore", _ProcessorCore),
                    ("NumaNode", _NumaNode),
                    ("Cache", _Cache),
                    ("Reserved", ctypes.c_ulonglong * 2),
                ]

            _fields_ = [
                ("ProcessorMask", ctypes.c_size_t),
                ("Relationship", ctypes.c_int),
                ("u", _U),
            ]

        buf_len = wintypes.DWORD(0)
        ctypes.windll.kernel32.GetLogicalProcessorInformation(None, ctypes.byref(buf_len))
        if buf_len.value == 0:
            return max(1, logical // 2)
        count = buf_len.value // ctypes.sizeof(SYSTEM_LOGICAL_PROCESSOR_INFORMATION)
        buf = (SYSTEM_LOGICAL_PROCESSOR_INFORMATION * count)()
        if ctypes.windll.kernel32.GetLogicalProcessorInformation(ctypes.byref(buf), ctypes.byref(buf_len)):
            cores = sum(1 for item in buf if item.Relationship == 0)
            if cores > 0:
                return cores
    except Exception:
        pass
    return max(1, logical // 2)


def _get_cpu_freq_mhz():
    """Return (avg_current_mhz, max_current_mhz, base_max_mhz) via Windows CallNtPowerInformation."""
    if os.name != "nt":
        return None, None, None
    try:
        from ctypes import wintypes

        class PROCESSOR_POWER_INFORMATION(ctypes.Structure):
            _fields_ = [
                ("Number", wintypes.ULONG),
                ("MaxMhz", wintypes.ULONG),
                ("CurrentMhz", wintypes.ULONG),
                ("MhzLimit", wintypes.ULONG),
                ("MaxIdleState", wintypes.ULONG),
                ("CurrentIdleState", wintypes.ULONG),
            ]

        n = os.cpu_count() or 1
        arr = (PROCESSOR_POWER_INFORMATION * n)()
        ret = ctypes.windll.powrprof.CallNtPowerInformation(11, None, 0, ctypes.byref(arr), ctypes.sizeof(arr))
        if ret == 0:
            curs = [int(a.CurrentMhz) for a in arr if a.CurrentMhz > 0]
            base = int(arr[0].MaxMhz) if arr[0].MaxMhz > 0 else None
            if curs:
                return round(sum(curs) / len(curs)), max(curs), base
    except Exception:
        pass
    return None, None, None


def _get_power_status():
    """Return Windows AC/battery & power-saver status."""
    if os.name != "nt":
        return {"onBattery": False, "batteryPercent": None, "powerSaver": False}
    try:
        class SYSTEM_POWER_STATUS(ctypes.Structure):
            _fields_ = [
                ("ACLineStatus", ctypes.c_ubyte),
                ("BatteryFlag", ctypes.c_ubyte),
                ("BatteryLifePercent", ctypes.c_ubyte),
                ("SystemStatusFlag", ctypes.c_ubyte),
                ("BatteryLifeTime", ctypes.c_ulong),
                ("BatteryFullLifeTime", ctypes.c_ulong),
            ]

        st = SYSTEM_POWER_STATUS()
        if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(st)):
            on_battery = st.ACLineStatus == 0
            pct = int(st.BatteryLifePercent) if st.BatteryLifePercent <= 100 else None
            power_saver = bool(st.SystemStatusFlag & 1)
            return {"onBattery": on_battery, "batteryPercent": pct, "powerSaver": power_saver}
    except Exception:
        pass
    return {"onBattery": False, "batteryPercent": None, "powerSaver": False}


def _get_process_rss_mb():
    """Return current process working-set RSS in MB on Windows."""
    if os.name != "nt":
        return None
    try:
        from ctypes import wintypes

        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        k32.K32GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
        k32.K32GetProcessMemoryInfo.restype = wintypes.BOOL
        pmc = PROCESS_MEMORY_COUNTERS()
        pmc.cb = ctypes.sizeof(pmc)
        if k32.K32GetProcessMemoryInfo(k32.GetCurrentProcess(), ctypes.byref(pmc), pmc.cb):
            return round(pmc.WorkingSetSize / (1024 * 1024), 1)
    except Exception:
        pass
    return None


def _set_cpu_affinity_cpus(cpu_ids):
    """Restrict process CPU affinity to an explicit list of logical CPU IDs."""
    if os.name != "nt" or not cpu_ids:
        return None
    try:
        from ctypes import wintypes

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        k32.SetProcessAffinityMask.argtypes = [wintypes.HANDLE, ctypes.c_size_t]
        k32.SetProcessAffinityMask.restype = wintypes.BOOL
        mask = 0
        for cid in cpu_ids:
            mask |= (1 << int(cid))
        if mask and k32.SetProcessAffinityMask(k32.GetCurrentProcess(), mask):
            return mask
    except Exception:
        pass
    return None


def _set_cpu_affinity_cores(max_cores):
    """Restrict process CPU affinity to `max_cores` logical/physical cores for weaker-hardware simulation."""
    if os.name != "nt" or not max_cores or max_cores <= 0:
        return None, []
    logical = os.cpu_count() or 1
    picked_ids = []
    for cpu_idx in range(0, logical, 2):
        if len(picked_ids) >= max_cores:
            break
        picked_ids.append(cpu_idx)
    for cpu_idx in range(1, logical, 2):
        if len(picked_ids) >= max_cores:
            break
        picked_ids.append(cpu_idx)
    mask = _set_cpu_affinity_cpus(picked_ids)
    return mask, picked_ids


PROTOCOL_VERSION = "1.0"


def emit(obj):
    if isinstance(obj, dict) and obj.get("type") in ("warm", "ready") and "protocolVersion" not in obj:
        obj = {**obj, "protocolVersion": PROTOCOL_VERSION}
    with _emit_lock:
        sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
        sys.stdout.flush()


def _preferred_hostapi_index():
    """Prefer Windows WASAPI (clean device names, no MME/DirectSound/WDM-KS duplicates)."""
    apis = sd.query_hostapis()
    for idx, a in enumerate(apis):
        if "wasapi" in a.get("name", "").lower() and a.get("default_input_device", -1) >= 0:
            return idx, a["default_input_device"]
    default_in = sd.default.device[0] if isinstance(sd.default.device, (list, tuple)) else sd.default.device
    for idx, a in enumerate(apis):
        if a.get("default_input_device", -1) >= 0:
            return idx, a["default_input_device"]
    return None, default_in


def list_input_devices():
    devices = sd.query_devices()
    pref_api, default_in = _preferred_hostapi_index()
    out = []
    seen_names = set()
    for idx, d in enumerate(devices):
        if d.get("max_input_channels", 0) <= 0:
            continue
        if pref_api is not None and d.get("hostapi") != pref_api:
            continue
        name = d["name"].strip()
        if name.lower() in seen_names:
            continue
        seen_names.add(name.lower())
        out.append({
            "id": idx,
            "name": name,
            "channels": int(d["max_input_channels"]),
            "sampleRate": int(d.get("default_samplerate", 16000)),
            "isDefault": idx == default_in,
        })
    return out


def load_token_set(tokens_path):
    toks = set()
    with open(tokens_path, "r", encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\r\n").split(" ")
            if parts and parts[0]:
                toks.add(parts[0])
    return toks


def encode_phrase_to_bpe(phrase, token_set):
    pieces = []
    for word in phrase.strip().upper().split():
        s = "\u2581" + word
        i = 0
        while i < len(s):
            matched = None
            for end in range(len(s), i, -1):
                sub = s[i:end]
                if sub in token_set:
                    matched = sub
                    break
            if matched is None:
                return None
            pieces.append(matched)
            i += len(matched)
    return " ".join(pieces)


def find_onnx(model_dir, prefix):
    int8 = glob.glob(os.path.join(model_dir, f"{prefix}*.int8.onnx"))
    if int8:
        return int8[0]
    normal = glob.glob(os.path.join(model_dir, f"{prefix}*.onnx"))
    if normal:
        return normal[0]
    raise FileNotFoundError(f"Could not find {prefix}*.onnx in {model_dir}")


def build_recognizer(model_dir, threads, hotwords_score):
    import sherpa_onnx

    encoder = find_onnx(model_dir, "encoder")
    decoder = find_onnx(model_dir, "decoder")
    joiner = find_onnx(model_dir, "joiner")
    tokens = os.path.join(model_dir, "tokens.txt")

    token_set = load_token_set(tokens)
    hw_fd, hw_path = tempfile.mkstemp(prefix="vv_hotwords_", suffix=".txt")
    with os.fdopen(hw_fd, "w", encoding="utf-8") as f:
        for w in HOTWORDS:
            enc = encode_phrase_to_bpe(w, token_set)
            if enc:
                f.write(enc + "\n")

    recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens=tokens,
        encoder=encoder,
        decoder=decoder,
        joiner=joiner,
        num_threads=threads,
        sample_rate=SAMPLE_RATE,
        feature_dim=80,
        enable_endpoint_detection=True,
        rule1_min_trailing_silence=2.0,
        rule2_min_trailing_silence=0.60,
        rule3_min_utterance_length=7.5,
        decoding_method="modified_beam_search",
        hotwords_file=hw_path,
        hotwords_score=hotwords_score,
        provider="cpu",
    )
    return recognizer, hw_path


def build_parakeet_refiner(parakeet_dir, threads):
    """Load NVIDIA Parakeet-TDT 0.6B v2 (int8) in sherpa-onnx on CPU (~2.5s load, ~0.44s p50)."""
    import sherpa_onnx

    if not os.path.isdir(parakeet_dir):
        return None, None
    try:
        encoder = find_onnx(parakeet_dir, "encoder")
        decoder = find_onnx(parakeet_dir, "decoder")
        joiner = find_onnx(parakeet_dir, "joiner")
        tokens = os.path.join(parakeet_dir, "tokens.txt")
        rec = sherpa_onnx.OfflineRecognizer.from_transducer(
            tokens=tokens,
            encoder=encoder,
            decoder=decoder,
            joiner=joiner,
            num_threads=max(1, threads),
            sample_rate=SAMPLE_RATE,
            feature_dim=80,
            decoding_method="greedy_search",
            model_type="nemo_transducer",
            provider="cpu",
        )
        return ("parakeet", rec), "Two-Pass Offline (Zipformer + Parakeet-TDT CPU)"
    except Exception as e:
        sys.stderr.write(f"[Pass2] Parakeet init failed ({e})\n")
        return None, None


def build_refiner(cache_dir, threads, cpu_only=False, model_override=None, refiner_mode="parakeet", parakeet_dir=None):
    """Load persistent in-memory Pass-2 refiner (Parakeet-TDT CPU or faster-whisper)."""
    if refiner_mode == "none":
        return None, "Offline Zipformer (CPU)"

    if refiner_mode in ("parakeet", "auto") and parakeet_dir:
        p_ref, p_label = build_parakeet_refiner(parakeet_dir, threads)
        if p_ref is not None:
            return p_ref, p_label
        if refiner_mode == "parakeet":
            sys.stderr.write("[Pass2] Parakeet model not found; falling back to Pass-1 only.\n")
            return None, "Offline Zipformer (CPU)"

    os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

    try:
        import ctranslate2
        from faster_whisper import WhisperModel
    except Exception as e:
        sys.stderr.write(f"[Pass2] faster-whisper unavailable ({e}); running Pass-1 only.\n")
        return None, "Offline Zipformer (CPU)"

    os.makedirs(cache_dir, exist_ok=True)
    has_cuda = (not cpu_only) and (os.environ.get("CUDA_VISIBLE_DEVICES") != "-1") and (ctranslate2.get_cuda_device_count() > 0)

    candidates = []
    if has_cuda:
        candidates.append((model_override or "small.en", "cuda", "float16"))
    candidates.append((model_override or "base.en", "cpu", "int8"))

    for model_name, device, compute in candidates:
        for local_only in (True, False):
            try:
                m = WhisperModel(
                    model_name,
                    device=device,
                    compute_type=compute,
                    cpu_threads=max(4, threads),
                    download_root=cache_dir,
                    local_files_only=local_only,
                )
                # Warm up with 0.5s silence to verify CUDA DLLs & prime kernels
                list(m.transcribe(
                    np.zeros(SAMPLE_RATE // 2, dtype=np.float32),
                    language="en",
                    beam_size=1,
                    condition_on_previous_text=False,
                )[0])
                tag = "GPU" if device == "cuda" else "CPU"
                return ("whisper", m), f"Two-Pass Offline (Zipformer + Whisper {model_name} {tag})"
            except Exception as e:
                if local_only:
                    continue
                sys.stderr.write(f"[Pass2] Failed to init {model_name} on {device}: {e}\n")
                break

    return None, "Offline Zipformer (CPU)"


def refine_utterance(refiner, audio_np, raw_text):
    """Run Pass-2 full-utterance refinement on buffered PCM audio."""
    if refiner is None or audio_np is None or len(audio_np) < SAMPLE_RATE // 4:
        return raw_text, 0.0
    kind, model = refiner if isinstance(refiner, tuple) else ("whisper", refiner)
    t0 = time.perf_counter()
    try:
        peak = float(np.max(np.abs(audio_np)))
        if peak < 0.0015:
            return "", 0.0
        gain = min(12.0, 0.85 / peak)
        if gain > 1.05:
            audio_np = np.clip(audio_np * gain, -1.0, 1.0).astype(np.float32)

        if kind == "parakeet":
            s = model.create_stream()
            s.accept_waveform(SAMPLE_RATE, audio_np)
            model.decode_stream(s)
            refined = s.result.text.strip()
            dt = time.perf_counter() - t0
            return (refined if refined else ""), dt

        segs, _ = model.transcribe(
            audio_np,
            language="en",
            beam_size=1,
            vad_filter=True,
            vad_parameters={"threshold": 0.30},
            condition_on_previous_text=False,
            no_speech_threshold=0.65,
            compression_ratio_threshold=2.2,
            no_repeat_ngram_size=3,
            repetition_penalty=1.1,
        )
        refined = " ".join(s.text.strip() for s in segs if s.text and s.text.strip()).strip()
        dt = time.perf_counter() - t0
        # If Whisper VAD detected no speech (silence/fan hum), drop it — never fall back to Zipformer ghost words like "AND"
        if not refined:
            return "", dt
        # Guard against rare Whisper consecutive-repetition hallucinations on music/cheering
        low = refined.lower()
        if "verse, verse" in low or "verse verse" in low:
            return "", dt
        return refined, dt
    except Exception as e:
        sys.stderr.write(f"[Pass2] transcribe error: {e}\n")
        return raw_text, time.perf_counter() - t0


def resolve_device(device_arg):
    if device_arg is None or str(device_arg).strip() == "" or str(device_arg).lower() == "default":
        _, default_in = _preferred_hostapi_index()
        return default_in if (default_in is not None and default_in >= 0) else None
    if str(device_arg).isdigit():
        return int(device_arg)
    needle = str(device_arg).lower()
    for d in list_input_devices():
        if needle in d["name"].lower():
            return d["id"]
    return None


def run_wav_replay(recognizer, refiner, model_label, wav_path, realtime=False):
    wf = wave.open(wav_path, "rb")
    sr = wf.getframerate()
    stream = recognizer.create_stream()
    frame_samples = int(sr * 0.2)
    processed = 0
    last_partial = ""
    pre_roll = deque(maxlen=PRE_ROLL_FRAMES)
    utt_frames = []
    in_speech = False

    emit({"type": "ready", "device": f"wav:{os.path.basename(wav_path)}", "model": model_label})
    while True:
        data = wf.readframes(frame_samples)
        if not data:
            break
        samples = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
        processed += len(samples)
        t_audio = processed / float(sr)

        t0 = time.perf_counter()
        stream.accept_waveform(sr, samples)
        while recognizer.is_ready(stream):
            recognizer.decode_stream(stream)
        text = recognizer.get_result(stream).strip()
        is_ep = recognizer.is_endpoint(stream)
        dt = time.perf_counter() - t0

        if text and not in_speech:
            in_speech = True
            utt_frames = list(pre_roll)
        if in_speech:
            if len(utt_frames) < MAX_UTT_FRAMES:
                utt_frames.append(samples)
        else:
            pre_roll.append(samples)

        if is_ep:
            if text:
                audio_np = np.concatenate(utt_frames) if utt_frames else None
                refined, dt_ref = refine_utterance(refiner, audio_np, text)
                if refined:
                    emit({
                        "type": "final",
                        "text": refined,
                        "rawText": text,
                        "tAudio": round(t_audio, 3),
                        "tWall": round(dt + dt_ref, 4),
                    })
            recognizer.reset(stream)
            last_partial = ""
            pre_roll = deque(utt_frames[-2:], maxlen=PRE_ROLL_FRAMES) if utt_frames else deque(maxlen=PRE_ROLL_FRAMES)
            utt_frames = []
            in_speech = False
        elif text and text != last_partial:
            last_partial = text
            emit({"type": "partial", "text": text, "tAudio": round(t_audio, 3), "tWall": round(dt, 4)})

        if realtime:
            sleep_s = max(0.0, 0.2 - dt)
            if sleep_s > 0:
                time.sleep(sleep_s)

    stream.accept_waveform(sr, np.zeros(int(sr * 0.6), dtype=np.float32))
    stream.input_finished()
    while recognizer.is_ready(stream):
        recognizer.decode_stream(stream)
    tail = recognizer.get_result(stream).strip()
    if tail:
        audio_np = np.concatenate(utt_frames) if utt_frames else None
        refined, dt_ref = refine_utterance(refiner, audio_np, tail)
        emit({
            "type": "final",
            "text": refined,
            "rawText": tail,
            "tAudio": round(processed / float(sr), 3),
            "tWall": round(dt_ref, 4),
        })
    wf.close()


def run_wav_concurrent_replay(
    recognizer,
    refiner,
    model_label,
    wav_path,
    realtime=True,
    max_sec=None,
    p1_threads=1,
    p2_threads=4,
    deadline_sec=1.5,
    power_optout=True,
    affinity_cores=None,
    affinity_cpu_ids=None,
    priority_schedule=True,
):
    """
    Replay a WAV file through the EXACT same concurrent two-thread architecture as live mic:
      - Producer thread pushes 200 ms frames at 1x real-time speed into audio_q(maxsize=25)
      - Main thread runs Pass-1 Zipformer and enqueues utterances into refine_q(maxsize=2)
      - refiner_worker thread runs Pass-2 concurrently with priority + deadline scheduling and logs full latency split
    """
    if power_optout:
        _set_keep_awake(True)
    wav_src = WavFileSource(wav_path=wav_path, realtime=realtime, max_sec=max_sec)
    wav_src.open()
    sr = wav_src.capture_sr

    audio_q = queue.Queue(maxsize=25)
    refine_q = queue.Queue(maxsize=2)
    stop_flag = [False]
    gain_ctrl = HeadroomGain()
    t_run_start = time.perf_counter()
    power_start = _get_power_status()

    avg_mhz, max_mhz, base_mhz = _get_cpu_freq_mhz()
    emit({
        "type": "telemetry",
        "mode": "wav_concurrent_realtime" if realtime else "wav_concurrent_fast",
        "physicalCores": _get_physical_cores(),
        "logicalCores": os.cpu_count() or 1,
        "affinityCores": affinity_cores,
        "affinityCpuIds": affinity_cpu_ids,
        "prioritySchedule": priority_schedule,
        "cpuAvgMhz": avg_mhz,
        "cpuMaxMhz": max_mhz,
        "cpuBaseMhz": base_mhz,
        "power": power_start,
        "rssMb": _get_process_rss_mb(),
        "p1Threads": p1_threads,
        "p2Threads": p2_threads,
        "deadlineSec": deadline_sec,
        "powerOptout": power_optout,
        "ompNumThreads": os.environ.get("OMP_NUM_THREADS"),
        "ompWaitPolicy": os.environ.get("OMP_WAIT_POLICY"),
    })
    emit({
        "type": "ready",
        "device": f"wav-rt:{os.path.basename(wav_path)}",
        "sourceType": wav_src.source_type,
        "sourceLabel": wav_src.label(),
        "model": model_label,
    })

    def refiner_worker():
        measured_rtf = 0.14
        while True:
            try:
                item = refine_q.get(timeout=0.25)
            except queue.Empty:
                if stop_flag[0]:
                    break
                continue
            if item is None:
                break
            audio_np, raw_text, t_audio, t_speech_end, ep_reason, is_prio, t_enq = item
            q_wait = time.perf_counter() - t_enq
            ep_wait = max(0.0, t_audio - t_speech_end)
            audio_dur = len(audio_np) / float(SAMPLE_RATE) if audio_np is not None else 0.0
            est_total = q_wait + audio_dur * measured_rtf

            # Priority scheduling: non-reference casual speech skips Pass-2 when CPU is tight or queue has work
            if priority_schedule and (not is_prio) and ((not refine_q.empty()) or measured_rtf > 0.18 or est_total > deadline_sec * 0.75):
                emit({
                    "type": "final",
                    "text": raw_text,
                    "rawText": raw_text,
                    "tAudio": round(t_audio, 3),
                    "tSpeechEnd": round(t_speech_end, 3),
                    "epWaitSec": round(ep_wait, 4),
                    "epReason": ep_reason,
                    "tWallElapsed": round(time.perf_counter() - t_run_start, 4),
                    "tWall": round(q_wait, 4),
                    "queueWaitSec": round(q_wait, 4),
                    "audioDurSec": round(audio_dur, 3),
                    "rssMb": _get_process_rss_mb(),
                    "skippedLowPriority": True,
                })
                continue

            if deadline_sec and deadline_sec > 0 and est_total > deadline_sec:
                emit({
                    "type": "final",
                    "text": raw_text,
                    "rawText": raw_text,
                    "tAudio": round(t_audio, 3),
                    "tSpeechEnd": round(t_speech_end, 3),
                    "epWaitSec": round(ep_wait, 4),
                    "epReason": ep_reason,
                    "tWallElapsed": round(time.perf_counter() - t_run_start, 4),
                    "tWall": round(q_wait, 4),
                    "queueWaitSec": round(q_wait, 4),
                    "audioDurSec": round(audio_dur, 3),
                    "estTotalSec": round(est_total, 4),
                    "rssMb": _get_process_rss_mb(),
                    "skipped": True,
                })
                continue
            refined, dt_ref = refine_utterance(refiner, audio_np, raw_text)
            if not refined:
                continue
            rtf = (dt_ref / audio_dur) if audio_dur > 0 else 0.0
            if audio_dur >= 0.8 and rtf > 0:
                measured_rtf = max(0.05, min(2.0, 0.7 * measured_rtf + 0.3 * rtf))
            total_s = q_wait + dt_ref
            cur_avg_mhz, cur_max_mhz, _ = _get_cpu_freq_mhz()
            emit({
                "type": "final",
                "text": refined,
                "rawText": raw_text,
                "tAudio": round(t_audio, 3),
                "tSpeechEnd": round(t_speech_end, 3),
                "epWaitSec": round(ep_wait, 4),
                "epReason": ep_reason,
                "tWallElapsed": round(time.perf_counter() - t_run_start, 4),
                "tWall": round(total_s, 4),
                "queueWaitSec": round(q_wait, 4),
                "decodeSec": round(dt_ref, 4),
                "audioDurSec": round(audio_dur, 3),
                "rtf": round(rtf, 4),
                "rssMb": _get_process_rss_mb(),
                "cpuAvgMhz": cur_avg_mhz,
                "cpuMaxMhz": cur_max_mhz,
            })

    def producer():
        frame_idx = 0
        try:
            while True:
                frame = wav_src.read_frame()
                if frame is None:
                    break
                raw, p2_chunk = frame
                p1_chunk = gain_ctrl.process(raw)
                frame_idx += 1
                if realtime:
                    try:
                        audio_q.put_nowait((p1_chunk, p2_chunk, frame_idx * 0.2))
                    except queue.Full:
                        try:
                            audio_q.get_nowait()
                            audio_q.put_nowait((p1_chunk, p2_chunk, frame_idx * 0.2))
                        except queue.Empty:
                            pass
                else:
                    audio_q.put((p1_chunk, p2_chunk, frame_idx * 0.2))
        finally:
            wav_src.close()
            audio_q.put(None)

    worker_thread = threading.Thread(target=refiner_worker, daemon=True)
    prod_thread = threading.Thread(target=producer, daemon=True)
    worker_thread.start()
    prod_thread.start()

    stream = recognizer.create_stream()
    last_partial = ""
    last_text_change_t = 0.0
    stable_frames = 0
    pre_roll = deque(maxlen=PRE_ROLL_FRAMES)
    utt_frames = []
    in_speech = False
    p1_dts = []
    overflows = 0

    while True:
        item = audio_q.get()
        if item is None:
            break
        p1_samples, p2_samples, t_audio = item

        t0 = time.perf_counter()
        stream.accept_waveform(sr, p1_samples)
        while recognizer.is_ready(stream):
            recognizer.decode_stream(stream)
        text = recognizer.get_result(stream).strip()
        is_ep = recognizer.is_endpoint(stream)
        dt = time.perf_counter() - t0
        p1_dts.append(dt)

        if text and text == last_partial:
            stable_frames += 1
        else:
            stable_frames = 0
            if text:
                last_text_change_t = t_audio

        if text and not in_speech:
            in_speech = True
            utt_frames = list(pre_roll)
        if in_speech:
            utt_frames.append(p2_samples)
        else:
            pre_roll.append(p2_samples)

        # Adaptive endpointing: close after 0.4s (2 frames) ONLY when a complete explicit reference
        # parses AND the current frame is actually quiet (prevents slicing mid-number on noisy PA audio)
        ep_reason = "normal" if is_ep else None
        p2_rms = float(np.sqrt(np.mean(p2_samples * p2_samples))) if len(p2_samples) > 0 else 0.0
        if not is_ep and text and stable_frames >= 2 and p2_rms < 0.03 and _has_complete_ref_hint(text):
            is_ep = True
            ep_reason = "adaptive_0.4s"

        # Cap utterance length at MAX_UTT_FRAMES (8.0s), splitting at lowest-energy frame in last 1s
        forced_split_tail = []
        if not is_ep and in_speech and len(utt_frames) >= MAX_UTT_FRAMES:
            utt_frames, forced_split_tail = _split_at_lowest_energy(utt_frames, tail_window=5)
            is_ep = True
            ep_reason = "cap_8s_split"

        if is_ep:
            if text:
                t_sp_end = last_text_change_t if last_text_change_t > 0 else t_audio
                audio_np = np.concatenate(utt_frames) if utt_frames else None
                if refiner is not None and audio_np is not None:
                    emit({
                        "type": "partial",
                        "text": f"{text} ...",
                        "stable": True,
                        "epReason": ep_reason,
                        "tAudio": round(t_audio, 3),
                        "tSpeechEnd": round(t_sp_end, 3),
                        "tWallElapsed": round(time.perf_counter() - t_run_start, 4),
                        "tWall": round(dt, 4),
                    })
                    t_enq = time.perf_counter()
                    is_prio = _is_priority_utterance(text)
                    try:
                        refine_q.put_nowait((audio_np, text, t_audio, t_sp_end, ep_reason, is_prio, t_enq))
                    except queue.Full:
                        overflows += 1
                        try:
                            _old_audio, old_text, old_t, old_sp_end, old_ep_r, _old_prio, _old_enq = refine_q.get_nowait()
                            emit({
                                "type": "final",
                                "text": old_text,
                                "rawText": old_text,
                                "tAudio": round(old_t, 3),
                                "tSpeechEnd": round(old_sp_end, 3),
                                "epReason": old_ep_r,
                                "tWallElapsed": round(time.perf_counter() - t_run_start, 4),
                                "tWall": 0.0,
                                "overflow": True,
                            })
                            refine_q.put_nowait((audio_np, text, t_audio, t_sp_end, ep_reason, is_prio, t_enq))
                        except queue.Empty:
                            pass
                else:
                    emit({
                        "type": "final",
                        "text": text,
                        "tAudio": round(t_audio, 3),
                        "tSpeechEnd": round(t_sp_end, 3),
                        "epReason": ep_reason,
                        "tWallElapsed": round(time.perf_counter() - t_run_start, 4),
                        "tWall": round(dt, 4),
                    })
            recognizer.reset(stream)
            last_partial = ""
            last_text_change_t = 0.0
            stable_frames = 0
            # Keep last 2 frames in pre_roll on normal/adaptive endpoints so next utterance's first word is never clipped
            if forced_split_tail:
                utt_frames = list(forced_split_tail)
                in_speech = True
                pre_roll.clear()
            else:
                pre_roll = deque(utt_frames[-2:], maxlen=PRE_ROLL_FRAMES) if utt_frames else deque(maxlen=PRE_ROLL_FRAMES)
                utt_frames = []
                in_speech = False
        elif text and text != last_partial:
            last_partial = text
            emit({
                "type": "partial",
                "text": text,
                "tAudio": round(t_audio, 3),
                "tSpeechEnd": round(last_text_change_t, 3),
                "tWallElapsed": round(time.perf_counter() - t_run_start, 4),
                "tWall": round(dt, 4),
            })

    # Drain Pass-2 cleanly
    stop_flag[0] = True
    refine_q.put(None)
    prod_thread.join(timeout=2.0)
    worker_thread.join(timeout=60.0)
    wav_src.close()
    power_end = _get_power_status()
    wall_total = time.perf_counter() - t_run_start
    if power_optout:
        _set_keep_awake(False)

    if p1_dts:
        p1_sorted = sorted(p1_dts)
        emit({
            "type": "summary",
            "p1Frames": len(p1_dts),
            "p1AvgMs": round((sum(p1_dts) / len(p1_dts)) * 1000, 2),
            "p1P95Ms": round(p1_sorted[int(0.95 * (len(p1_sorted) - 1))] * 1000, 2),
            "p1MaxMs": round(p1_sorted[-1] * 1000, 2),
            "p2Overflows": overflows,
            "wallTotalSec": round(wall_total, 2),
            "rssEndMb": _get_process_rss_mb(),
            "audioHealth": gain_ctrl.health(wall_total),
            "powerStart": power_start,
            "powerEnd": power_end,
        })


def run_live_mic(recognizer, refiner_loader, device_arg, watch_stdin=False, source_type="mic", max_sec=None):
    source = create_audio_source(source_type=source_type, device_arg=device_arg)

    # Bounded queues: never build an unbounded backlog
    refine_q = queue.Queue(maxsize=2)
    stop_flag = [False]
    refiner_state = {"model": None, "label": "Offline Zipformer (CPU)"}
    gain_ctrl = HeadroomGain()

    def handle_sig(_sig, _frame):
        stop_flag[0] = True

    signal.signal(signal.SIGINT, handle_sig)
    signal.signal(signal.SIGTERM, handle_sig)

    if watch_stdin:
        # Parent-death watchdog: if Node.js exits, crashes, or is force-closed,
        # Windows closes our stdin pipe -> EOF -> release mic & exit immediately.
        def stdin_watchdog():
            try:
                while not stop_flag[0]:
                    data = sys.stdin.read(1)
                    if data == "":
                        break
            except Exception:
                pass
            stop_flag[0] = True

        threading.Thread(target=stdin_watchdog, daemon=True).start()

    def refiner_worker():
        if refiner_loader is not None:
            model, label = refiner_loader()
            if not stop_flag[0] and model is not None:
                refiner_state["model"] = model
                refiner_state["label"] = label
                emit({"type": "ready", "device": dev_name, "model": label})
        while not stop_flag[0]:
            try:
                item = refine_q.get(timeout=0.25)
            except queue.Empty:
                continue
            if item is None:
                break
            audio_np, raw_text, t_audio = item
            refined, dt_ref = refine_utterance(refiner_state["model"], audio_np, raw_text)
            if not refined:
                continue
            emit({
                "type": "final",
                "text": refined,
                "rawText": raw_text,
                "tAudio": round(t_audio, 3),
                "tWall": round(dt_ref, 4),
            })

    worker_thread = threading.Thread(target=refiner_worker, daemon=True)
    worker_thread.start()

    native_sr = int(round(dev_info.get("default_samplerate", SAMPLE_RATE))) if isinstance(dev_info, dict) else SAMPLE_RATE
    # Prefer 16 kHz directly if supported; otherwise open at device's native rate (e.g. 48 kHz WASAPI) and resample
    capture_sr = SAMPLE_RATE
    try:
        sd.check_input_settings(device=dev_id, samplerate=SAMPLE_RATE, channels=1, dtype="float32")
    except Exception:
        capture_sr = native_sr
    capture_block = int(round(capture_sr * 0.2))

    def callback(indata, frames, time_info, status):
        chunk = indata[:, 0].copy()
        if capture_sr != SAMPLE_RATE and len(chunk) > 0:
            if capture_sr % SAMPLE_RATE == 0:
                factor = capture_sr // SAMPLE_RATE
                n = len(chunk) // factor
                if n > 0:
                    chunk = chunk[: n * factor].reshape(n, factor).mean(axis=1).astype(np.float32)
            else:
                target_len = max(1, int(round(len(chunk) * SAMPLE_RATE / float(capture_sr))))
                xp = np.linspace(0.0, 1.0, len(chunk), endpoint=False)
                x_new = np.linspace(0.0, 1.0, target_len, endpoint=False)
                chunk = np.interp(x_new, xp, chunk).astype(np.float32)
        try:
            audio_q.put_nowait(chunk)
        except queue.Full:
            try:
                audio_q.get_nowait()
                audio_q.put_nowait(chunk)
            except queue.Empty:
                pass

    stream = recognizer.create_stream()
    last_partial = ""
    last_level_emit = 0.0
    t_start = time.monotonic()
    pre_roll = deque(maxlen=PRE_ROLL_FRAMES)
    utt_frames = []
    in_speech = False

    initial_label = "Zipformer Live (loading Pass-2...)" if refiner_loader is not None else "Offline Zipformer (CPU)"
    try:
        source.open()
        capture_sr = source.capture_sr
        emit({
            "type": "ready",
            "device": source.device_name,
            "sourceType": source.source_type,
            "sourceLabel": source.label(),
            "model": initial_label,
        })
        while not stop_flag[0]:
            if max_sec is not None and (time.monotonic() - t_start) >= max_sec:
                break
            frame = source.read_frame(timeout=0.25)
            if frame is None:
                new_lbl = source.check_device_change()
                if new_lbl:
                    capture_sr = source.capture_sr
                    emit({
                        "type": "ready",
                        "device": source.device_name,
                        "sourceType": source.source_type,
                        "sourceLabel": new_lbl,
                        "model": refiner_state["label"],
                    })
                continue
            raw_chunk, samples = frame
            p1_samples = gain_ctrl.process(raw_chunk)

            now_mono = time.monotonic()
            t_audio = now_mono - t_start
            rms = float(np.sqrt(np.mean(p1_samples * p1_samples))) if len(p1_samples) > 0 else 0.0
            if now_mono - last_level_emit >= 0.2:
                last_level_emit = now_mono
                emit({"type": "level", "rms": round(rms, 4), "audioHealth": gain_ctrl.health(max(1.0, t_audio))})

            t0 = time.perf_counter()
            stream.accept_waveform(capture_sr, p1_samples)
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)
            text = recognizer.get_result(stream).strip()
            is_ep = recognizer.is_endpoint(stream)
            dt = time.perf_counter() - t0

            if text and not in_speech:
                in_speech = True
                utt_frames = list(pre_roll)
            if in_speech:
                if len(utt_frames) < MAX_UTT_FRAMES:
                    utt_frames.append(samples)
            else:
                pre_roll.append(samples)

            if is_ep:
                if text:
                    audio_np = np.concatenate(utt_frames) if utt_frames else None
                    if refiner_state["model"] is not None and audio_np is not None:
                        emit({
                            "type": "partial",
                            "text": f"{text} ...",
                            "tAudio": round(t_audio, 3),
                            "tWall": round(dt, 4),
                        })
                        try:
                            refine_q.put_nowait((audio_np, text, t_audio))
                        except queue.Full:
                            try:
                                refine_q.get_nowait()
                                refine_q.put_nowait((audio_np, text, t_audio))
                            except queue.Empty:
                                pass
                    else:
                        emit({
                            "type": "final",
                            "text": text,
                            "tAudio": round(t_audio, 3),
                            "tWall": round(dt, 4),
                        })
                recognizer.reset(stream)
                last_partial = ""
                pre_roll = deque(utt_frames[-2:], maxlen=PRE_ROLL_FRAMES) if utt_frames else deque(maxlen=PRE_ROLL_FRAMES)
                utt_frames = []
                in_speech = False
            elif text and text != last_partial:
                last_partial = text
                emit({
                    "type": "partial",
                    "text": text,
                    "tAudio": round(t_audio, 3),
                    "tWall": round(dt, 4),
                })
    except AudioSourceError as exc:
        emit({"type": "error", "error": str(exc)})
        raise SystemExit(1)
    finally:
        source.close()

    try:
        refine_q.put_nowait(None)
    except queue.Full:
        pass
    worker_thread.join(timeout=10.0)


def run_standby_daemon(recognizer, refiner_loader, deadline_sec=1.5, priority_schedule=True):
    """
    Pre-warmed standby daemon: loads Zipformer + faster-whisper into RAM immediately
    WITHOUT opening the microphone. Opens/closes the mic in <100ms on stdin JSON commands:
      {"cmd": "start", "device": "default"}
      {"cmd": "stop"}
      {"cmd": "quit"}
    Automatically closes mic and exits on stdin EOF (parent Node process exit/crash).
    """
    shutdown_flag = [False]
    refine_q = queue.Queue(maxsize=2)
    refiner_state = {
        "model": None,
        "label": "Zipformer Live (loading Pass-2 refiner...)" if refiner_loader else "Offline Zipformer (CPU)",
    }

    def handle_sig(_sig, _frame):
        shutdown_flag[0] = True

    signal.signal(signal.SIGINT, handle_sig)
    signal.signal(signal.SIGTERM, handle_sig)

    cmd_q = queue.Queue()
    mic_active = [False]
    mic_stop = threading.Event()

    def refiner_worker():
        measured_rtf = 0.14
        if refiner_loader is not None:
            try:
                model, label = refiner_loader()
                if not shutdown_flag[0] and model is not None:
                    refiner_state["model"] = model
                    refiner_state["label"] = label
                    emit({"type": "warm", "model": label, "power": _get_power_status()})
            finally:
                if not mic_active[0]:
                    _set_power_throttling_optout(False)
        else:
            if not mic_active[0]:
                _set_power_throttling_optout(False)
        while not shutdown_flag[0]:
            try:
                item = refine_q.get(timeout=0.25)
            except queue.Empty:
                continue
            if item is None:
                break
            audio_np, raw_text, t_audio, is_prio, t_enq = item
            if not mic_active[0]:
                continue
            q_wait = time.perf_counter() - t_enq
            audio_dur = len(audio_np) / float(SAMPLE_RATE) if audio_np is not None else 0.0
            est_total = q_wait + audio_dur * measured_rtf
            if priority_schedule and (not is_prio) and ((not refine_q.empty()) or measured_rtf > 0.18 or est_total > deadline_sec * 0.75):
                emit({
                    "type": "final",
                    "text": raw_text,
                    "rawText": raw_text,
                    "tAudio": round(t_audio, 3),
                    "tWall": round(q_wait, 4),
                    "queueWaitSec": round(q_wait, 4),
                    "audioDurSec": round(audio_dur, 3),
                    "skippedLowPriority": True,
                })
                continue
            if deadline_sec and deadline_sec > 0 and est_total > deadline_sec:
                emit({
                    "type": "final",
                    "text": raw_text,
                    "rawText": raw_text,
                    "tAudio": round(t_audio, 3),
                    "tWall": round(q_wait, 4),
                    "queueWaitSec": round(q_wait, 4),
                    "audioDurSec": round(audio_dur, 3),
                    "estTotalSec": round(est_total, 4),
                    "skipped": True,
                })
                continue
            refined, dt_ref = refine_utterance(refiner_state["model"], audio_np, raw_text)
            if not refined or not mic_active[0]:
                continue
            rtf = (dt_ref / audio_dur) if audio_dur > 0 else 0.0
            if audio_dur >= 0.8 and rtf > 0:
                measured_rtf = max(0.05, min(2.0, 0.7 * measured_rtf + 0.3 * rtf))
            emit({
                "type": "final",
                "text": refined,
                "rawText": raw_text,
                "tAudio": round(t_audio, 3),
                "tWall": round(q_wait + dt_ref, 4),
                "queueWaitSec": round(q_wait, 4),
                "decodeSec": round(dt_ref, 4),
                "audioDurSec": round(audio_dur, 3),
                "rtf": round(rtf, 4),
            })

    def stdin_reader():
        try:
            while not shutdown_flag[0]:
                raw_line = sys.stdin.readline()
                if not raw_line:
                    break
                line = raw_line.strip()
                if not line:
                    continue
                try:
                    cmd = json.loads(line)
                except Exception:
                    continue
                action = cmd.get("cmd")
                if action in ("stop", "quit", "start"):
                    mic_stop.set()
                    if action == "quit":
                        shutdown_flag[0] = True
                    cmd_q.put(cmd)
        finally:
            shutdown_flag[0] = True
            mic_stop.set()
            cmd_q.put({"cmd": "quit"})

    threading.Thread(target=refiner_worker, daemon=True).start()
    threading.Thread(target=stdin_reader, daemon=True).start()
    emit({"type": "warm", "model": refiner_state["label"], "power": _get_power_status()})

    def drain_refine_q():
        while True:
            try:
                refine_q.get_nowait()
            except queue.Empty:
                break

    def run_capture_on_main_thread(device_arg, source_type="mic"):
        """Run unified AudioSource (Mic / Line-In / WASAPI Loopback) capture on the main thread."""
        mic_stop.clear()
        mic_active[0] = True
        gain_ctrl = HeadroomGain()
        source = create_audio_source(source_type=source_type, device_arg=device_arg)

        stream = recognizer.create_stream()
        last_partial = ""
        stable_frames = 0
        last_level_emit = 0.0
        t_start = time.monotonic()
        pre_roll = deque(maxlen=PRE_ROLL_FRAMES)
        utt_frames = []
        in_speech = False

        try:
            _set_keep_awake(True)
            source.open()
            capture_sr = source.capture_sr
            emit({
                "type": "ready",
                "device": source.device_name,
                "sourceType": source.source_type,
                "sourceLabel": source.label(),
                "model": refiner_state["label"],
                "power": _get_power_status(),
            })
            while not mic_stop.is_set() and not shutdown_flag[0]:
                frame = source.read_frame(timeout=0.15)
                if frame is None:
                    new_lbl = source.check_device_change()
                    if new_lbl:
                        capture_sr = source.capture_sr
                        emit({
                            "type": "ready",
                            "device": source.device_name,
                            "sourceType": source.source_type,
                            "sourceLabel": new_lbl,
                            "model": refiner_state["label"],
                            "power": _get_power_status(),
                        })
                    continue
                if mic_stop.is_set():
                    break
                raw_chunk, p2_samples = frame
                p1_samples = gain_ctrl.process(raw_chunk)
                now_mono = time.monotonic()
                t_audio = now_mono - t_start
                rms = float(np.sqrt(np.mean(p1_samples * p1_samples))) if len(p1_samples) > 0 else 0.0
                if now_mono - last_level_emit >= 0.18:
                    last_level_emit = now_mono
                    emit({"type": "level", "rms": round(rms, 4), "audioHealth": gain_ctrl.health(max(1.0, t_audio))})
                new_lbl = source.check_device_change()
                if new_lbl:
                    capture_sr = source.capture_sr
                    emit({
                        "type": "ready",
                        "device": source.device_name,
                        "sourceType": source.source_type,
                        "sourceLabel": new_lbl,
                        "model": refiner_state["label"],
                        "power": _get_power_status(),
                    })

                t0 = time.perf_counter()
                # Pass native capture_sr directly to sherpa-onnx so it uses its built-in high-quality resampler
                stream.accept_waveform(capture_sr, p1_samples)
                while recognizer.is_ready(stream):
                    recognizer.decode_stream(stream)
                text = recognizer.get_result(stream).strip()
                is_ep = recognizer.is_endpoint(stream)
                dt = time.perf_counter() - t0

                if text and text == last_partial:
                    stable_frames += 1
                else:
                    stable_frames = 0

                if text and not in_speech:
                    in_speech = True
                    utt_frames = list(pre_roll)
                if in_speech:
                    utt_frames.append(p2_samples)
                else:
                    pre_roll.append(p2_samples)

                # Adaptive endpointing: close after 0.4s (2 frames) ONLY when a complete explicit reference
                # parses AND the current frame is actually quiet (prevents slicing mid-number on noisy PA audio)
                p2_rms = float(np.sqrt(np.mean(p2_samples * p2_samples))) if len(p2_samples) > 0 else 0.0
                if not is_ep and text and stable_frames >= 2 and p2_rms < 0.03 and _has_complete_ref_hint(text):
                    is_ep = True

                # Cap utterance length at MAX_UTT_FRAMES (8.0s), splitting at lowest-energy frame in last 1s
                forced_split_tail = []
                if not is_ep and in_speech and len(utt_frames) >= MAX_UTT_FRAMES:
                    utt_frames, forced_split_tail = _split_at_lowest_energy(utt_frames, tail_window=5)
                    is_ep = True

                if is_ep:
                    if text:
                        audio_np = np.concatenate(utt_frames) if utt_frames else None
                        if refiner_state["model"] is not None and audio_np is not None:
                            emit({"type": "partial", "text": f"{text} ...", "stable": True, "tAudio": round(t_audio, 3), "tWall": round(dt, 4)})
                            t_enq = time.perf_counter()
                            is_prio = _is_priority_utterance(text)
                            try:
                                refine_q.put_nowait((audio_np, text, t_audio, is_prio, t_enq))
                            except queue.Full:
                                # Keep Pass-1 result for older queued utterance and decode only the newest
                                try:
                                    _old_audio, old_text, old_t, _old_prio, _old_enq = refine_q.get_nowait()
                                    emit({"type": "final", "text": old_text, "rawText": old_text, "tAudio": round(old_t, 3), "tWall": 0.0, "overflow": True})
                                    refine_q.put_nowait((audio_np, text, t_audio, is_prio, t_enq))
                                except queue.Empty:
                                    pass
                        else:
                            emit({"type": "final", "text": text, "tAudio": round(t_audio, 3), "tWall": round(dt, 4)})
                    recognizer.reset(stream)
                    last_partial = ""
                    stable_frames = 0
                    if forced_split_tail:
                        utt_frames = list(forced_split_tail)
                        in_speech = True
                        pre_roll.clear()
                    else:
                        pre_roll = deque(utt_frames[-2:], maxlen=PRE_ROLL_FRAMES) if utt_frames else deque(maxlen=PRE_ROLL_FRAMES)
                        utt_frames = []
                        in_speech = False
                elif text and text != last_partial:
                    last_partial = text
                    emit({"type": "partial", "text": text, "tAudio": round(t_audio, 3), "tWall": round(dt, 4)})
        except AudioSourceError as e:
            emit({"type": "error", "error": str(e)})
        except Exception as e:
            emit({"type": "error", "error": str(e)})
        finally:
            source.close()
            _set_keep_awake(False)
            mic_active[0] = False
            drain_refine_q()
            emit({"type": "stopped"})

    # Main thread command loop
    just_stopped_capture = False
    try:
        while not shutdown_flag[0]:
            try:
                cmd = cmd_q.get(timeout=0.2)
            except queue.Empty:
                continue
            action = cmd.get("cmd")
            if action == "start":
                just_stopped_capture = False
                run_capture_on_main_thread(cmd.get("device", "default"), cmd.get("sourceType", "mic"))
                just_stopped_capture = True
            elif action == "stop":
                if not just_stopped_capture:
                    emit({"type": "stopped"})
                just_stopped_capture = False
            elif action == "quit":
                break
    finally:
        _set_keep_awake(False)
        shutdown_flag[0] = True
        mic_stop.set()
        try:
            refine_q.put_nowait(None)
        except queue.Full:
            pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--list-devices", action="store_true")
    parser.add_argument("--device", default="default")
    parser.add_argument("--source-type", choices=["mic", "loopback", "wav"], default="mic")
    parser.add_argument("--wav", default=None)
    parser.add_argument("--realtime", action="store_true")
    parser.add_argument("--concurrent", action="store_true")
    parser.add_argument("--max-sec", type=float, default=None)
    parser.add_argument(
        "--model-dir",
        default=os.path.join(
            os.environ.get("LOCALAPPDATA", ""),
            "VoiceAssistForVerseVIEW",
            "models",
            "sherpa-onnx-streaming-zipformer-en-2023-06-26",
        ),
    )
    parser.add_argument(
        "--whisper-cache",
        default=os.path.join(
            os.environ.get("LOCALAPPDATA", ""),
            "VoiceAssistForVerseVIEW",
            "models",
            "faster-whisper",
        ),
    )
    parser.add_argument(
        "--parakeet-dir",
        default=os.path.join(
            os.environ.get("LOCALAPPDATA", ""),
            "VoiceAssistForVerseVIEW",
            "models",
            "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
        ),
    )
    parser.add_argument(
        "--refiner",
        choices=["parakeet", "whisper", "none", "auto"],
        default=os.environ.get("VV_REFINER", "parakeet"),
    )
    parser.add_argument("--whisper-model", default=None)
    parser.add_argument("--no-refine", action="store_true")
    parser.add_argument("--cpu-only", action="store_true")
    parser.add_argument("--watch-stdin", action="store_true")
    parser.add_argument("--standby", action="store_true")
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--p1-threads", type=int, default=None)
    parser.add_argument("--p2-threads", type=int, default=None)
    parser.add_argument("--deadline-sec", type=float, default=1.5)
    parser.add_argument("--power-optout", action="store_true")
    parser.add_argument("--affinity-cores", type=int, default=None)
    parser.add_argument("--affinity-cpus", default=None, help="Comma-separated logical CPU IDs (e.g. 12,13,14,15)")
    parser.add_argument("--no-priority-schedule", action="store_true")
    parser.add_argument("--hotwords-score", type=float, default=1.5)
    args = parser.parse_args()

    if args.list_devices:
        print(json.dumps(list_audio_sources(), ensure_ascii=False))
        return

    affinity_cpu_ids = None
    if args.affinity_cpus:
        affinity_cpu_ids = [int(x.strip()) for x in args.affinity_cpus.split(",") if x.strip() != ""]
        _set_cpu_affinity_cpus(affinity_cpu_ids)
    elif args.affinity_cores:
        _, affinity_cpu_ids = _set_cpu_affinity_cores(args.affinity_cores)

    effective_cores = len(affinity_cpu_ids) if affinity_cpu_ids else _get_physical_cores()
    p1_threads = args.p1_threads if args.p1_threads is not None else 1
    p2_threads = args.p2_threads if args.p2_threads is not None else min(4, max(1, effective_cores - 1))

    # Opt out of EcoQoS during initial model load so startup stays fast on battery;
    # run_standby_daemon restores OS-managed defaults as soon as models finish loading.
    if args.standby or args.power_optout:
        _set_power_throttling_optout(True)

    recognizer, hw_path = build_recognizer(args.model_dir, p1_threads, args.hotwords_score)
    effective_refiner = "none" if args.no_refine else args.refiner
    refiner_loader = None if effective_refiner == "none" else (
        lambda: build_refiner(
            args.whisper_cache,
            p2_threads,
            cpu_only=args.cpu_only,
            model_override=args.whisper_model,
            refiner_mode=effective_refiner,
            parakeet_dir=args.parakeet_dir,
        )
    )

    try:
        if args.wav:
            if refiner_loader is not None:
                refiner, model_label = refiner_loader()
            else:
                refiner, model_label = None, "Offline Zipformer (CPU)"
            if args.concurrent:
                run_wav_concurrent_replay(
                    recognizer,
                    refiner,
                    model_label,
                    args.wav,
                    realtime=args.realtime,
                    max_sec=args.max_sec,
                    p1_threads=p1_threads,
                    p2_threads=p2_threads,
                    deadline_sec=args.deadline_sec,
                    power_optout=args.power_optout,
                    affinity_cores=len(affinity_cpu_ids) if affinity_cpu_ids else args.affinity_cores,
                    affinity_cpu_ids=affinity_cpu_ids,
                    priority_schedule=not args.no_priority_schedule,
                )
            else:
                run_wav_replay(recognizer, refiner, model_label, args.wav, realtime=args.realtime)
        elif args.standby:
            run_standby_daemon(recognizer, refiner_loader, deadline_sec=args.deadline_sec, priority_schedule=not args.no_priority_schedule)
        else:
            run_live_mic(
                recognizer,
                refiner_loader,
                args.device,
                watch_stdin=args.watch_stdin,
                source_type=args.source_type,
                max_sec=args.max_sec,
            )
    finally:
        try:
            os.remove(hw_path)
        except OSError:
            pass


if __name__ == "__main__":
    main()
