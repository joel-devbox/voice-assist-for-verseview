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

# Prevent OpenBLAS from reserving ~640 MB of per-thread commit buffers on high-core CPUs.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import numpy as np
import sounddevice as sd

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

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


from malayalam_asr import (
    MalayalamPartialDecoder,
    RmsEndpointer,
    build_malayalam_recognizer,
    build_sravaani_recognizer,
    decode_utterance as decode_ml_utterance,
    decode_sravaani_utterance,
    dedupe_overlap_words as dedupe_ml_overlap_words,
    route_ml_service_utterance,
    is_clearly_english,
    has_complete_ref_hint_ml,
    is_priority_utterance_ml,
    MODEL_LABEL as ML_MODEL_LABEL,
)


def _is_priority_utterance(text):
    return bool(text and (_PRIORITY_REF_RE.search(text) or is_priority_utterance_ml(text)))

# Lightweight regex hint for adaptive endpointing (0.4s silence after complete explicit reference).
# "verse" alone is NOT complete: closing there would split "Romans chapter eight verse | twenty eight" and the short
# leftover "twenty eight" is then misheard (e.g. "It was done").
_NUM_WORDS = (
    r"(?:ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE|TEN|ELEVEN|TWELVE|THIRTEEN|FOURTEEN|FIFTEEN|"
    r"SIXTEEN|SEVENTEEN|EIGHTEEN|NINETEEN|TWENTY|THIRTY|FORTY|FIFTY)"
)
_COMPLETE_REF_HINT_RE = re.compile(
    r"\b(?:GENESIS|EXODUS|LEVITICUS|NUMBERS|DEUTERONOMY|JOSHUA|JUDGES|RUTH|SAMUEL|KINGS|CHRONICLES|"
    r"EZRA|NEHEMIAH|ESTHER|JOB|PSALMS?|PROVERBS?|ECCLESIASTES|SOLOMON|ISAIAH|JEREMIAH|LAMENTATIONS|"
    r"EZEKIEL|DANIEL|HOSEA|JOEL|AMOS|OBADIAH|JONAH|MICAH|NAHUM|HABAKKUK|ZEPHANIAH|HAGGAI|ZECHARIAH|"
    r"MALACHI|MATTHEW|MARK|LUKE|JOHN|ACTS|ROMANS|CORINTHIANS|GALATIANS|EPHESIANS|PHILIPPIANS|"
    r"COLOSSIANS|THESSALONIANS|TIMOTHY|TITUS|PHILEMON|HEBREWS|JAMES|PETER|JUDE|REVELATIONS?)\b"
    r".{0,24}\b(?:VERSES?\s+(?:\d+|" + _NUM_WORDS + r")|\d+\s*:\s*\d+|\d+\s+\d+|"
    + _NUM_WORDS + r"\s+" + _NUM_WORDS + r")\b",
    re.IGNORECASE,
)

# A reference that stops right after "verse" / "chapter" / "chapter N" is unfinished: the number follows after a short pause.
# "chapter <any one or two words>" also counts, because Malayalam-accented numbers come out as "ETTA", "MOONAM", ...
_INCOMPLETE_REF_TAIL_RE = re.compile(
    r"(?:\b(?:VERSES?|CHAPTERS?|VS)|\bCHAPTER\s+[A-Z0-9-]+(?:\s+[A-Z0-9-]+)?)\s*[.,]?\s*$",
    re.IGNORECASE,
)
_HOLD_AFTER_KEYWORD_SEC = 1.8
_HOLD_AFTER_CHAPTER_NUM_SEC = 1.2


def _hold_for_incomplete_ref(text, silence_sec):
    """True while the text ends in an unfinished reference and the speaker has paused only briefly, so the
    endpointer waits for the number instead of cutting the reference in two."""
    if not text or not _INCOMPLETE_REF_TAIL_RE.search(text):
        return False
    limit = _HOLD_AFTER_KEYWORD_SEC if re.search(r"(?:VERSES?|CHAPTERS?|VS)\s*[.,]?\s*$", text, re.IGNORECASE) else _HOLD_AFTER_CHAPTER_NUM_SEC
    return silence_sec < limit


def _cap_extension_frames(text):
    """Extra 200 ms frames allowed past the utterance cap while the text ends in an unfinished reference, so the
    5 s cap does not cut between "verse" and its number either."""
    return 15 if text and _INCOMPLETE_REF_TAIL_RE.search(text) else 0


def _has_complete_ref_hint(text):
    return bool(text and (_COMPLETE_REF_HINT_RE.search(text) or has_complete_ref_hint_ml(text)))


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


def _start_panic_hotkey_thread():
    """Register global Windows hotkey Ctrl+Shift+Space so the operator can pause auto-present from fullscreen VerseVIEW."""
    if sys.platform != "win32":
        return

    def _loop():
        try:
            from ctypes import wintypes

            user32 = ctypes.windll.user32
            MOD_CONTROL = 0x0002
            MOD_SHIFT = 0x0004
            MOD_NOREPEAT = 0x4000
            VK_SPACE = 0x20
            WM_HOTKEY = 0x0312
            if not user32.RegisterHotKey(None, 1, MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, VK_SPACE):
                return
            msg = wintypes.MSG()
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                if msg.message == WM_HOTKEY and msg.wParam == 1:
                    emit({"type": "hotkey", "action": "panic_pause"})
        except Exception:
            pass

    threading.Thread(target=_loop, name="panic-hotkey", daemon=True).start()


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


def _get_physical_core_count():
    """Return physical CPU core count via Win32 GetLogicalProcessorInformationEx (zero dependencies)."""
    logical = os.cpu_count() or 1
    if os.name == "nt":
        try:
            from ctypes import wintypes

            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            k32.GetLogicalProcessorInformationEx.argtypes = [
                wintypes.DWORD, ctypes.c_void_p, ctypes.POINTER(wintypes.DWORD)
            ]
            k32.GetLogicalProcessorInformationEx.restype = wintypes.BOOL
            sz = wintypes.DWORD(0)
            k32.GetLogicalProcessorInformationEx(0, None, ctypes.byref(sz))
            if sz.value > 0:
                buf = ctypes.create_string_buffer(sz.value)
                if k32.GetLogicalProcessorInformationEx(0, buf, ctypes.byref(sz)):
                    off = 0
                    cores = 0
                    raw = buf.raw
                    while off + 8 <= sz.value:
                        rel = int.from_bytes(raw[off:off + 4], "little")
                        rsz = int.from_bytes(raw[off + 4:off + 8], "little")
                        if rsz <= 0:
                            break
                        if rel == 0:
                            cores += 1
                        off += rsz
                    if cores >= 1:
                        return min(cores, logical)
        except Exception:
            pass
    return max(1, (logical + 1) // 2) if logical >= 4 else max(1, logical)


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
    max_utt_sec=None,
    adaptive_ep=True,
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
        if is_ep and _hold_for_incomplete_ref(text, stable_frames * 0.2):
            is_ep = False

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
        if adaptive_ep and not is_ep and text and stable_frames >= 2 and p2_rms < 0.03 and _has_complete_ref_hint(text):
            is_ep = True
            ep_reason = "adaptive_0.4s"

        # Cap utterance length at max_frames (default MAX_UTT_FRAMES = 8.0s), splitting at lowest-energy frame in last 1s
        forced_split_tail = []
        en_max_frames = max(10, round(float(max_utt_sec) / 0.2)) if max_utt_sec is not None else MAX_UTT_FRAMES
        if not is_ep and in_speech and len(utt_frames) >= en_max_frames:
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
                    item = (audio_np, text, t_audio, t_sp_end, ep_reason, is_prio, t_enq)
                    if not realtime:
                        refine_q.put(item)
                    else:
                        try:
                            refine_q.put_nowait(item)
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
                                refine_q.put_nowait(item)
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
                if is_ep and _hold_for_incomplete_ref(text, stable_frames * 0.2):
                    is_ep = False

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


def _run_ml_wav_concurrent_replay(
    ml_recognizer,
    wav_path,
    realtime=True,
    max_sec=None,
    threads=3,
    affinity_cpu_ids=None,
    max_utt_sec=5.0,
    power_optout=True,
):
    """Real-time concurrent replay for Experimental Malayalam mode (IndicConformer-ml int8).
    Non-blocking final-first worker: partials decode at most every 2.0s over the last ~3.6s,
    are skipped whenever the worker is busy, and finals always run ahead of partials.
    """
    if power_optout:
        _set_power_throttling_optout(True)
    source = WavFileSource(wav_path, realtime=realtime, max_sec=max_sec)
    power_start = _get_power_status()
    emit({
        "type": "ready",
        "protocolVersion": PROTOCOL_VERSION,
        "device": os.path.basename(wav_path),
        "sourceType": "wav",
        "sourceLabel": f"File: {os.path.basename(wav_path)}",
        "model": ML_MODEL_LABEL,
        "power": power_start,
    })

    gain = HeadroomGain()
    max_frames = max(10, round(float(max_utt_sec) / 0.2))
    ml_ep = RmsEndpointer(max_utterance_sec=float(max_utt_sec))
    utt_frames = []
    partial_every_frames = 10  # at most every 2.0 s (10 x 200 ms)
    partial_win_frames = 18    # last ~3.6 s max
    since_partial = 0
    partials_attempted = 0
    partials_skipped = 0
    last_partial_text = ""
    prev_partial_text = ""

    # Priority queue: (prio, seq, kind, payload) — prio 0 = final, prio 1 = partial, prio 2 = stop
    work_q = queue.PriorityQueue()
    seq_counter = 0
    worker_busy = threading.Event()
    p1_ms_list = []
    t_wall0 = time.perf_counter()

    last_final_text = ""

    def _ml_worker():
        nonlocal last_partial_text, prev_partial_text, last_final_text
        while True:
            prio, _seq, kind, payload = work_q.get()
            if kind == "stop":
                work_q.task_done()
                break
            worker_busy.set()
            try:
                if kind == "partial":
                    # Drop stale partial if a final is already waiting in the queue
                    if not work_q.empty():
                        continue
                    audio_np, t_aud = payload
                    text, dt = decode_ml_utterance(ml_recognizer, audio_np)
                    if text and text != last_partial_text:
                        stable = bool(text) and text == prev_partial_text
                        prev_partial_text = last_partial_text
                        last_partial_text = text
                        emit({
                            "type": "partial",
                            "text": text,
                            "tAudio": round(t_aud, 3),
                            "tWall": round(dt, 4),
                            "stable": stable,
                        })
                elif kind == "final":
                    audio_np, raw_text, t_aud, t_sp_end, ep_reason, t_enq, health_snap, had_overlap = payload
                    q_wait = max(0.0, time.perf_counter() - t_enq)
                    ep_wait = max(0.0, t_aud - t_sp_end)
                    text, decode_sec = decode_ml_utterance(ml_recognizer, audio_np)
                    if had_overlap and last_final_text and text:
                        text = dedupe_ml_overlap_words(last_final_text, text)
                    if text:
                        last_final_text = text
                    audio_dur = (len(audio_np) / float(SAMPLE_RATE)) if audio_np is not None else 0.0
                    if text:
                        emit({
                            "type": "final",
                            "text": text,
                            "rawText": raw_text or None,
                            "tAudio": round(t_aud, 3),
                            "tWall": round(decode_sec, 4),
                            "tSpeechEnd": round(t_sp_end, 3),
                            "tWallElapsed": round(time.perf_counter() - t_wall0, 3),
                            "epReason": ep_reason,
                            "epWaitSec": round(ep_wait, 4),
                            "queueWaitSec": round(q_wait, 4),
                            "decodeSec": round(decode_sec, 4),
                            "audioDurSec": round(audio_dur, 3),
                            "totalSec": round(ep_wait + q_wait + decode_sec, 4),
                            "rtf": round(decode_sec / audio_dur, 4) if audio_dur > 0 else 0.0,
                            "rssMb": _get_process_rss_mb(),
                            "audioHealth": health_snap,
                        })
            finally:
                worker_busy.clear()
                work_q.task_done()

    worker = threading.Thread(target=_ml_worker, daemon=True)
    worker.start()

    t_audio = 0.0
    t_speech_end = 0.0
    next_has_overlap = False
    source.open()
    try:
        while True:
            frame = source.read_frame(timeout=0.5)
            if frame is None:
                break
            chunk = frame[1] if isinstance(frame, tuple) else frame
            t_audio += len(chunk) / float(SAMPLE_RATE)
            p1_chunk = gain.process(chunk)
            rms = float(np.sqrt(np.mean(p1_chunk * p1_chunk))) if len(p1_chunk) else 0.0
            f0 = time.perf_counter()
            state = ml_ep.update(rms, last_partial_text)
            if state == "speech":
                t_speech_end = t_audio
                utt_frames.append(p1_chunk)
                if len(utt_frames) > max_frames:
                    utt_frames = utt_frames[-max_frames:]
                since_partial += 1
                if since_partial >= partial_every_frames:
                    since_partial = 0
                    partials_attempted += 1
                    if worker_busy.is_set() or not work_q.empty():
                        partials_skipped += 1
                    else:
                        seq_counter += 1
                        win = np.concatenate(utt_frames[-partial_win_frames:])
                        work_q.put((1, seq_counter, "partial", (win, t_audio)))
            elif state == "endpoint":
                ep_reason = ml_ep.ep_reason or "normal"
                carry = []
                had_overlap = next_has_overlap
                next_has_overlap = False
                if ep_reason == "cap_8s_split" and len(utt_frames) > 10:
                    head, carry = _split_at_lowest_energy(utt_frames, tail_window=5)
                    audio_np = np.concatenate(head) if head else None
                    # Retain 1.0 s (5 x 200 ms frames) overlap across the forced split so cut words & book+chapter phrases are heard whole
                    overlap = head[-5:] if len(head) >= 5 else list(head)
                    carry = list(overlap) + list(carry)
                    next_has_overlap = bool(overlap)
                else:
                    audio_np = np.concatenate(utt_frames) if utt_frames else None
                if audio_np is not None and len(audio_np) >= SAMPLE_RATE // 4:
                    seq_counter += 1
                    work_q.put((0, seq_counter, "final", (
                        audio_np, last_partial_text, t_audio, t_speech_end,
                        ep_reason, time.perf_counter(), gain.health(t_audio), had_overlap
                    )))
                utt_frames = list(carry)
                since_partial = 0
                last_partial_text = ""
                prev_partial_text = ""
            p1_ms_list.append((time.perf_counter() - f0) * 1000.0)
    finally:
        source.close()

    # Flush trailing speech
    if utt_frames:
        tail_audio = np.concatenate(utt_frames)
        if len(tail_audio) >= SAMPLE_RATE // 4:
            seq_counter += 1
            work_q.put((0, seq_counter, "final", (
                tail_audio, last_partial_text, t_audio, t_speech_end,
                "eof", time.perf_counter(), gain.health(t_audio), next_has_overlap
            )))

    seq_counter += 1
    work_q.put((2, seq_counter, "stop", None))
    worker.join(timeout=30.0 if realtime else None)
    if power_optout:
        _set_power_throttling_optout(False)

    p1_sorted = sorted(p1_ms_list) or [0.0]
    p1_p95 = p1_sorted[min(len(p1_sorted) - 1, int(len(p1_sorted) * 0.95))]
    emit({
        "type": "summary",
        "p1Frames": len(p1_ms_list),
        "p1AvgMs": round(sum(p1_ms_list) / max(1, len(p1_ms_list)), 2),
        "p1P95Ms": round(p1_p95, 2),
        "p1MaxMs": round(max(p1_sorted), 2),
        "p2Overflows": partials_skipped,
        "wallTotalSec": round(time.perf_counter() - t_wall0, 3),
        "rssEndMb": _get_process_rss_mb(),
        "audioHealth": gain.health(t_audio),
        "powerStart": power_start,
        "powerEnd": _get_power_status(),
    })


def _run_ml_standby_daemon(ml_recognizer, max_utt_sec=5.0):
    """Standby live daemon for Experimental Malayalam mode (IndicConformer-ml int8)."""
    _set_power_throttling_optout(False)
    emit({
        "type": "warm",
        "protocolVersion": PROTOCOL_VERSION,
        "model": ML_MODEL_LABEL,
        "power": _get_power_status(),
    })

    stop_evt = threading.Event()
    worker_thread = None

    def _open_source_main_thread(device, source_type):
        # The microphone stream cannot be started from a worker thread on Windows (PortAudio error -9999)
        try:
            s = create_audio_source(source_type or "mic", device or "default")
            s.open()
            return s
        except Exception as exc:
            emit({"type": "error", "error": str(exc)})
            emit({"type": "stopped"})
            return None

    def _listen_loop(src, device, source_type):
        _set_power_throttling_optout(True)
        gain = HeadroomGain()
        max_frames = max(10, round(float(max_utt_sec) / 0.2))
        ml_decoder = MalayalamPartialDecoder(ml_recognizer, decode_every_frames=10, max_frames=max_frames, partial_window_frames=18)
        ml_ep = RmsEndpointer(max_utterance_sec=float(max_utt_sec))
        t_audio = 0.0
        t_speech_end = 0.0
        last_final_text = ""
        next_has_overlap = False
        try:
            emit({
                "type": "ready",
                "protocolVersion": PROTOCOL_VERSION,
                "device": str(device or "default"),
                "sourceType": src.source_type,
                "sourceLabel": src.label(),
                "model": ML_MODEL_LABEL,
                "power": _get_power_status(),
            })
            while not stop_evt.is_set():
                frame = src.read_frame(timeout=0.25)
                if frame is None:
                    continue
                chunk = frame[1] if isinstance(frame, tuple) else frame
                t_audio += len(chunk) / float(SAMPLE_RATE)
                p1_chunk = gain.process(chunk)
                rms = float(np.sqrt(np.mean(p1_chunk * p1_chunk))) if len(p1_chunk) else 0.0
                emit({"type": "level", "rms": round(rms, 4), "audioHealth": gain.health(t_audio)})
                state = ml_ep.update(rms, ml_decoder.last_text)
                if state == "speech":
                    t_speech_end = t_audio
                    text, changed, stable, dt = ml_decoder.accept_frame(p1_chunk)
                    if changed and text:
                        emit({
                            "type": "partial",
                            "text": text,
                            "tAudio": round(t_audio, 3),
                            "tWall": round(dt, 4),
                            "stable": bool(stable),
                        })
                elif state == "endpoint":
                    raw_text = ml_decoder.last_text
                    ep_reason = ml_ep.ep_reason or "normal"
                    ep_wait = max(0.0, t_audio - t_speech_end)
                    had_overlap = next_has_overlap
                    next_has_overlap = False
                    carry_frames = []
                    if ep_reason == "cap_8s_split" and len(ml_decoder.frames) > 7:
                        head, carry = _split_at_lowest_energy(ml_decoder.frames, tail_window=5)
                        audio_np = np.concatenate(head) if head else None
                        overlap = head[-2:] if len(head) >= 2 else list(head)
                        carry_frames = list(overlap) + list(carry)
                        next_has_overlap = bool(overlap)
                    else:
                        audio_np = ml_decoder.buffer_audio()
                    text, decode_sec = decode_ml_utterance(ml_recognizer, audio_np)
                    if had_overlap and last_final_text and text:
                        text = dedupe_ml_overlap_words(last_final_text, text)
                    if text:
                        last_final_text = text
                    audio_dur = (len(audio_np) / float(SAMPLE_RATE)) if audio_np is not None else 0.0
                    if text:
                        emit({
                            "type": "final",
                            "text": text,
                            "rawText": raw_text or None,
                            "tAudio": round(t_audio, 3),
                            "tWall": round(decode_sec, 4),
                            "tSpeechEnd": round(t_speech_end, 3),
                            "epReason": ep_reason,
                            "epWaitSec": round(ep_wait, 4),
                            "decodeSec": round(decode_sec, 4),
                            "audioDurSec": round(audio_dur, 3),
                            "totalSec": round(ep_wait + decode_sec, 4),
                            "rtf": round(decode_sec / audio_dur, 4) if audio_dur > 0 else 0.0,
                            "rssMb": _get_process_rss_mb(),
                            "audioHealth": gain.health(t_audio),
                        })
                    ml_decoder.reset()
                    if carry_frames:
                        ml_decoder.frames = list(carry_frames)
        except Exception as exc:
            emit({"type": "error", "error": str(exc)})
        finally:
            if src is not None:
                try:
                    src.close()
                except Exception:
                    pass
            _set_power_throttling_optout(False)
            emit({"type": "stopped"})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except Exception:
            continue
        action = cmd.get("cmd")
        if action == "start":
            if worker_thread and worker_thread.is_alive():
                stop_evt.set()
                worker_thread.join(timeout=3.0)
            stop_evt.clear()
            _dev, _stype = cmd.get("device", "default"), cmd.get("sourceType", "mic")
            _src = _open_source_main_thread(_dev, _stype, realtime=bool(cmd.get("realtime")))
            if _src is None:
                continue
            worker_thread = threading.Thread(
                target=_listen_loop,
                args=(_src, _dev, _stype),
                daemon=True,
            )
            worker_thread.start()
        elif action == "stop":
            stop_evt.set()
            if worker_thread and worker_thread.is_alive():
                worker_thread.join(timeout=3.0)
        elif action == "quit":
            stop_evt.set()
            if worker_thread and worker_thread.is_alive():
                worker_thread.join(timeout=3.0)
            break


def _get_process_cpu_sec():
    """Return total user+kernel CPU seconds consumed by this process (Windows/POSIX)."""
    try:
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes
            k32 = ctypes.windll.kernel32
            ft_c = wintypes.FILETIME()
            ft_e = wintypes.FILETIME()
            ft_k = wintypes.FILETIME()
            ft_u = wintypes.FILETIME()
            if k32.GetProcessTimes(k32.GetCurrentProcess(), ctypes.byref(ft_c), ctypes.byref(ft_e), ctypes.byref(ft_k), ctypes.byref(ft_u)):
                k = (ft_k.dwHighDateTime << 32) | ft_k.dwLowDateTime
                u = (ft_u.dwHighDateTime << 32) | ft_u.dwLowDateTime
                return (k + u) * 1e-7
    except Exception:
        pass
    return time.process_time()


def ml_service_decode_utterance(
    audio_np, p1_text, decode_en, decode_ml, pool, ep_wait, q_wait, audio_dur,
    realtime, deadline_sec, had_overlap, last_ml_final, decode_sv=None, last_sv_final="",
):
    """Decode one ml-service utterance. Parakeet always runs; IndicConformer-ml runs unless the
    utterance is clearly English or the deadline is tight. A failure in either engine is contained
    (logged and counted) so it can never drop the other engine's result or stop the worker.
    decode_en(audio, p1_text) -> (text, sec); decode_ml(audio) -> (text, sec); pool=None means sequential.
    decode_sv (optional) is a second Malayalam engine (SraVaani) that runs whenever decode_ml runs;
    its text is returned as alt_text2 and a failure only drops that second transcript.
    """
    r = {
        "text": "", "alt_text": None, "alt_lang": None, "route": "en", "skip_reason": None,
        "decode_sec": 0.0, "decode_en_sec": 0.0, "decode_ml_sec": 0.0, "ml_skipped": False, "en_errors": 0, "ml_errors": 0, "last_ml_final": last_ml_final,
        "alt_text2": None, "alt_lang2": None, "decode_sv_sec": 0.0, "sv_errors": 0, "last_sv_final": last_sv_final,
    }

    def _take_ml(ml_t):
        if had_overlap and r["last_ml_final"] and ml_t:
            ml_t = dedupe_ml_overlap_words(r["last_ml_final"], ml_t)
        if ml_t:
            r["last_ml_final"] = ml_t
            r["alt_text"], r["alt_lang"] = ml_t, "ml"

    def _take_sv(sv_t, d_sv):
        r["decode_sv_sec"] = float(d_sv or 0.0)
        if had_overlap and r["last_sv_final"] and sv_t:
            sv_t = dedupe_ml_overlap_words(r["last_sv_final"], sv_t)
        if sv_t:
            r["last_sv_final"] = sv_t
            r["alt_text2"], r["alt_lang2"] = sv_t, "ml"

    def _safe(fn, *args):
        try:
            return fn(*args), False
        except Exception as exc:
            sys.stderr.write(f"[ml-service] decode error ({getattr(fn, '__name__', 'engine')}): {exc}\n")
            return ("", 0.0), True

    if pool is not None:
        # Parallel: Pass-1 text decides whether to run ML, since Parakeet's text is not known yet.
        est_ml = max(0.25, audio_dur * 0.24)
        t0 = time.perf_counter()
        fut_en = pool.submit(decode_en, audio_np, p1_text)
        want_ml = not is_clearly_english(p1_text)
        # In parallel mode ML runs concurrently with Parakeet and finishes faster than Parakeet,
        # so sunk ep_wait must not skip ML; only skip ML if the worker queue is backing up.
        run_ml = want_ml and ((not realtime) or (q_wait + est_ml <= float(deadline_sec)))
        fut_ml = pool.submit(decode_ml, audio_np) if run_ml else None
        fut_sv = pool.submit(decode_sv, audio_np) if (run_ml and decode_sv is not None) else None
        try:
            r["text"] = (fut_en.result()[0] or "").strip()
        except Exception as exc:
            sys.stderr.write(f"[ml-service] English decode error: {exc}\n")
            r["en_errors"] += 1
        r["decode_en_sec"] = time.perf_counter() - t0
        if fut_ml is not None:
            try:
                ml_t, d_ml = fut_ml.result()
                r["decode_ml_sec"] = float(d_ml or 0.0)
                _take_ml(ml_t)
                r["route"] = "both"
            except Exception as exc:
                sys.stderr.write(f"[ml-service] Malayalam decode error: {exc}\n")
                r["ml_errors"] += 1
        elif want_ml:
            r["ml_skipped"], r["skip_reason"] = True, "deadline_ml_skipped"
        elif (not is_clearly_english(r["text"])) and ((not realtime) or (q_wait + est_ml <= float(deadline_sec))):
            # Pass-1 Zipformer can hallucinate English words on Malayalam speech while Parakeet returns empty/non-English.
            # Recover by running IndicConformer-ml (+ optional SraVaani) so Malayalam utterances & Bible refs are never dropped.
            (ml_t, d_ml), ml_failed = _safe(decode_ml, audio_np)
            r["ml_errors"] += int(ml_failed)
            r["decode_ml_sec"] = float(d_ml or 0.0)
            if not ml_failed:
                _take_ml(ml_t)
                r["route"] = "both"
            if decode_sv is not None:
                (sv_t, d_sv), sv_failed = _safe(decode_sv, audio_np)
                r["sv_errors"] += int(sv_failed)
                if not sv_failed:
                    _take_sv(sv_t, d_sv)
        if fut_sv is not None:
            try:
                sv_t, d_sv = fut_sv.result()
                _take_sv(sv_t, d_sv)
            except Exception as exc:
                sys.stderr.write(f"[ml-service] SraVaani decode error: {exc}\n")
                r["sv_errors"] += 1
        r["decode_sec"] = time.perf_counter() - t0
        return r

    # Sequential: Parakeet first, then ML only if its text is not clearly English and the deadline allows.
    (r["text"], d_en), failed = _safe(decode_en, audio_np, p1_text)
    r["en_errors"] += int(failed)
    r["decode_sec"] = d_en
    r["decode_en_sec"] = d_en
    if is_clearly_english(r["text"]):
        return r
    est_ml = max(0.25, audio_dur * 0.20)
    if realtime and ep_wait + q_wait + r["decode_sec"] + est_ml > float(deadline_sec):
        r["ml_skipped"], r["skip_reason"] = True, "deadline_ml_skipped"
        return r
    (ml_t, d_ml), failed = _safe(decode_ml, audio_np)
    r["ml_errors"] += int(failed)
    r["decode_ml_sec"] = float(d_ml or 0.0)
    r["decode_sec"] += d_ml
    if not failed:
        _take_ml(ml_t)
        r["route"] = "both"
    if decode_sv is not None:
        (sv_t, d_sv), sv_failed = _safe(decode_sv, audio_np)
        r["sv_errors"] += int(sv_failed)
        r["decode_sec"] += float(d_sv or 0.0)
        if not sv_failed:
            _take_sv(sv_t, d_sv)
    return r


def _build_unified_ml_backend(ml_model_dir, threads):
    """Load IndicConformer-ml once via ORT (shared with worship_ctc & ml_ref_spotter).

    Saves ~120+ MB duplicate model RAM and makes ml_ref_spotter free (+3.2 ms).
    Falls back cleanly to sherpa-onnx if VV_ML_ENGINE=sherpa or ORT fails to load.
    """
    if os.environ.get("VV_ML_ENGINE", "ort").lower() != "sherpa":
        try:
            import worship_ctc
            sc = worship_ctc.WorshipCtcScorer(model_dir=ml_model_dir, threads=max(1, min(4, int(threads))), bias_cache_path="")
            if sc.load():
                sys.stderr.write(f"[ml-service] unified IndicConformer-ml on ORT (threads={sc.threads})\n")
                return None, sc
        except Exception as exc:
            sys.stderr.write(f"[ml-service] ORT ML load failed, falling back to sherpa-onnx: {exc}\n")
    return build_malayalam_recognizer(ml_model_dir, threads=threads), None


def _run_ml_service_wav_concurrent_replay(
    p1_recognizer,
    en_refiner,
    ml_recognizer,
    wav_path,
    realtime=False,
    max_sec=None,
    p1_threads=1,
    p2_threads=3,
    affinity_cpu_ids=None,
    max_utt_sec=5.0,
    deadline_sec=1.5,
    exec_mode="sequential",
    power_optout=True,
    adaptive_ep=True,
    sv_recognizer=None,
    shared_ort_scorer=None,
):
    """Priority-1-first bilingual replay ('ml-service'):
    - English Pass-1 Zipformer runs continuously for endpointing/partials
    - Parakeet ALWAYS runs on every utterance (English never depends on Pass-1; never skipped for deadline)
    - IndicConformer-ml runs on every utterance that isn't clearly English, skipped if deadline is tight
    - Supports exec_mode='sequential' or exec_mode='parallel' (2+2 threads via ThreadPoolExecutor)
    """
    if power_optout:
        _set_power_throttling_optout(True)
    power_start = _get_power_status()
    model_label = "Malayalam Service (Zipformer + Parakeet + IndicConformer-ml)"
    emit({
        "type": "ready",
        "protocolVersion": PROTOCOL_VERSION,
        "device": "wav:" + os.path.basename(wav_path),
        "sourceType": "wav",
        "sourceLabel": "WAV Replay (" + os.path.basename(wav_path) + ")",
        "model": model_label,
        "power": power_start,
    })

    source = WavFileSource(wav_path, realtime=realtime, max_sec=max_sec)
    gain = HeadroomGain()
    max_frames = max(10, round(float(max_utt_sec) / 0.2))
    t_wall0 = time.perf_counter()
    cpu0 = _get_process_cpu_sec()
    eff_cores = len(affinity_cpu_ids) if affinity_cpu_ids else max(1, _get_physical_cores())

    work_q = queue.PriorityQueue()
    seq_counter = 0
    deadline_skips_en = 0  # Parakeet is never skipped; kept in the summary as proof
    deadline_skips_ml = 0
    decode_errors_en = 0
    decode_errors_ml = 0
    dropped_empty_finals = 0
    last_ml_final = ""
    last_sv_final = ""
    p1_ms_list = []

    import concurrent.futures
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=3 if sv_recognizer is not None else 2) if exec_mode == "parallel" else None

    def _decode_en(audio_np, raw_text=""):
        if en_refiner is None:
            return raw_text, 0.0
        txt, dt = refine_utterance(en_refiner, audio_np, raw_text)
        return (txt or "").strip(), dt

    def _ml_service_worker():
        nonlocal deadline_skips_ml, last_ml_final, last_sv_final, decode_errors_en, decode_errors_ml, dropped_empty_finals
        while True:
            prio, seq, kind, payload = work_q.get()
            if kind == "stop":
                work_q.task_done()
                break
            try:
                audio_np, p1_text, t_aud, t_sp_end, ep_reason, t_enq, health_snap, had_overlap = payload
                q_wait = max(0.0, time.perf_counter() - t_enq)
                ep_wait = max(0.0, t_aud - t_sp_end)
                audio_dur = (len(audio_np) / float(SAMPLE_RATE)) if audio_np is not None else 0.0

                spot_box = [None]
                ml_spotter_on = shared_ort_scorer is not None and os.environ.get("VV_ML_REF_SPOTTER", "1") != "0"

                def _decode_ml_wav(a):
                    if shared_ort_scorer is not None:
                        txt, lp, sec = shared_ort_scorer.decode_text_and_logprobs(a)
                        spot_box[0] = lp
                        return txt, sec
                    return decode_ml_utterance(ml_recognizer, a)

                res = ml_service_decode_utterance(
                    audio_np, p1_text, _decode_en,
                    _decode_ml_wav,
                    pool if exec_mode == "parallel" else None,
                    ep_wait, q_wait, audio_dur, realtime, deadline_sec, had_overlap, last_ml_final,
                    (lambda a: decode_sravaani_utterance(sv_recognizer, a)) if sv_recognizer is not None else None,
                    last_sv_final,
                )
                text, alt_text, alt_lang = res["text"], res["alt_text"], res["alt_lang"]
                route, skip_reason, decode_sec = res["route"], res["skip_reason"], res["decode_sec"]
                last_ml_final = res["last_ml_final"]
                last_sv_final = res["last_sv_final"]
                lang = "en"
                deadline_skips_ml += int(res["ml_skipped"])
                decode_errors_en += res["en_errors"]
                decode_errors_ml += res["ml_errors"]

                # Never resurrect Pass-1 Zipformer silence hallucinations ("AND") when Pass-2 ran cleanly and returned empty
                p1_fallback = p1_text if (en_refiner is None or res["en_errors"] > 0) else ""
                out_text = text or p1_fallback or ""
                alt_text2 = res["alt_text2"]
                if out_text or alt_text or alt_text2:
                    ev_obj = {
                        "type": "final",
                        "text": out_text or alt_text or alt_text2,
                        "rawText": p1_text or None,
                        "lang": lang if out_text else "ml",
                        "route": route,
                        "tAudio": round(t_aud, 3),
                        "tWall": round(decode_sec, 4),
                        "tSpeechEnd": round(t_sp_end, 3),
                        "tWallElapsed": round(time.perf_counter() - t_wall0, 3),
                        "epReason": ep_reason,
                        "epWaitSec": round(ep_wait, 4),
                        "queueWaitSec": round(q_wait, 4),
                        "decodeSec": round(decode_sec, 4),
                        "decodeEnSec": round(res["decode_en_sec"], 4),
                        "decodeMlSec": round(res["decode_ml_sec"], 4),
                        "audioDurSec": round(audio_dur, 3),
                        "totalSec": round(ep_wait + q_wait + decode_sec, 4),
                        "totalEnSec": round(ep_wait + q_wait + res["decode_en_sec"], 4),
                        "rtf": round(decode_sec / audio_dur, 4) if audio_dur > 0 else 0.0,
                        "rssMb": _get_process_rss_mb(),
                        "audioHealth": health_snap,
                    }
                    if out_text and alt_text:
                        ev_obj["altText"] = alt_text
                        ev_obj["altLang"] = alt_lang
                    if alt_text2 and (out_text or alt_text):
                        ev_obj["altText2"] = alt_text2
                        ev_obj["altLang2"] = res["alt_lang2"]
                        ev_obj["decodeSvSec"] = round(res["decode_sv_sec"], 4)
                    if skip_reason:
                        ev_obj["skipReason"] = skip_reason
                    if ml_spotter_on and spot_box[0] is not None:
                        try:
                            if not hasattr(_run_ml_service_wav_concurrent_replay, "_spotter"):
                                import ml_ref_spotter as _mrs
                                _sp = _mrs.MlRefSpotter(shared_scorer=shared_ort_scorer)
                                _run_ml_service_wav_concurrent_replay._spotter = _sp if _sp.load() else None
                            _sp = _run_ml_service_wav_concurrent_replay._spotter
                            if _sp is not None:
                                _spot, _qc = _sp.spot_logprobs_detailed(spot_box[0])
                                if _spot is not None:
                                    ev_obj["mlRefSpot"] = _spot
                                elif _qc is not None:
                                    ev_obj["mlRefCand"] = _qc
                        except Exception as exc:
                            sys.stderr.write(f"[ml-ref-spotter] spot failed: {exc}\n")
                    emit(ev_obj)
                else:
                    dropped_empty_finals += 1
            except Exception as exc:
                # An unexpected failure on one utterance must never stop the worker (that would silently end all finals)
                decode_errors_en += 1
                sys.stderr.write(f"[ml-service] utterance failed: {exc}\n")
            finally:
                work_q.task_done()

    worker = threading.Thread(target=_ml_service_worker, daemon=True)
    worker.start()

    stream = p1_recognizer.create_stream()
    utt_frames = []
    last_text = ""
    last_text_change_t = 0.0
    t_speech_end = 0.0
    rms_hist = deque(maxlen=25)
    in_speech = False
    t_audio = 0.0
    next_has_overlap = False

    source.open()
    try:
        while True:
            frame = source.read_frame(timeout=0.5)
            if frame is None:
                break
            chunk = frame[1] if isinstance(frame, tuple) else frame
            t_audio += len(chunk) / float(SAMPLE_RATE)
            p1_chunk = gain.process(chunk)
            f0 = time.perf_counter()

            stream.accept_waveform(SAMPLE_RATE, p1_chunk)
            while p1_recognizer.is_ready(stream):
                p1_recognizer.decode_stream(stream)
            text = (p1_recognizer.get_result(stream) or "").strip()
            if text != last_text:
                last_text = text
                last_text_change_t = t_audio
                if text:
                    in_speech = True
                    emit({"type": "partial", "text": text, "tAudio": round(t_audio, 3)})

            rms = float(np.sqrt(np.mean(p1_chunk * p1_chunk))) if len(p1_chunk) else 0.0
            # Keep in_speech audio gating at original 0.003 floor (do not clip quiet speakers)
            if rms >= 0.003 or text:
                in_speech = True
            # Stamp t_speech_end from acoustic energy only (never from lagging partial text changes)
            rms_hist.append(rms)
            if len(rms_hist) >= 5:
                s_rms = sorted(rms_hist)
                noise_floor = s_rms[len(s_rms) // 5]
            else:
                noise_floor = min(rms_hist)
            speech_thresh = max(0.005, noise_floor * 1.8)
            if rms >= speech_thresh:
                t_speech_end = t_audio
            if in_speech:
                utt_frames.append(p1_chunk)

            is_ep = p1_recognizer.is_endpoint(stream)
            if is_ep and _hold_for_incomplete_ref(text, t_audio - last_text_change_t):
                is_ep = False
            ep_reason = "normal" if is_ep else None
            if adaptive_ep and not is_ep and in_speech and text and (t_audio - last_text_change_t) >= 0.4 and _has_complete_ref_hint(text):
                is_ep = True
                ep_reason = "adaptive_0.4s"
            if not is_ep and in_speech and len(utt_frames) >= max_frames + _cap_extension_frames(text):
                is_ep = True
                ep_reason = "cap_8s_split"

            if is_ep:
                had_overlap = next_has_overlap
                next_has_overlap = False
                carry = []
                if ep_reason == "cap_8s_split" and len(utt_frames) > 10:
                    head, carry = _split_at_lowest_energy(utt_frames, tail_window=5)
                    audio_np = np.concatenate(head) if head else None
                    overlap = head[-5:] if len(head) >= 5 else list(head)
                    carry = list(overlap) + list(carry)
                    next_has_overlap = bool(overlap)
                else:
                    audio_np = np.concatenate(utt_frames) if utt_frames else None

                if audio_np is not None and len(audio_np) >= SAMPLE_RATE // 4:
                    t_sp_end = t_speech_end if t_speech_end > 0 else (last_text_change_t if last_text_change_t > 0 else t_audio)
                    seq_counter += 1
                    work_q.put((0, seq_counter, "final", (
                        audio_np, text, t_audio, t_sp_end, ep_reason,
                        time.perf_counter(), gain.health(t_audio), had_overlap
                    )))
                p1_recognizer.reset(stream)
                utt_frames = list(carry)
                last_text = ""
                last_text_change_t = t_audio
                t_speech_end = 0.0
                in_speech = bool(carry)
            p1_ms_list.append((time.perf_counter() - f0) * 1000.0)
    finally:
        source.close()

    if utt_frames:
        tail_audio = np.concatenate(utt_frames)
        if len(tail_audio) >= SAMPLE_RATE // 4:
            seq_counter += 1
            work_q.put((0, seq_counter, "final", (
                tail_audio, last_text, t_audio, last_text_change_t or t_audio,
                "eof", time.perf_counter(), gain.health(t_audio), next_has_overlap
            )))

    seq_counter += 1
    work_q.put((2, seq_counter, "stop", None))
    worker.join(timeout=30.0 if realtime else None)
    if pool is not None:
        pool.shutdown(wait=False)
    if power_optout:
        _set_power_throttling_optout(False)

    wall_total = max(0.001, time.perf_counter() - t_wall0)
    cpu_delta = max(0.0, _get_process_cpu_sec() - cpu0)
    cpu_avg_pct = round(100.0 * cpu_delta / (wall_total * float(eff_cores)), 1)

    p1_sorted = sorted(p1_ms_list) or [0.0]
    p1_p95 = p1_sorted[min(len(p1_sorted) - 1, int(len(p1_sorted) * 0.95))]
    emit({
        "type": "summary",
        "p1Frames": len(p1_ms_list),
        "p1AvgMs": round(sum(p1_ms_list) / max(1, len(p1_ms_list)), 2),
        "p1P95Ms": round(p1_p95, 2),
        "p1MaxMs": round(max(p1_sorted), 2),
        "p2Overflows": deadline_skips_ml,
        "deadlineSkips": deadline_skips_en + deadline_skips_ml,
        "deadlineSkipsEn": deadline_skips_en,
        "deadlineSkipsMl": deadline_skips_ml,
        "decodeErrorsEn": decode_errors_en,
        "decodeErrorsMl": decode_errors_ml,
        "droppedEmptyFinals": dropped_empty_finals,
        "cpuAvgPct": cpu_avg_pct,
        "wallTotalSec": round(wall_total, 3),
        "rssEndMb": _get_process_rss_mb(),
        "audioHealth": gain.health(t_audio),
        "powerStart": power_start,
        "powerEnd": _get_power_status(),
    })


def _run_ml_service_standby_daemon(p1_recognizer, en_refiner, ml_recognizer, max_utt_sec=5.0, deadline_sec=1.5, sv_recognizer=None, shared_ort_scorer=None):
    """Standby live daemon for Option A 'ml-service' mode (Zipformer + Parakeet + IndicConformer-ml, plus optional SraVaani)."""
    _set_power_throttling_optout(False)
    model_label = "Malayalam Service (Zipformer + Parakeet + IndicConformer-ml)"
    emit({
        "type": "warm",
        "protocolVersion": PROTOCOL_VERSION,
        "model": model_label,
        "power": _get_power_status(),
    })

    stop_evt = threading.Event()
    worship_evt = threading.Event()
    vocal_sep_ref = [None]
    vocal_sep_lock = threading.Lock()
    worship_wh_ref = [None]
    worship_wh_lock = threading.Lock()
    worship_ctc_ref = [shared_ort_scorer]
    worship_ctc_lock = threading.Lock()
    ml_ref_spotter_ref = [None]
    ml_ref_spotter_on = os.environ.get("VV_ML_REF_SPOTTER", "1" if shared_ort_scorer is not None else "0") == "1"
    worship_songs_ref = [[]]
    worship_meta_ref = {"physCores": _get_physical_core_count(), "logCores": os.cpu_count() or 1, "uvrThr": 0, "ctcThr": 0, "ecoQosOff": False}
    worker_thread = None

    def _worship_default_threads():
        phys = _get_physical_core_count()
        # With the unified single-worker interleaved scheduler + allow_spinning=0,
        # using up to 4 physical cores (never oversubscribing HT siblings) maximizes speed without 4+4 thrash.
        return min(4, max(2, phys))

    def _ensure_vocal_sep():
        try:
            import vocal_iso
        except Exception:
            return None
        with vocal_sep_lock:
            if vocal_sep_ref[0] is None and vocal_iso.is_vocal_model_installed():
                t_u0 = time.perf_counter()
                default_thr = _worship_default_threads()
                try:
                    uvr_thr = max(1, min(4, int(os.environ.get("VV_WORSHIP_UVR_THREADS", os.environ.get("VV_WORSHIP_THREADS", str(default_thr))))))
                except Exception:
                    uvr_thr = default_thr
                vocal_sep_ref[0] = vocal_iso.build_vocal_separator(threads=uvr_thr)
                worship_meta_ref["uvrThr"] = uvr_thr
                if vocal_sep_ref[0] is not None:
                    sys.stderr.write(f"[vocal-iso] loaded UVR-9703 in {(time.perf_counter()-t_u0)*1000.0:.0f}ms (threads={uvr_thr})\n")
            return vocal_sep_ref[0]

    def _ensure_worship_ctc():
        try:
            import worship_ctc
        except Exception:
            return None
        with worship_ctc_lock:
            if worship_ctc_ref[0] is None:
                default_thr = _worship_default_threads()
                try:
                    ctc_thr = max(1, min(4, int(os.environ.get("VV_WORSHIP_CTC_THREADS", os.environ.get("VV_WORSHIP_THREADS", str(default_thr))))))
                except Exception:
                    ctc_thr = default_thr
                sc = worship_ctc.WorshipCtcScorer(threads=ctc_thr)
                worship_meta_ref["ctcThr"] = ctc_thr
                if sc.load():
                    worship_ctc_ref[0] = sc
            sc = worship_ctc_ref[0]
            if sc is not None:
                worship_meta_ref["ctcThr"] = sc.threads
                if worship_songs_ref[0]:
                    sc.set_songs(worship_songs_ref[0])
            return sc

    def _ensure_ml_ref_spotter():
        if not ml_ref_spotter_on:
            return None
        try:
            import ml_ref_spotter
        except Exception:
            return None
        if ml_ref_spotter_ref[0] is None:
            default_thr = _worship_default_threads()
            sp = ml_ref_spotter.MlRefSpotter(threads=max(1, min(4, default_thr)), shared_scorer=worship_ctc_ref[0])
            if sp.load():
                ml_ref_spotter_ref[0] = sp
        return ml_ref_spotter_ref[0]

    def _ensure_worship_whisper():
        try:
            import vocal_iso
        except Exception:
            return None
        with worship_wh_lock:
            if worship_wh_ref[0] is None and vocal_iso.is_worship_whisper_installed():
                worship_wh_ref[0] = vocal_iso.build_worship_whisper(threads=4)
            return worship_wh_ref[0]

    def _open_source_main_thread(device, source_type, realtime=False):
        """Open the capture device on the calling (main) thread: on Windows the microphone stream cannot be
        started from a worker thread (PortAudio WDM-KS/WASAPI error -9999), while the worker can read it fine."""
        try:
            s = create_audio_source(source_type or "mic", device or "default", realtime=bool(realtime))
            s.open()
            return s
        except Exception as exc:
            emit({"type": "error", "error": str(exc)})
            emit({"type": "stopped"})
            return None

    def _listen_loop(src, device, source_type):
        eco_ok = _set_power_throttling_optout(True)
        worship_meta_ref["ecoQosOff"] = bool(eco_ok)
        gain = HeadroomGain()
        max_frames = max(10, round(float(max_utt_sec) / 0.2))
        stream = p1_recognizer.create_stream()

        # Pass-2 decoding (Parakeet + IndicConformer in parallel) runs on its own thread, in order.
        # Decoding inline would stop audio reading for 1-3 s per utterance and make the transcript lag further behind.
        import concurrent.futures
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=3 if sv_recognizer is not None else 2)
        work_q = queue.Queue()

        # 1-slot latest-wins Worship CTC queue: never drops the newest hop and caps qWait <= last decodeSec.
        w_slot_lock = threading.Lock()
        w_slot = {"item": None, "queued": False, "qDrop": 0}
        # Unified single-worker interleaved scheduler state (eliminates 4+4 AVX2 thrash & ctc_ort_lock starvation)
        u_sched = {
            "lp": None, "t": -1e9, "seq": 0, "blank": 0.90, "text": "",
            "isoSec": 0.0, "uvCtcSec": 0.0, "varDb": None,
            "stats": {}, "pendingUv": None,
            "phase": 0, "k": 1 if worship_meta_ref["physCores"] >= 6 else 2,
            "emaBp": 0.0, "emaUvr": 0.0, "emaUvCtc": 0.0, "emaDuty": 0.0,
            "overBpStreak": 0, "underDutyStreak": 0, "qHighStreak": 0, "overSatStreak": 0,
            "kOverStreak": 0, "kUnderStreak": 0,
            "overCycleStreak": 0, "pauseUntil": -1e9, "pauseDur": 15.0,
            "probeActive": False, "soloStartT": None, "lastSubmitT": -1e9,
            "sysSent": False, "lastErr": None,
        }

        def _reset_u_sched():
            u_sched.update({
                "lp": None, "t": -1e9, "seq": 0, "blank": 0.90, "text": "",
                "isoSec": 0.0, "uvCtcSec": 0.0, "varDb": None,
                "stats": {}, "pendingUv": None,
                "phase": 0, "k": 1 if worship_meta_ref["physCores"] >= 6 else 2,
                "emaBp": 0.0, "emaUvr": 0.0, "emaUvCtc": 0.0, "emaDuty": 0.0,
                "overBpStreak": 0, "underDutyStreak": 0, "qHighStreak": 0, "overSatStreak": 0,
                "kOverStreak": 0, "kUnderStreak": 0,
                "overCycleStreak": 0, "pauseUntil": -1e9, "pauseDur": 15.0,
                "probeActive": False, "soloStartT": None, "lastSubmitT": -1e9,
                "sysSent": False, "lastErr": None,
            })

        def _ewma(prev, val, alpha=0.25):
            return val if prev <= 0.0 else (alpha * val + (1.0 - alpha) * prev)

        def _decode_worker():
            last_ml = ""
            last_sv = ""
            while True:
                item = work_q.get()
                if item is None:
                    break
                try:
                    if item == "__worship_ctc__":
                        with w_slot_lock:
                            w_item = w_slot["item"]
                            w_slot["item"] = None
                            w_slot["queued"] = False
                            q_drop = w_slot["qDrop"]
                        if w_item is None or not worship_evt.is_set():
                            continue
                        audio_np, p1_text, t_aud, t_sp_end, ep_reason, t_enq, health_snap, had_overlap = w_item
                    else:
                        audio_np, p1_text, t_aud, t_sp_end, ep_reason, t_enq, health_snap, had_overlap = item
                        q_drop = 0
                    q_wait = max(0.0, time.perf_counter() - t_enq)
                    ep_wait = max(0.0, t_aud - t_sp_end)
                    audio_dur = len(audio_np) / float(SAMPLE_RATE)
                    if ep_reason == "worship_roll_8s":
                        import vocal_iso
                        import worship_ctc as _wc
                        ctc = worship_ctc_ref[0]
                        if ctc is None and worship_songs_ref[0]:
                            ctc = _ensure_worship_ctc()
                        if ctc is not None and ctc.has_songs():
                            t0_w = time.perf_counter()
                            # Effective quantized hop (200 ms chunks -> e.g. 1.5 -> 1.6, 2.0 -> 2.0, 2.2 -> 2.2)
                            hop_cfg = float(ctc_hop_state["cur"])
                            eff_hop = max(1.6, round(hop_cfg / 0.2) * 0.2)
                            k_cur = int(u_sched["k"])
                            uv_age_max = min(9.6, max(5.0, k_cur * eff_hop + eff_hop + 0.4))
                            uv_state = "ok"
                            uv_cadence = False
                            uv_ctc_sec_this = 0.0

                            # Phase A (K=2 odd hop): run pending UVR-CTC BEFORE BP so fused UVR is 1.6 s fresh
                            p_uv = u_sched["pendingUv"]
                            if p_uv is not None and (k_cur == 1 or u_sched["phase"] == 1):
                                u_sched["pendingUv"] = None
                                p_wav, p_t, p_iso, p_var, p_stats = p_uv
                                est_age = (t_aud - p_t) + (u_sched["emaUvCtc"] or 0.4)
                                if est_age > uv_age_max:
                                    uv_state = "staleSkip"
                                else:
                                    tc0 = time.perf_counter()
                                    try:
                                        lp_u = ctc.infer_logprobs(p_wav)
                                        uv_ctc_sec_this = time.perf_counter() - tc0
                                        u_sched["emaUvCtc"] = _ewma(u_sched["emaUvCtc"], uv_ctc_sec_this)
                                        u_blk = float(np.mean(np.exp(lp_u[:, _wc.BLANK_ID])))
                                        u_txt = _wc.greedy_decode_ctc(lp_u, ctc.id2t)
                                        u_sched["lp"] = lp_u
                                        u_sched["t"] = p_t
                                        u_sched["seq"] += 1
                                        u_sched["blank"] = u_blk
                                        u_sched["text"] = u_txt
                                        u_sched["isoSec"] = p_iso
                                        u_sched["uvCtcSec"] = uv_ctc_sec_this
                                        u_sched["varDb"] = p_var
                                        u_sched["stats"] = p_stats
                                        if p_var is not None and p_var > 4.0:
                                            if u_sched["soloStartT"] is None:
                                                u_sched["soloStartT"] = p_t
                                        else:
                                            u_sched["soloStartT"] = None
                                        if u_sched["probeActive"]:
                                            if bool(p_stats.get("uvFull")):
                                                # Cold 2-chunk full reset is ~2x slower than steady-state 1-chunk;
                                                # keep probeActive so the next incremental 1-chunk pass decides recovery.
                                                pass
                                            else:
                                                u_sched["probeActive"] = False
                                                cyc_per_hop = u_sched["emaBp"] + 0.5 * (p_iso + uv_ctc_sec_this)
                                                if cyc_per_hop <= 1.18 * eff_hop:
                                                    u_sched["pauseDur"] = 15.0
                                                    u_sched["overCycleStreak"] = 0
                                                else:
                                                    u_sched["pauseUntil"] = t_aud + 30.0
                                                    u_sched["pauseDur"] = 30.0
                                                    uv_state = "pause"
                                    except Exception as exc:
                                        u_sched["lastErr"] = f"uvCtc:{type(exc).__name__}"
                                        uv_state = "err"
                                        inc_uvr_buf.reset()
                                        sys.stderr.write(f"[worship-ctc] UVR-CTC error: {type(exc).__name__}\n")

                            # Phase B: Fast BP-CTC(T) -> emit immediately!
                            tb0 = time.perf_counter()
                            bp_wav = vocal_iso.clean_worship_audio(audio_np, sr=SAMPLE_RATE)
                            lp_bp_pre = None
                            try:
                                lp_bp_pre = ctc.infer_logprobs(bp_wav)
                            except Exception as exc:
                                u_sched["lastErr"] = f"bpCtc:{type(exc).__name__}"
                                sys.stderr.write(f"[worship-ctc] BP pre-infer error: {type(exc).__name__}\n")
                            bp_sec = time.perf_counter() - tb0
                            u_sched["emaBp"] = _ewma(u_sched["emaBp"], bp_sec)

                            u_lp = u_sched["lp"]
                            u_t = u_sched["t"]
                            u_seq = u_sched["seq"]
                            u_blk = u_sched["blank"]
                            u_txt = u_sched["text"]
                            u_iso = u_sched["isoSec"]
                            u_var = u_sched["varDb"]
                            u_stats = u_sched["stats"]
                            used_uvr = u_lp is not None and (t_aud - u_t) <= uv_age_max
                            uv_age = (t_aud - u_t) if used_uvr else None
                            iso_sec = u_iso if used_uvr else 0.0
                            var_db = u_var if used_uvr else None
                            if t_aud < u_sched["pauseUntil"]:
                                uv_state = "pause"
                            elif k_cur == 2 and u_sched["phase"] == 0 and uv_state == "ok":
                                uv_cadence = bool(used_uvr)
                                uv_state = "cadence" if used_uvr else "init"
                            elif not used_uvr and uv_state == "ok":
                                uv_state = "init"

                            # Continuous 2 Hz 24-band LogBand tail (max_frames=16 covers up to 8 s gap cleanly)
                            lb_frames = []
                            try:
                                lb_frames, new_lb_t = _wc.compute_logband_2hz_tail(
                                    audio_np, t_aud, last_t=ctc_hop_state["lbLastT"], max_frames=16
                                )
                                ctc_hop_state["lbLastT"] = new_lb_t
                            except Exception:
                                lb_frames = []

                            res_c = ctc.score_dual_branch(
                                None,
                                bp_wav,
                                used_uvr=used_uvr,
                                lp_bp_precomputed=lp_bp_pre,
                                lp_uv_precomputed=u_lp if used_uvr else None,
                                uv_blank_precomputed=u_blk if used_uvr else None,
                                uv_text_precomputed=u_txt if used_uvr else None,
                            )
                            decode_sec = time.perf_counter() - t0_w
                            if res_c is not None:
                                txt_c = (res_c.get("text") or "").strip()
                                err_emit = u_sched["lastErr"]
                                u_sched["lastErr"] = None
                                meta_out = {
                                    "uvBlank": res_c["uvBlank"],
                                    "bpBlank": res_c["bpBlank"],
                                    "usedUvr": bool(res_c["usedUvr"]),
                                    "hopSec": round(float(eff_hop), 2),
                                    "uvState": uv_state,
                                    "uvK": k_cur,
                                    "uvAgeMax": round(float(uv_age_max), 2),
                                    "dutyEma": round(float(u_sched["emaDuty"]), 2),
                                    "qDrop": int(q_drop),
                                    "bpSec": round(float(bp_sec), 3),
                                    **({"uvCtcSec": round(float(uv_ctc_sec_this), 3)} if uv_ctc_sec_this > 0 else {}),
                                    **({"uvCadence": True} if uv_cadence else {}),
                                    **({"varDb": round(float(var_db), 2)} if var_db is not None else {}),
                                    **({"uvAgeSec": round(float(uv_age), 2)} if uv_age is not None else {}),
                                    **({"uvSeqId": int(u_seq), "uvAudioEndT": round(float(u_t), 3)} if used_uvr else {}),
                                    **(u_stats if used_uvr and u_stats else {}),
                                    **({"uvErr": err_emit} if err_emit else {}),
                                    **({"lb2": lb_frames} if lb_frames else {}),
                                }
                                if not u_sched["sysSent"]:
                                    u_sched["sysSent"] = True
                                    pwr = _get_power_status()
                                    meta_out["sys"] = {
                                        "physCores": worship_meta_ref["physCores"],
                                        "logCores": worship_meta_ref["logCores"],
                                        "ortCtcThr": worship_meta_ref["ctcThr"],
                                        "ortUvrThr": worship_meta_ref["uvrThr"],
                                        "allowSpin": 0,
                                        "ecoQosOff": worship_meta_ref["ecoQosOff"],
                                        "onBattery": bool(pwr.get("onBattery")),
                                        "powerSaver": bool(pwr.get("powerSaver")),
                                    }
                                ev_obj = {
                                    "type": "final",
                                    "text": txt_c,
                                    "rawText": None,
                                    "lang": "ml",
                                    "route": "worship",
                                    "tAudio": round(t_aud, 3),
                                    "tWall": round(decode_sec, 4),
                                    "tSpeechEnd": round(t_aud, 3),
                                    "epReason": "worship_roll_ctc",
                                    "epWaitSec": 0.0,
                                    "queueWaitSec": round(q_wait, 4),
                                    "decodeSec": round(decode_sec, 4),
                                    "decodeEnSec": 0.0,
                                    "decodeMlSec": round(float(res_c.get("elapsedSec") or 0.0), 4),
                                    "audioDurSec": round(audio_dur, 3),
                                    "totalSec": round(q_wait + decode_sec, 4),
                                    "rtf": round(decode_sec / audio_dur, 4) if audio_dur > 0 else 0.0,
                                    "rssMb": _get_process_rss_mb(),
                                    "vocalIsolated": bool(res_c.get("usedUvr")),
                                    "vocalIsoSec": round(float(iso_sec or 0.0), 4),
                                    "audioHealth": health_snap,
                                    "ctcScores": res_c["scores"],
                                    "ctcMeta": meta_out,
                                }
                                if txt_c:
                                    ev_obj["altText"] = txt_c
                                    ev_obj["altLang"] = "ml"
                                emit(ev_obj)

                            # Phase C (post-emit idle slack): run UVR(T) — and UVR-CTC(T) immediately if K==1!
                            want_uvr = len(audio_np) >= int(5.5 * SAMPLE_RATE) and float(np.max(np.abs(audio_np))) >= 0.002
                            if u_sched["pauseUntil"] > -1e8 and t_aud >= u_sched["pauseUntil"]:
                                u_sched["pauseUntil"] = -1e9
                                u_sched["probeActive"] = True
                            paused = t_aud < u_sched["pauseUntil"]
                            # Ensure solo probing never exceeds inc_uvr_buf max_step_sec (4.95s), avoiding 2x slower 3.3s full resets.
                            solo_ok = (
                                u_sched["soloStartT"] is not None
                                and (t_aud - u_sched["soloStartT"]) >= 4.8
                                and (t_aud - u_sched["lastSubmitT"]) < max(0.0, 4.95 - eff_hop)
                            )
                            run_uv_now = want_uvr and (not paused) and (not solo_ok) and (k_cur == 1 or u_sched["phase"] == 0)
                            if run_uv_now and worship_evt.is_set():
                                sep = _ensure_vocal_sep()
                                if sep is not None:
                                    try:
                                        uv_wav, iso_s = inc_uvr_buf.isolate(sep, audio_np, t_aud, single_chunk_only=(k_cur >= 2))
                                        v_db = _wc.compute_var_db(audio_np, inc_uvr_buf.last_raw_stem(), sr=SAMPLE_RATE)
                                        uv_stats = inc_uvr_buf.last_stats()
                                        # Only update steady-state emaUvr from 1-chunk passes (not 2x cold full resets)
                                        if not uv_stats.get("uvFull") or len(audio_np) <= int(6.5 * SAMPLE_RATE):
                                            u_sched["emaUvr"] = _ewma(u_sched["emaUvr"], iso_s)
                                        u_sched["lastSubmitT"] = t_aud
                                        if k_cur == 1 and iso_s > 0.70 * eff_hop:
                                            # Immediate K=1->K=2 deferral prevents 3+ s overload spikes & startup qDrops on 4C CPUs
                                            u_sched["pendingUv"] = (uv_wav, t_aud, iso_s, v_db, uv_stats)
                                            u_sched["k"] = 2
                                            u_sched["phase"] = 0
                                            u_sched["kOverStreak"] = 0
                                            k_cur = 2
                                            if (not env_hop_locked) and iso_s > 0.85 * eff_hop and hop_cfg < 2.0:
                                                ctc_hop_state["cur"] = 2.0
                                                worship_ctc_buf.set_hop_sec(2.0)
                                                hop_cfg = 2.0
                                                eff_hop = 2.0
                                        elif k_cur == 1:
                                            tc0 = time.perf_counter()
                                            lp_u = ctc.infer_logprobs(uv_wav)
                                            uc_s = time.perf_counter() - tc0
                                            u_sched["emaUvCtc"] = _ewma(u_sched["emaUvCtc"], uc_s)
                                            u_blk = float(np.mean(np.exp(lp_u[:, _wc.BLANK_ID])))
                                            u_txt = _wc.greedy_decode_ctc(lp_u, ctc.id2t)
                                            u_sched["lp"] = lp_u
                                            u_sched["t"] = t_aud
                                            u_sched["seq"] += 1
                                            u_sched["blank"] = u_blk
                                            u_sched["text"] = u_txt
                                            u_sched["isoSec"] = iso_s
                                            u_sched["uvCtcSec"] = uc_s
                                            u_sched["varDb"] = v_db
                                            u_sched["stats"] = uv_stats
                                            if v_db is not None and v_db > 4.0:
                                                if u_sched["soloStartT"] is None:
                                                    u_sched["soloStartT"] = t_aud
                                            else:
                                                u_sched["soloStartT"] = None
                                        else:
                                            u_sched["pendingUv"] = (uv_wav, t_aud, iso_s, v_db, uv_stats)
                                    except Exception as exc:
                                        u_sched["lastErr"] = f"uvr:{type(exc).__name__}"
                                        inc_uvr_buf.reset()
                                        u_sched["pendingUv"] = None
                                        sys.stderr.write(f"[worship-ctc] UVR error: {type(exc).__name__}\n")

                            # Adaptive K=1/2 & hop_sec duty-cycle governor (with hysteresis to stop hairline flapping) + thermal circuit breaker
                            est_k1 = u_sched["emaBp"] + u_sched["emaUvr"] + u_sched["emaUvCtc"]
                            est_k2 = u_sched["emaBp"] + 0.5 * (u_sched["emaUvr"] + u_sched["emaUvCtc"])
                            if u_sched["emaUvr"] > 0.0 and u_sched["emaUvCtc"] > 0.0:
                                k1_hi = (0.94 if worship_meta_ref["physCores"] >= 6 else 0.78) * eff_hop
                                k1_lo = (0.88 if worship_meta_ref["physCores"] >= 6 else 0.68) * eff_hop
                                if k_cur == 1:
                                    if est_k1 > 1.35 * eff_hop:
                                        u_sched["k"] = 2
                                        u_sched["phase"] = 0
                                        u_sched["kOverStreak"] = 0
                                        k_cur = 2
                                    elif est_k1 > k1_hi:
                                        u_sched["kOverStreak"] += 1
                                        if u_sched["kOverStreak"] >= 3:
                                            u_sched["k"] = 2
                                            u_sched["phase"] = 0
                                            u_sched["kOverStreak"] = 0
                                            k_cur = 2
                                    else:
                                        u_sched["kOverStreak"] = 0
                                else:
                                    if est_k1 <= k1_lo:
                                        u_sched["kUnderStreak"] += 1
                                        if u_sched["kUnderStreak"] >= 5:
                                            u_sched["k"] = 1
                                            u_sched["phase"] = 0
                                            u_sched["kUnderStreak"] = 0
                                            k_cur = 1
                                    else:
                                        u_sched["kUnderStreak"] = 0
                            duty = (est_k1 if k_cur == 1 else est_k2) / max(eff_hop, 0.5)
                            u_sched["emaDuty"] = _ewma(u_sched["emaDuty"], duty)
                            u_sched["qHighStreak"] = u_sched["qHighStreak"] + 1 if q_wait >= 1.8 else 0
                            u_sched["overSatStreak"] = u_sched["overSatStreak"] + 1 if (k_cur == 2 and u_sched["emaDuty"] > 1.01) else 0
                            if (u_sched["emaBp"] > 0.52 * eff_hop) or (k_cur == 2 and u_sched["emaDuty"] > 0.96) or (q_wait >= 1.4):
                                u_sched["overBpStreak"] += 1
                                u_sched["underDutyStreak"] = 0
                            elif u_sched["emaDuty"] < 0.65:
                                u_sched["underDutyStreak"] += 1
                                u_sched["overBpStreak"] = 0
                            else:
                                u_sched["overBpStreak"] = 0
                                u_sched["underDutyStreak"] = 0

                            if not env_hop_locked:
                                hop_steps = (1.5, 2.0, 2.2, 2.6, 3.0)
                                if (u_sched["overBpStreak"] >= 2 or u_sched["qHighStreak"] >= 2) and hop_cfg < 2.6:
                                    nxt = next((h for h in hop_steps if h > hop_cfg + 0.05 and h <= 2.6), 2.6)
                                    ctc_hop_state["cur"] = nxt
                                    worship_ctc_buf.set_hop_sec(nxt)
                                    u_sched["overBpStreak"] = 0
                                    u_sched["overSatStreak"] = 0
                                    u_sched["qHighStreak"] = 0
                                elif (u_sched["overSatStreak"] >= 4 or u_sched["qHighStreak"] >= 2) and hop_cfg < 3.0:
                                    ctc_hop_state["cur"] = 3.0
                                    worship_ctc_buf.set_hop_sec(3.0)
                                    u_sched["overBpStreak"] = 0
                                    u_sched["overSatStreak"] = 0
                                    u_sched["qHighStreak"] = 0
                                elif u_sched["underDutyStreak"] >= 20 and hop_cfg > ctc_hop_base + 0.05:
                                    prv = max((h for h in hop_steps if h < hop_cfg - 0.05), default=ctc_hop_base)
                                    ctc_hop_state["cur"] = max(ctc_hop_base, prv)
                                    worship_ctc_buf.set_hop_sec(ctc_hop_state["cur"])
                                    u_sched["underDutyStreak"] = 0

                            # Only trip thermal pause after hop_sec has already stepped up to 3.0 s
                            if not paused and u_sched["emaUvr"] > 0.0 and eff_hop >= 2.95 and (
                                (k_cur == 2 and u_sched["emaDuty"] > 1.18) or u_sched["qHighStreak"] >= 3
                            ):
                                u_sched["overCycleStreak"] += 1
                            else:
                                u_sched["overCycleStreak"] = 0
                            if not paused and u_sched["overCycleStreak"] >= 3:
                                u_sched["pauseUntil"] = t_aud + u_sched["pauseDur"]
                                u_sched["pendingUv"] = None
                                u_sched["overCycleStreak"] = 0
                                u_sched["qHighStreak"] = 0
                                sys.stderr.write(f"[worship-ctc] thermal pause for {u_sched['pauseDur']:.0f}s at tA={t_aud:.1f}s (duty={u_sched['emaDuty']:.2f})\n")

                            if k_cur == 2:
                                u_sched["phase"] = 1 - u_sched["phase"]
                            else:
                                u_sched["phase"] = 0
                            continue
                        sep = _ensure_vocal_sep()
                        t0_w = time.perf_counter()
                        cleaned, iso_sec, used_uvr = vocal_iso.preprocess_worship_audio(audio_np, sep=sep, sr=SAMPLE_RATE)
                        fut_ml = pool.submit(decode_ml_utterance, ml_recognizer, cleaned)
                        fut_sv = pool.submit(decode_sravaani_utterance, sv_recognizer, cleaned) if sv_recognizer is not None else None
                        ml_t, d_ml = "", 0.0
                        sv_t, d_sv = "", 0.0
                        try:
                            ml_t, d_ml = fut_ml.result()
                        except Exception as exc:
                            sys.stderr.write(f"[worship] Malayalam decode error: {exc}\n")
                        if fut_sv is not None:
                            try:
                                sv_t, d_sv = fut_sv.result()
                            except Exception as exc:
                                sys.stderr.write(f"[worship] SraVaani decode error: {exc}\n")
                        decode_sec = time.perf_counter() - t0_w
                        ml_t = (ml_t or "").strip()
                        sv_t = (sv_t or "").strip()
                        final_txt = ml_t or sv_t
                        if not final_txt:
                            continue
                        ev_obj = {
                            "type": "final",
                            "text": final_txt,
                            "rawText": None,
                            "lang": "ml",
                            "route": "worship",
                            "tAudio": round(t_aud, 3),
                            "tWall": round(decode_sec, 4),
                            "tSpeechEnd": round(t_aud, 3),
                            "epReason": "worship_roll_8s",
                            "epWaitSec": 0.0,
                            "queueWaitSec": round(q_wait, 4),
                            "decodeSec": round(decode_sec, 4),
                            "decodeEnSec": 0.0,
                            "decodeMlSec": round(float(d_ml or 0.0), 4),
                            "audioDurSec": round(audio_dur, 3),
                            "totalSec": round(q_wait + decode_sec, 4),
                            "rtf": round(decode_sec / audio_dur, 4) if audio_dur > 0 else 0.0,
                            "rssMb": _get_process_rss_mb(),
                            "vocalIsolated": bool(used_uvr),
                            "vocalIsoSec": round(float(iso_sec or 0.0), 4),
                            "audioHealth": health_snap,
                        }
                        if ml_t:
                            ev_obj["altText"] = ml_t
                            ev_obj["altLang"] = "ml"
                        if sv_t:
                            ev_obj["altText2"] = sv_t
                            ev_obj["altLang2"] = "ml"
                            ev_obj["decodeSvSec"] = round(float(d_sv or 0.0), 4)
                        emit(ev_obj)
                        continue
                    spot_box = [None]

                    def _decode_ml_live(a):
                        if shared_ort_scorer is not None:
                            txt, lp, sec = shared_ort_scorer.decode_text_and_logprobs(a)
                            spot_box[0] = lp
                            return txt, sec
                        return decode_ml_utterance(ml_recognizer, a)

                    res = ml_service_decode_utterance(
                        audio_np, p1_text,
                        lambda a, t: refine_utterance(en_refiner, a, t) if en_refiner else (t, 0.0),
                        _decode_ml_live,
                        pool, ep_wait, q_wait, audio_dur, True, deadline_sec, had_overlap, last_ml,
                        (lambda a: decode_sravaani_utterance(sv_recognizer, a)) if sv_recognizer is not None else None,
                        last_sv,
                    )
                    last_ml = res["last_ml_final"]
                    last_sv = res["last_sv_final"]
                    decode_sec = res["decode_sec"]
                    # Never resurrect Pass-1 Zipformer silence hallucinations ("AND") when Pass-2 ran cleanly and returned empty
                    p1_fallback = p1_text if (en_refiner is None or res["en_errors"] > 0) else ""
                    final_txt = res["text"] or res["alt_text"] or res["alt_text2"] or p1_fallback or ""
                    if not final_txt:
                        continue
                    ev_obj = {
                        "type": "final",
                        "text": final_txt,
                        "rawText": p1_text or None,
                        "lang": "en" if (res["text"] or p1_fallback) else "ml",
                        "route": res["route"],
                        "tAudio": round(t_aud, 3),
                        "tWall": round(decode_sec, 4),
                        "tSpeechEnd": round(t_sp_end, 3),
                        "epReason": ep_reason,
                        "epWaitSec": round(ep_wait, 4),
                        "queueWaitSec": round(q_wait, 4),
                        "decodeSec": round(decode_sec, 4),
                        "decodeEnSec": round(res["decode_en_sec"], 4),
                        "decodeMlSec": round(res["decode_ml_sec"], 4),
                        "audioDurSec": round(audio_dur, 3),
                        "totalSec": round(ep_wait + q_wait + decode_sec, 4),
                        "rtf": round(decode_sec / audio_dur, 4) if audio_dur > 0 else 0.0,
                        "rssMb": _get_process_rss_mb(),
                        "audioHealth": health_snap,
                    }
                    if res["alt_text"]:
                        ev_obj["altText"] = res["alt_text"]
                        ev_obj["altLang"] = res["alt_lang"]
                    if res["alt_text2"]:
                        ev_obj["altText2"] = res["alt_text2"]
                        ev_obj["altLang2"] = res["alt_lang2"]
                        ev_obj["decodeSvSec"] = round(res["decode_sv_sec"], 4)
                    if res["skip_reason"]:
                        ev_obj["skipReason"] = res["skip_reason"]
                    if ml_ref_spotter_on and audio_dur >= 0.6:
                        try:
                            sp = _ensure_ml_ref_spotter()
                            if sp is not None:
                                qc = None
                                if spot_box[0] is not None:
                                    spot, qc = sp.spot_logprobs_detailed(spot_box[0])
                                elif shared_ort_scorer is None:
                                    spot, _ = sp.infer_and_spot(audio_np)
                                else:
                                    spot = None
                                if spot is not None:
                                    ev_obj["mlRefSpot"] = spot
                                elif qc is not None:
                                    ev_obj["mlRefCand"] = qc
                        except Exception as exc:
                            sys.stderr.write(f"[ml-ref-spotter] spot failed: {exc}\n")
                    emit(ev_obj)
                except Exception as exc:
                    sys.stderr.write(f"[ml-service] utterance failed: {exc}\n")

        decode_worker = threading.Thread(target=_decode_worker, daemon=True)
        decode_worker.start()

        # Non-blocking async Deep Worship lane (whisper-small-ml): keeps only the freshest 8 s window
        # so the fast 0.7 s IndicConformer+SraVaani lane is never delayed.
        wh_slot = [None]
        wh_lock = threading.Lock()
        wh_wake = threading.Event()
        wh_stop = threading.Event()

        def _worship_whisper_worker():
            import vocal_iso
            while not wh_stop.is_set():
                wh_wake.wait(timeout=0.5)
                wh_wake.clear()
                if wh_stop.is_set():
                    break
                with wh_lock:
                    job = wh_slot[0]
                    wh_slot[0] = None
                if job is None or not worship_evt.is_set():
                    continue
                rec_w = _ensure_worship_whisper()
                if rec_w is None:
                    continue
                w_np, t_aud_w, h_snap = job
                try:
                    w_txt, d_w = vocal_iso.decode_worship_whisper(rec_w, w_np, sr=SAMPLE_RATE, max_tokens_per_second="12")
                    w_txt = (w_txt or "").strip()
                    if not w_txt or not worship_evt.is_set():
                        continue
                    w_dur = len(w_np) / float(SAMPLE_RATE)
                    emit({
                        "type": "final",
                        "text": w_txt,
                        "rawText": None,
                        "lang": "ml",
                        "altText": w_txt,
                        "altLang": "ml",
                        "route": "worship",
                        "tAudio": round(t_aud_w, 3),
                        "tWall": round(d_w, 4),
                        "tSpeechEnd": round(t_aud_w, 3),
                        "epReason": "worship_whisper",
                        "epWaitSec": 0.0,
                        "queueWaitSec": 0.0,
                        "decodeSec": round(d_w, 4),
                        "decodeEnSec": 0.0,
                        "decodeMlSec": round(d_w, 4),
                        "audioDurSec": round(w_dur, 3),
                        "totalSec": round(d_w, 4),
                        "rtf": round(d_w / w_dur, 4) if w_dur > 0 else 0.0,
                        "rssMb": _get_process_rss_mb(),
                        "vocalIsolated": True,
                        "vocalIsoSec": 0.0,
                        "audioHealth": h_snap,
                    })
                except Exception as exc:
                    sys.stderr.write(f"[worship-whisper] decode error: {exc}\n")

        wh_worker = threading.Thread(target=_worship_whisper_worker, daemon=True)
        wh_worker.start()

        import vocal_iso
        ctc_hop_base = 1.5
        env_hop_locked = False
        try:
            raw_env_hop = os.environ.get("VV_WORSHIP_HOP_SEC")
            if raw_env_hop is not None and raw_env_hop.strip() != "":
                env_hop = float(raw_env_hop)
                if 1.5 <= env_hop <= 8.0:
                    ctc_hop_base = env_hop
                    env_hop_locked = True
        except Exception:
            ctc_hop_base = 1.5
            env_hop_locked = False
        ctc_hop_state = {"cur": ctc_hop_base, "ema": 0.0, "fast_streak": 0, "lbLastT": -1e9}
        inc_uvr_buf = vocal_iso.IncrementalUvrBuffer(sr=SAMPLE_RATE, chunk_core_sec=5.5, rpad_sec=0.30, fade_sec=0.25, max_step_sec=4.95)
        worship_buf = vocal_iso.RollingWorshipBuffer(window_sec=8.0, hop_sec=3.0, sr=SAMPLE_RATE)
        worship_ctc_buf = vocal_iso.RollingWorshipBuffer(window_sec=11.5, hop_sec=ctc_hop_base, sr=SAMPLE_RATE)
        prev_worship = False
        utt_frames = []
        last_text = ""
        last_text_change_t = 0.0
        t_speech_end = 0.0
        rms_hist = deque(maxlen=25)
        in_speech = False
        t_audio = 0.0
        next_has_overlap = False
        try:
            emit({
                "type": "ready",
                "protocolVersion": PROTOCOL_VERSION,
                "device": str(device or "default"),
                "sourceType": src.source_type,
                "sourceLabel": src.label(),
                "model": model_label,
                "power": _get_power_status(),
            })
            while not stop_evt.is_set():
                frame = src.read_frame(timeout=0.25)
                if frame is None:
                    continue
                chunk = frame[1] if isinstance(frame, tuple) else frame
                t_audio += len(chunk) / float(SAMPLE_RATE)
                p1_chunk = gain.process(chunk)
                rms = float(np.sqrt(np.mean(p1_chunk * p1_chunk))) if len(p1_chunk) else 0.0
                emit({"type": "level", "rms": round(rms, 4), "audioHealth": gain.health(t_audio)})

                is_worship = worship_evt.is_set()
                if is_worship != prev_worship:
                    prev_worship = is_worship
                    worship_buf.reset()
                    worship_ctc_buf.set_hop_sec(ctc_hop_base)
                    worship_ctc_buf.reset()
                    inc_uvr_buf.reset()
                    with w_slot_lock:
                        w_slot["item"] = None
                        w_slot["queued"] = False
                        w_slot["qDrop"] = 0
                    _reset_u_sched()
                    ctc_hop_state["cur"] = ctc_hop_base
                    ctc_hop_state["ema"] = 0.0
                    ctc_hop_state["fast_streak"] = 0
                    ctc_hop_state["lbLastT"] = -1e9
                    p1_recognizer.reset(stream)
                    utt_frames = []
                    last_text = ""
                    last_text_change_t = t_audio
                    t_speech_end = 0.0
                    in_speech = False
                    next_has_overlap = False
                if is_worship:
                    # Prefer closed-set 11.5 s / 2.0 s CTC rolling buffer when scheduled Malayalam songs are loaded
                    ctc_ready = bool(worship_songs_ref[0]) and (worship_ctc_ref[0] is None or worship_ctc_ref[0].has_songs())
                    win_np = worship_ctc_buf.push(chunk) if ctc_ready else worship_buf.push(chunk)
                    if win_np is not None and float(np.max(np.abs(win_np))) >= 0.002:
                        h_snap = gain.health(t_audio)
                        if ctc_ready:
                            # 1-slot overwrite-oldest (latest-wins): never drops newest hop, caps qWait <= decodeSec
                            need_wake = False
                            with w_slot_lock:
                                if w_slot["item"] is not None:
                                    w_slot["qDrop"] += 1
                                w_slot["item"] = (win_np, "", t_audio, t_audio, "worship_roll_8s", time.perf_counter(), h_snap, False)
                                if not w_slot["queued"]:
                                    w_slot["queued"] = True
                                    need_wake = True
                            if need_wake:
                                work_q.put("__worship_ctc__")
                        elif work_q.qsize() < 2:
                            work_q.put((win_np, "", t_audio, t_audio, "worship_roll_8s", time.perf_counter(), h_snap, False))
                        if not ctc_ready and (worship_wh_ref[0] is not None or vocal_iso.is_worship_whisper_installed()):
                            with wh_lock:
                                wh_slot[0] = (win_np, t_audio, h_snap)
                            wh_wake.set()
                    continue

                stream.accept_waveform(SAMPLE_RATE, p1_chunk)
                while p1_recognizer.is_ready(stream):
                    p1_recognizer.decode_stream(stream)
                text = (p1_recognizer.get_result(stream) or "").strip()
                if text != last_text:
                    last_text = text
                    last_text_change_t = t_audio
                    if text and (rms >= 0.0015 or in_speech):
                        in_speech = True
                        emit({"type": "partial", "text": text, "tAudio": round(t_audio, 3)})

                if rms >= 0.003 or (text and rms >= 0.0015):
                    in_speech = True
                rms_hist.append(rms)
                if len(rms_hist) >= 5:
                    s_rms = sorted(rms_hist)
                    noise_floor = s_rms[len(s_rms) // 5]
                else:
                    noise_floor = min(rms_hist)
                speech_thresh = max(0.005, noise_floor * 1.8)
                if rms >= speech_thresh:
                    t_speech_end = t_audio
                if in_speech:
                    utt_frames.append(p1_chunk)

                is_ep = p1_recognizer.is_endpoint(stream)
                if is_ep and _hold_for_incomplete_ref(text, t_audio - last_text_change_t):
                    is_ep = False
                ep_reason = "normal" if is_ep else None
                if not is_ep and in_speech and text and (t_audio - last_text_change_t) >= 0.4 and _has_complete_ref_hint(text):
                    is_ep = True
                    ep_reason = "adaptive_0.4s"
                if not is_ep and in_speech and len(utt_frames) >= max_frames + _cap_extension_frames(text):
                    is_ep = True
                    ep_reason = "cap_8s_split"

                if is_ep:
                    had_overlap = next_has_overlap
                    next_has_overlap = False
                    carry = []
                    if ep_reason == "cap_8s_split" and len(utt_frames) > 10:
                        head, carry = _split_at_lowest_energy(utt_frames, tail_window=5)
                        audio_np = np.concatenate(head) if head else None
                        overlap = head[-5:] if len(head) >= 5 else list(head)
                        carry = list(overlap) + list(carry)
                        next_has_overlap = bool(overlap)
                    else:
                        audio_np = np.concatenate(utt_frames) if utt_frames else None

                    if audio_np is not None and len(audio_np) >= SAMPLE_RATE // 4 and float(np.max(np.abs(audio_np))) >= 0.0015:
                        t_sp_end = t_speech_end if t_speech_end > 0 else (last_text_change_t if last_text_change_t > 0 else t_audio)
                        # Decoding runs on a worker thread so this loop keeps reading audio and updating partials
                        work_q.put((audio_np, text, t_audio, t_sp_end, ep_reason, time.perf_counter(), gain.health(t_audio), had_overlap))

                    p1_recognizer.reset(stream)
                    utt_frames = list(carry)
                    last_text = ""
                    last_text_change_t = t_audio
                    t_speech_end = 0.0
                    in_speech = bool(carry)
        except Exception as exc:
            emit({"type": "error", "error": str(exc)})
        finally:
            wh_stop.set()
            wh_wake.set()
            work_q.put(None)
            decode_worker.join(timeout=10.0)
            wh_worker.join(timeout=2.0)
            pool.shutdown(wait=False)
            if src is not None:
                try:
                    src.close()
                except Exception:
                    pass
            _set_power_throttling_optout(False)
            emit({"type": "stopped"})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except Exception:
            continue
        action = cmd.get("cmd")
        if action == "start":
            if worker_thread and worker_thread.is_alive():
                stop_evt.set()
                worker_thread.join(timeout=3.0)
            stop_evt.clear()
            _dev, _stype = cmd.get("device", "default"), cmd.get("sourceType", "mic")
            _src = _open_source_main_thread(_dev, _stype, realtime=bool(cmd.get("realtime")))
            if _src is None:
                continue
            worker_thread = threading.Thread(
                target=_listen_loop,
                args=(_src, _dev, _stype),
                daemon=True,
            )
            worker_thread.start()
        elif action == "worship":
            if cmd.get("active"):
                if isinstance(cmd.get("songs"), list):
                    worship_songs_ref[0] = cmd.get("songs")
                worship_evt.set()
                threading.Thread(target=_ensure_vocal_sep, daemon=True).start()
                if worship_songs_ref[0]:
                    threading.Thread(target=_ensure_worship_ctc, daemon=True).start()
                else:
                    threading.Thread(target=_ensure_worship_whisper, daemon=True).start()
            else:
                worship_evt.clear()
                worship_songs_ref[0] = []
        elif action == "worship_songs":
            if isinstance(cmd.get("songs"), list):
                worship_songs_ref[0] = cmd.get("songs")
                if worship_evt.is_set() and worship_songs_ref[0]:
                    threading.Thread(target=_ensure_worship_ctc, daemon=True).start()
        elif action == "stop":
            stop_evt.set()
            if worker_thread and worker_thread.is_alive():
                worker_thread.join(timeout=3.0)
        elif action == "quit":
            stop_evt.set()
            if worker_thread and worker_thread.is_alive():
                worker_thread.join(timeout=3.0)
            break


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
    parser.add_argument("--language", choices=["en", "ml", "ml-service"], default="en")
    parser.add_argument("--ml-model-dir", default=None, help="Folder with model.int8.onnx + tokens.txt (IndicConformer-ml)")
    parser.add_argument("--ml-threads", type=int, default=None, help="Defaults to min(4, max(1, physical_cores - 1))")
    parser.add_argument("--sv-model-dir", default=None, help="Optional SraVaani-1.0 int8 CTC folder (second Malayalam engine in ml-service mode)")
    parser.add_argument("--ml-max-utt-sec", type=float, default=5.0, help="Max utterance cap in ml mode (default 5.0)")
    parser.add_argument("--en-max-utt-sec", type=float, default=None, help="Override max utterance cap in en concurrent mode (default 8.0)")
    parser.add_argument("--no-adaptive-ep", action="store_true", help="Disable 0.4s adaptive endpointing (for controlled ablation)")
    parser.add_argument("--ml-service-exec", choices=["sequential", "parallel"], default="sequential", help="Execution mode for ml-service Pass-2 (sequential or parallel 2+2)")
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

    if args.standby or args.power_optout:
        _set_power_throttling_optout(True)
    if args.standby:
        _start_panic_hotkey_thread()

    if args.language == "ml":
        if not args.ml_model_dir:
            emit({"type": "error", "error": "Malayalam model directory not provided (--ml-model-dir)."})
            return
        try:
            default_ml_threads = min(4, max(1, effective_cores - 1))
            ml_threads = args.ml_threads if args.ml_threads is not None else default_ml_threads
            ml_threads = min(max(1, ml_threads), max(1, effective_cores))
            ml_recognizer = build_malayalam_recognizer(args.ml_model_dir, threads=ml_threads)
        except Exception as exc:
            emit({"type": "error", "error": str(exc)})
            return
        if args.wav:
            _run_ml_wav_concurrent_replay(
                ml_recognizer,
                args.wav,
                realtime=args.realtime,
                max_sec=args.max_sec,
                threads=ml_threads,
                affinity_cpu_ids=affinity_cpu_ids,
                max_utt_sec=args.ml_max_utt_sec,
                power_optout=True,
            )
        elif args.standby:
            _run_ml_standby_daemon(ml_recognizer, max_utt_sec=args.ml_max_utt_sec)
        else:
            emit({"type": "error", "error": "Direct --language ml live mode requires --standby or --wav."})
        return

    if args.language == "ml-service":
        if not args.ml_model_dir:
            emit({"type": "error", "error": "Malayalam model directory not provided (--ml-model-dir)."})
            return
        recognizer, hw_path = build_recognizer(args.model_dir, p1_threads, args.hotwords_score)
        try:
            en_refiner, _ = build_refiner(
                args.whisper_cache,
                p2_threads,
                cpu_only=args.cpu_only,
                model_override=args.whisper_model,
                refiner_mode="parakeet",
                parakeet_dir=args.parakeet_dir,
            )
            default_ml_threads = min(4, max(2, _get_physical_core_count()))
            ml_threads = args.ml_threads if args.ml_threads is not None else default_ml_threads
            ml_threads = min(max(1, ml_threads), max(1, effective_cores))
            ml_recognizer, shared_ort_scorer = _build_unified_ml_backend(args.ml_model_dir, ml_threads)
            sv_recognizer = None
            if args.sv_model_dir:
                # Optional extra engine: a load failure must never stop the app, only drop the extra transcript.
                try:
                    sv_recognizer = build_sravaani_recognizer(args.sv_model_dir, threads=min(2, ml_threads))
                except Exception as exc:
                    sys.stderr.write(f"[ml-service] SraVaani disabled: {exc}\n")
            if args.wav:
                _run_ml_service_wav_concurrent_replay(
                    recognizer,
                    en_refiner,
                    ml_recognizer,
                    args.wav,
                    realtime=args.realtime,
                    max_sec=args.max_sec,
                    p1_threads=p1_threads,
                    p2_threads=p2_threads,
                    affinity_cpu_ids=affinity_cpu_ids,
                    max_utt_sec=args.ml_max_utt_sec,
                    deadline_sec=args.deadline_sec,
                    exec_mode=args.ml_service_exec,
                    power_optout=True,
                    adaptive_ep=not args.no_adaptive_ep,
                    sv_recognizer=sv_recognizer,
                    shared_ort_scorer=shared_ort_scorer,
                )
            elif args.standby:
                _run_ml_service_standby_daemon(
                    recognizer,
                    en_refiner,
                    ml_recognizer,
                    max_utt_sec=args.ml_max_utt_sec,
                    deadline_sec=args.deadline_sec,
                    sv_recognizer=sv_recognizer,
                    shared_ort_scorer=shared_ort_scorer,
                )
            else:
                emit({"type": "error", "error": "Direct --language ml-service live mode requires --standby or --wav."})
        except Exception as exc:
            emit({"type": "error", "error": str(exc)})
        finally:
            try:
                os.remove(hw_path)
            except OSError:
                pass
        return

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
                    max_utt_sec=args.en_max_utt_sec,
                    adaptive_ep=not args.no_adaptive_ep,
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
