#!/usr/bin/env python3
"""
Unified AudioSource abstraction for Voice Assist for VerseVIEW.

Provides a single interface for all audio inputs:
  - MicSource            (microphone / line-in via sounddevice / PortAudio)
  - WasapiLoopbackSource (Windows WASAPI loopback via pyaudiowpatch, zero mic needed)
  - WavFileSource        (WAV file replay — used by the real-time replay harness)

INVARIANT: This module and the entire listener app NEVER open an audio output stream
or play audio, guaranteeing that WASAPI loopback can never capture the app's own audio.
"""
from abc import ABC, abstractmethod
import os
import queue
import time
import wave
from typing import Callable, Optional, Tuple

import numpy as np

SAMPLE_RATE = 16000


class AudioSourceError(RuntimeError):
    """Typed error raised on missing device, unplug, or audio stream failure."""

    def __init__(self, message: str, code: str = "audio_error"):
        super().__init__(message)
        self.code = code


def downsample_to_16k(raw_chunk: np.ndarray, capture_sr: int, target_sr: int = SAMPLE_RATE) -> np.ndarray:
    """Bandlimited FFT downsampler to 16 kHz (rejects >8 kHz aliasing vs np.interp/boxcar)."""
    if capture_sr == target_sr or len(raw_chunk) == 0:
        return raw_chunk.astype(np.float32, copy=False)
    arr = np.asarray(raw_chunk, dtype=np.float64)
    n_in = len(arr)
    n_out = max(1, int(round(n_in * float(target_sr) / float(capture_sr))))
    spec = np.fft.rfft(arr)
    out_bins = n_out // 2 + 1
    out_spec = np.zeros(out_bins, dtype=np.complex128)
    k = min(len(spec), out_bins)
    out_spec[:k] = spec[:k]
    return (np.fft.irfft(out_spec, n=n_out) * (float(n_out) / float(n_in))).astype(np.float32)


class AudioSource(ABC):
    """Unified audio capture interface implemented by Mic, WASAPI Loopback, and WAV File sources."""

    source_type: str = "mic"  # "mic" | "loopback" | "wav"

    def __init__(self, target_sr: int = SAMPLE_RATE, block_sec: float = 0.2):
        self.target_sr = target_sr
        self.block_sec = block_sec
        self.capture_sr: int = target_sr
        self.device_name: str = ""
        self._closed: bool = False

    @abstractmethod
    def open(self) -> None:
        """Open the underlying audio device or file. Raises AudioSourceError on failure."""

    @abstractmethod
    def read_frame(self, timeout: float = 0.25) -> Optional[Tuple[np.ndarray, np.ndarray]]:
        """
        Return (native_mono_float32, resampled_16k_mono_float32) for the next frame.
        Returns None on EOF (WAV) or benign read timeout when live audio is momentarily silent.
        Raises AudioSourceError if the device was unplugged or failed.
        """

    @abstractmethod
    def close(self) -> None:
        """Release the underlying audio device or file cleanly (idempotent)."""

    @abstractmethod
    def label(self) -> str:
        """Human-readable UI status label: 'Mic: ...', 'Loopback: ...', or 'File: ...'."""

    def check_device_change(self) -> Optional[str]:
        """
        Optional hook for sources that track system default devices (e.g. loopback:default).
        If the default device changed mid-session, switches cleanly and returns the new label().
        """
        return None

    def __enter__(self):
        self.open()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.close()
        return False


class MicSource(AudioSource):
    """Microphone / Line-In capture via sounddevice (PortAudio)."""

    source_type = "mic"

    def __init__(self, device_arg="default", target_sr: int = SAMPLE_RATE, block_sec: float = 0.2):
        super().__init__(target_sr=target_sr, block_sec=block_sec)
        self.device_arg = device_arg
        self._stream = None
        self._q: "queue.Queue[np.ndarray]" = queue.Queue(maxsize=25)
        self._err: Optional[AudioSourceError] = None
        self._dev_id = None

    def _resolve_device(self, sd):
        devs = sd.query_devices()
        input_devs = [i for i, d in enumerate(devs) if d.get("max_input_channels", 0) > 0]
        if not input_devs:
            raise AudioSourceError("No microphone or line-in audio input device found.", code="no_device")

        # Prefer Windows WASAPI host API for default input (avoids silent/truncated legacy MME & WDM-KS pins)
        wasapi_idx = None
        wasapi_default_in = None
        try:
            for hi, h in enumerate(sd.query_hostapis()):
                if "wasapi" in h.get("name", "").lower():
                    wasapi_idx = hi
                    di = h.get("default_input_device", -1)
                    if di is not None and int(di) in input_devs:
                        wasapi_default_in = int(di)
                    break
        except Exception:
            pass

        arg = self.device_arg
        if arg is None or str(arg).strip() in ("", "default", "mic:default"):
            if wasapi_default_in is not None:
                return wasapi_default_in
            try:
                default_in = sd.default.device[0]
            except (TypeError, IndexError):
                default_in = sd.default.device
            if default_in is None or int(default_in) < 0 or int(default_in) not in input_devs:
                return input_devs[0]
            return int(default_in)

        s = str(arg).strip()
        if s.lower().startswith("mic:"):
            s = s[4:].strip()
        try:
            idx = int(s)
            if idx in input_devs:
                return idx
            raise AudioSourceError(f"Audio input device index {idx} is not available.", code="no_device")
        except ValueError:
            pass

        low = s.lower()
        # Prefer WASAPI match first if substring matches multiple host APIs
        if wasapi_idx is not None:
            for idx in input_devs:
                if devs[idx].get("hostapi") == wasapi_idx and low in devs[idx]["name"].lower():
                    return idx
        for idx in input_devs:
            if low in devs[idx]["name"].lower():
                return idx
        raise AudioSourceError(f"Audio input device '{s}' not found (may be unplugged).", code="no_device")

    def open(self) -> None:
        import sounddevice as sd

        self._closed = False
        self._err = None
        self._dev_id = self._resolve_device(sd)
        try:
            dev_info = sd.query_devices(self._dev_id, "input")
        except Exception as exc:
            raise AudioSourceError(f"Failed to query audio input device: {exc}", code="no_device") from exc

        self.device_name = dev_info["name"] if isinstance(dev_info, dict) else str(self._dev_id)
        native_sr = int(round(dev_info.get("default_samplerate", self.target_sr))) if isinstance(dev_info, dict) else self.target_sr
        max_ch = int(dev_info.get("max_input_channels", 1)) if isinstance(dev_info, dict) else 1
        # Use native channel count (capped at 2) when 16kHz/mono isn't natively supported (fixes silent Synaptics/Realtek arrays)
        self.capture_sr = self.target_sr
        capture_ch = 1
        try:
            sd.check_input_settings(device=self._dev_id, samplerate=self.target_sr, channels=1, dtype="float32")
        except Exception:
            self.capture_sr = native_sr
            capture_ch = min(2, max(1, max_ch))

        capture_block = max(1, int(round(self.capture_sr * self.block_sec)))

        def _callback(indata, frames, time_info, status):
            if self._closed:
                return
            if status and getattr(status, "input_overflow", False):
                pass
            raw = indata.mean(axis=1).astype(np.float32) if indata.ndim > 1 and indata.shape[1] > 1 else indata[:, 0].copy()
            try:
                self._q.put_nowait(raw)
            except queue.Full:
                try:
                    self._q.get_nowait()
                    self._q.put_nowait(raw)
                except queue.Empty:
                    pass

        try:
            self._stream = sd.InputStream(
                device=self._dev_id,
                samplerate=self.capture_sr,
                channels=capture_ch,
                dtype="float32",
                blocksize=capture_block,
                callback=_callback,
            )
            self._stream.start()
        except Exception as exc:
            self.close()
            raise AudioSourceError(f"Could not open microphone '{self.device_name}': {exc}", code="open_failed") from exc

    def read_frame(self, timeout: float = 0.25) -> Optional[Tuple[np.ndarray, np.ndarray]]:
        if self._err is not None:
            raise self._err
        if self._stream is not None and not self._stream.active and not self._closed:
            raise AudioSourceError(f"Audio input device '{self.device_name}' stopped unexpectedly (unplugged?).", code="device_unplugged")
        try:
            raw = self._q.get(timeout=timeout)
        except queue.Empty:
            if self._stream is not None and not self._stream.active and not self._closed:
                raise AudioSourceError(f"Audio input device '{self.device_name}' disconnected.", code="device_unplugged")
            return None
        p2 = downsample_to_16k(raw, self.capture_sr, self.target_sr)
        return raw, p2

    def close(self) -> None:
        self._closed = True
        if self._stream is not None:
            try:
                self._stream.stop()
            except Exception:
                pass
            try:
                self._stream.close()
            except Exception:
                pass
            self._stream = None

    def label(self) -> str:
        name = self.device_name or "Default Input"
        if "line" in name.lower():
            return f"Line-In: {name}"
        return f"Mic: {name}"


class WasapiLoopbackSource(AudioSource):
    """Windows WASAPI Loopback capture via pyaudiowpatch (captures system audio output with no mic)."""

    source_type = "loopback"

    def __init__(
        self,
        device_arg="default",
        target_sr: int = SAMPLE_RATE,
        block_sec: float = 0.2,
        follow_default: bool = True,
    ):
        super().__init__(target_sr=target_sr, block_sec=block_sec)
        self.device_arg = device_arg
        s = str(device_arg or "default").strip().lower()
        self._is_default_mode = s in ("", "default", "loopback:default")
        self.follow_default = follow_default and self._is_default_mode
        self._pa = None
        self._stream = None
        self._q: "queue.Queue[np.ndarray]" = queue.Queue(maxsize=30)
        self._channels: int = 2
        self._current_dev_name: str = ""
        self._last_default_check: float = 0.0
        self._last_callback_mono: float = 0.0

    def _find_loopback_device(self, pa):
        try:
            wasapi_info = pa.get_host_api_info_by_type(self._pyaudio_mod.paWASAPI)
        except OSError as exc:
            raise AudioSourceError(f"Windows WASAPI is not available on this system: {exc}", code="no_device") from exc

        loopbacks = list(pa.get_loopback_device_info_generator())
        if not loopbacks:
            raise AudioSourceError("No Windows WASAPI loopback output devices found.", code="no_device")

        if self._is_default_mode:
            def_out_idx = wasapi_info.get("defaultOutputDevice", -1)
            if def_out_idx is None or def_out_idx < 0:
                raise AudioSourceError("No default Windows audio output device is active.", code="no_device")
            def_out = pa.get_device_info_by_index(def_out_idx)
            if def_out.get("isLoopbackDevice"):
                return def_out
            for lb in loopbacks:
                if def_out["name"] in lb["name"]:
                    return lb
            raise AudioSourceError(
                f"No WASAPI loopback endpoint found for default output '{def_out['name']}'.",
                code="no_device",
            )

        s = str(self.device_arg).strip()
        if s.lower().startswith("loopback:"):
            s = s[9:].strip()
        try:
            idx = int(s)
            for lb in loopbacks:
                if lb["index"] == idx:
                    return lb
            raise AudioSourceError(f"WASAPI loopback device index {idx} not found.", code="no_device")
        except ValueError:
            pass

        low = s.lower()
        for lb in loopbacks:
            if low in lb["name"].lower():
                return lb
        raise AudioSourceError(f"WASAPI loopback device '{s}' not found (may be unplugged).", code="no_device")

    def _open_stream(self) -> None:
        import pyaudiowpatch as pyaudio

        self._pyaudio_mod = pyaudio
        self._pa = pyaudio.PyAudio()
        dev = self._find_loopback_device(self._pa)
        self._current_dev_name = dev["name"]
        # Clean "[Loopback]" suffix for UI display while keeping full device identity
        self.device_name = dev["name"].replace(" [Loopback]", "").strip()
        self.capture_sr = int(round(dev.get("defaultSampleRate", 48000)))
        self._channels = max(1, int(dev.get("maxInputChannels", 2)))
        frames_per_buf = max(256, int(round(self.capture_sr * self.block_sec)))

        def _callback(in_data, frame_count, time_info, status_flags):
            if self._closed:
                return (None, pyaudio.paComplete)
            self._last_callback_mono = time.monotonic()
            arr = np.frombuffer(in_data, dtype=np.float32)
            if self._channels > 1 and len(arr) >= self._channels:
                n = len(arr) // self._channels
                mono = arr[: n * self._channels].reshape(n, self._channels).mean(axis=1).astype(np.float32)
            else:
                mono = arr.copy()
            try:
                self._q.put_nowait(mono)
            except queue.Full:
                try:
                    self._q.get_nowait()
                    self._q.put_nowait(mono)
                except queue.Empty:
                    pass
            return (None, pyaudio.paContinue)

        try:
            self._stream = self._pa.open(
                format=pyaudio.paFloat32,
                channels=self._channels,
                rate=self.capture_sr,
                input=True,
                input_device_index=int(dev["index"]),
                frames_per_buffer=frames_per_buf,
                stream_callback=_callback,
            )
            self._stream.start_stream()
            self._last_default_check = time.monotonic()
            self._last_callback_mono = time.monotonic()
        except Exception as exc:
            self.close()
            raise AudioSourceError(f"Could not open WASAPI loopback on '{self.device_name}': {exc}", code="open_failed") from exc

    def open(self) -> None:
        self._closed = False
        self._open_stream()

    def check_device_change(self) -> Optional[str]:
        """Detect mid-session Windows default output changes and rebind cleanly."""
        if not self.follow_default or self._closed:
            return None
        now = time.monotonic()
        if now - self._last_default_check < 1.5:
            return None
        self._last_default_check = now
        probe_pa = None
        try:
            probe_pa = self._pyaudio_mod.PyAudio()
            wasapi_info = probe_pa.get_host_api_info_by_type(self._pyaudio_mod.paWASAPI)
            def_out_idx = wasapi_info.get("defaultOutputDevice", -1)
            if def_out_idx is None or def_out_idx < 0:
                return None
            def_out = probe_pa.get_device_info_by_index(def_out_idx)
            new_name = def_out["name"].replace(" [Loopback]", "").strip()
            if new_name and new_name != self.device_name:
                self.close()
                self._closed = False
                self._open_stream()
                return self.label()
        except Exception:
            return None
        finally:
            if probe_pa is not None:
                try:
                    probe_pa.terminate()
                except Exception:
                    pass
        return None

    def read_frame(self, timeout: float = 0.25) -> Optional[Tuple[np.ndarray, np.ndarray]]:
        if self._stream is not None and not self._stream.is_active() and not self._closed:
            raise AudioSourceError(
                f"WASAPI loopback device '{self.device_name}' stopped unexpectedly (unplugged or disabled).",
                code="device_unplugged",
            )
        try:
            raw = self._q.get(timeout=timeout)
        except queue.Empty:
            # WASAPI loopback does not push callbacks when the OS mixer is completely idle/silent.
            # Return None cleanly so the caller can continue waiting or check stop/device-change flags.
            return None
        p2 = downsample_to_16k(raw, self.capture_sr, self.target_sr)
        return raw, p2

    def close(self) -> None:
        self._closed = True
        if self._stream is not None:
            try:
                self._stream.stop_stream()
            except Exception:
                pass
            try:
                self._stream.close()
            except Exception:
                pass
            self._stream = None
        if self._pa is not None:
            try:
                self._pa.terminate()
            except Exception:
                pass
            self._pa = None

    def label(self) -> str:
        return f"Loopback: {self.device_name or 'Default Output'}"


class WavFileSource(AudioSource):
    """WAV file reader implementing the unified AudioSource interface (used by replay harness)."""

    source_type = "wav"

    def __init__(
        self,
        wav_path: str,
        target_sr: int = SAMPLE_RATE,
        block_sec: float = 0.2,
        realtime: bool = False,
        max_sec: Optional[float] = None,
    ):
        super().__init__(target_sr=target_sr, block_sec=block_sec)
        self.wav_path = wav_path
        self.realtime = realtime
        self.max_sec = max_sec
        self._wf = None
        self._channels: int = 1
        self._sampwidth: int = 2
        self._block_frames: int = 3200
        self._total_frames: int = 0
        self._processed_frames: int = 0
        self._t0_mono: Optional[float] = None

    def open(self) -> None:
        self._closed = False
        if not self.wav_path or not os.path.exists(self.wav_path):
            raise AudioSourceError(f"WAV file not found: {self.wav_path}", code="file_not_found")
        try:
            self._wf = wave.open(self.wav_path, "rb")
        except Exception as exc:
            raise AudioSourceError(f"Could not open WAV file '{self.wav_path}': {exc}", code="open_failed") from exc
        self.device_name = os.path.basename(self.wav_path)
        self.capture_sr = self._wf.getframerate()
        self._channels = self._wf.getnchannels()
        self._sampwidth = self._wf.getsampwidth()
        self._block_frames = max(1, int(round(self.capture_sr * self.block_sec)))
        self._total_frames = self._wf.getnframes()
        if self.max_sec is not None:
            self._total_frames = min(self._total_frames, int(self.max_sec * self.capture_sr))
        self._processed_frames = 0
        self._t0_mono = time.perf_counter()

    def read_frame(self, timeout: float = 0.25) -> Optional[Tuple[np.ndarray, np.ndarray]]:
        if self._wf is None or self._closed or self._processed_frames >= self._total_frames:
            return None
        to_read = min(self._block_frames, self._total_frames - self._processed_frames)
        raw_bytes = self._wf.readframes(to_read)
        if not raw_bytes:
            return None
        if self._sampwidth == 2:
            samples = np.frombuffer(raw_bytes, dtype=np.int16).astype(np.float32) / 32768.0
        elif self._sampwidth == 4:
            samples = np.frombuffer(raw_bytes, dtype=np.int32).astype(np.float32) / 2147483648.0
        else:
            samples = (np.frombuffer(raw_bytes, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
        if self._channels > 1:
            samples = samples.reshape(-1, self._channels).mean(axis=1).astype(np.float32)

        self._processed_frames += len(samples)
        if self.realtime and self._t0_mono is not None:
            target_wall = self._t0_mono + (self._processed_frames / float(self.capture_sr))
            sleep_for = target_wall - time.perf_counter()
            if sleep_for > 0.001:
                time.sleep(sleep_for)

        p2 = downsample_to_16k(samples, self.capture_sr, self.target_sr)
        return samples, p2

    @property
    def audio_time_sec(self) -> float:
        return self._processed_frames / float(max(1, self.capture_sr))

    @property
    def total_sec(self) -> float:
        return self._total_frames / float(max(1, self.capture_sr))

    def close(self) -> None:
        self._closed = True
        if self._wf is not None:
            try:
                self._wf.close()
            except Exception:
                pass
            self._wf = None

    def label(self) -> str:
        return f"File: {self.device_name or os.path.basename(self.wav_path or '')}"


def list_audio_sources():
    """Enumerate available microphone/line-in AND Windows WASAPI loopback devices."""
    import sounddevice as sd

    out = []
    # 1. Microphones / Line-In — prefer Windows WASAPI only (eliminates duplicate MME/DirectSound/WDM-KS entries)
    try:
        devs = sd.query_devices()
        hostapis = sd.query_hostapis()
        wasapi_idx = None
        wasapi_default_in = None
        for hi, h in enumerate(hostapis):
            if "wasapi" in h.get("name", "").lower():
                wasapi_idx = hi
                wasapi_default_in = h.get("default_input_device", -1)
                break

        wasapi_mics = []
        if wasapi_idx is not None:
            for i, d in enumerate(devs):
                if d.get("hostapi") == wasapi_idx and d.get("max_input_channels", 0) > 0:
                    wasapi_mics.append({
                        "id": i,
                        "deviceKey": f"mic:{i}",
                        "sourceType": "mic",
                        "name": d["name"],
                        "channels": int(d["max_input_channels"]),
                        "defaultSampleRate": int(round(d.get("default_samplerate", SAMPLE_RATE))),
                        "isDefault": (i == wasapi_default_in),
                    })

        if wasapi_mics:
            out.extend(wasapi_mics)
        else:
            try:
                default_in = sd.default.device[0]
            except (TypeError, IndexError):
                default_in = sd.default.device
            for i, d in enumerate(devs):
                if d.get("max_input_channels", 0) > 0:
                    out.append({
                        "id": i,
                        "deviceKey": f"mic:{i}",
                        "sourceType": "mic",
                        "name": d["name"],
                        "channels": int(d["max_input_channels"]),
                        "defaultSampleRate": int(round(d.get("default_samplerate", SAMPLE_RATE))),
                        "isDefault": (i == default_in),
                    })
    except Exception:
        pass

    # 2. Windows WASAPI Loopback (system output capture)
    try:
        import pyaudiowpatch as pyaudio

        pa = pyaudio.PyAudio()
        try:
            wasapi_info = pa.get_host_api_info_by_type(pyaudio.paWASAPI)
            def_out_idx = wasapi_info.get("defaultOutputDevice", -1)
            def_out_name = ""
            if def_out_idx is not None and def_out_idx >= 0:
                def_out_name = pa.get_device_info_by_index(def_out_idx).get("name", "")
            # Virtual "follow default output" entry
            out.append({
                "id": "loopback:default",
                "deviceKey": "loopback:default",
                "sourceType": "loopback",
                "name": f"System Audio (Default: {def_out_name})" if def_out_name else "System Audio (Default Output)",
                "channels": 2,
                "defaultSampleRate": 48000,
                "isDefault": True,
            })
            for lb in pa.get_loopback_device_info_generator():
                clean_name = lb["name"].replace(" [Loopback]", "").strip()
                out.append({
                    "id": f"loopback:{lb['index']}",
                    "deviceKey": f"loopback:{lb['index']}",
                    "sourceType": "loopback",
                    "name": f"{clean_name} (Loopback)",
                    "channels": int(lb.get("maxInputChannels", 2)),
                    "defaultSampleRate": int(round(lb.get("defaultSampleRate", 48000))),
                    "isDefault": bool(def_out_name and def_out_name in lb["name"]),
                })
        finally:
            pa.terminate()
    except Exception:
        pass

    return out


def create_audio_source(
    source_type: str = "mic",
    device_arg="default",
    wav_path: Optional[str] = None,
    realtime: bool = False,
    max_sec: Optional[float] = None,
) -> AudioSource:
    st = str(source_type or "mic").strip().lower()
    dev_str = str(device_arg or "").strip()
    if wav_path or st == "wav":
        return WavFileSource(wav_path=wav_path or dev_str, realtime=realtime, max_sec=max_sec)
    if st == "loopback" or dev_str.lower().startswith("loopback:"):
        return WasapiLoopbackSource(device_arg=device_arg)
    return MicSource(device_arg=device_arg)
