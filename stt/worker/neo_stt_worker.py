"""Persistent local Faster-Whisper worker. JSON lines over stdio; no network server."""
from __future__ import annotations

import json
import os
import platform
import sys
import time
from pathlib import Path
from typing import Any

MODEL_ROOT = Path(os.environ.get("NEO_MODEL_ROOT", Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Neo" / "models"))
MODEL_NAME = os.environ.get("NEO_STT_MODEL", "distil-whisper-distil-large-v3.5-ct2")
MODEL_PATH = MODEL_ROOT / MODEL_NAME
model: Any = None


def reply(request_id: str, success: bool, result: Any = None, code: str | None = None, message: str | None = None, started: float = 0.0) -> None:
    payload: dict[str, Any] = {"protocolVersion": 1, "requestId": request_id, "success": success, "elapsedMs": (time.perf_counter() - started) * 1000}
    if success:
        payload["result"] = result
    else:
        payload["structuredError"] = {"code": code, "message": message}
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def runtime_info() -> dict[str, Any]:
    versions: dict[str, str | None] = {"python": platform.python_version(), "fasterWhisper": None, "ctranslate2": None}
    try:
        import faster_whisper
        versions["fasterWhisper"] = getattr(faster_whisper, "__version__", "unknown")
    except ImportError:
        pass
    try:
        import ctranslate2
        versions["ctranslate2"] = getattr(ctranslate2, "__version__", "unknown")
    except ImportError:
        pass
    return {"service": "Neo.LocalSTT", "protocolVersion": 1, "modelPath": str(MODEL_PATH), "modelInstalled": MODEL_PATH.is_dir(), "modelLoaded": model is not None, "offlineReady": MODEL_PATH.is_dir() and versions["fasterWhisper"] is not None, "versions": versions}


def warmup() -> dict[str, Any]:
    global model
    if model is not None:
        return runtime_info()
    if not MODEL_PATH.is_dir():
        raise WorkerError("model_not_installed", f"Local STT model is not installed at {MODEL_PATH}")
    try:
        from faster_whisper import WhisperModel
    except ImportError as error:
        raise WorkerError("runtime_not_installed", "faster-whisper is not installed in Python 3.11") from error
    model = WhisperModel(str(MODEL_PATH), device=os.environ.get("NEO_STT_DEVICE", "cpu"), compute_type=os.environ.get("NEO_STT_COMPUTE_TYPE", "int8"), local_files_only=True)
    return runtime_info()


def transcribe(payload: dict[str, Any]) -> dict[str, Any]:
    warmup()
    wav_path = Path(str(payload.get("wavPath", ""))).resolve()
    expected_root = Path(os.environ.get("TEMP", os.environ.get("TMP", "."))).resolve()
    if wav_path.parent != expected_root or not wav_path.name.startswith("neo-stt-") or wav_path.suffix.lower() != ".wav":
        raise WorkerError("invalid_audio_path", "wavPath must be a Neo STT temporary WAV")
    if not wav_path.is_file():
        raise WorkerError("audio_not_found", "Temporary audio file does not exist")
    segments, info = model.transcribe(str(wav_path), language=payload.get("language", "en"), beam_size=int(payload.get("beamSize", 5)), temperature=0, condition_on_previous_text=False, vad_filter=True)
    collected = []
    for segment in segments:
        text = segment.text.strip()
        if text:
            collected.append({"start": segment.start, "end": segment.end, "text": text, "avgLogprob": getattr(segment, "avg_logprob", None), "noSpeechProbability": getattr(segment, "no_speech_prob", None)})
    transcript = " ".join(item["text"] for item in collected).strip()
    return {"text": transcript, "segments": collected, "language": info.language, "languageProbability": info.language_probability, "duration": info.duration, "modelPath": str(MODEL_PATH)}


class WorkerError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


for line in sys.stdin:
    started = time.perf_counter()
    request_id = "unknown"
    try:
        request = json.loads(line)
        if not isinstance(request, dict):
            raise WorkerError("invalid_request", "Request must be an object")
        request_id = str(request.get("requestId", "unknown"))
        if request.get("protocolVersion") != 1:
            raise WorkerError("protocol_mismatch", "protocolVersion must equal 1")
        command = request.get("command")
        if command == "health":
            reply(request_id, True, runtime_info(), started=started)
        elif command == "warmup":
            reply(request_id, True, warmup(), started=started)
        elif command == "transcribe":
            reply(request_id, True, transcribe(request.get("payload") or {}), started=started)
        elif command == "shutdown":
            reply(request_id, True, {"shuttingDown": True}, started=started)
            break
        else:
            raise WorkerError("unsupported_command", f"Unsupported command: {command}")
    except WorkerError as error:
        reply(request_id, False, code=error.code, message=str(error), started=started)
    except (json.JSONDecodeError, TypeError, ValueError) as error:
        reply(request_id, False, code="invalid_request", message=str(error), started=started)
    except Exception as error:  # typed boundary: never print a traceback into protocol stdout
        reply(request_id, False, code="worker_error", message=str(error), started=started)
