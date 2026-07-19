import base64
import json
import os
import sys
import time

os.environ.setdefault("HF_HUB_OFFLINE", "1")

model = None
get_speech_timestamps_fn = None


def availability():
    try:
        import onnxruntime  # noqa: F401
        import silero_vad  # noqa: F401
        import torch  # noqa: F401
    except ImportError as error:
        return False, "runtime_not_installed", f"Silero VAD runtime is unavailable: {error}"
    return True, None, None


def warmup():
    global model, get_speech_timestamps_fn
    ok, code, message = availability()
    if not ok:
        raise WorkerError(code, message)
    if model is None:
        from silero_vad import get_speech_timestamps, load_silero_vad
        model = load_silero_vad(onnx=True, opset_version=16)
        get_speech_timestamps_fn = get_speech_timestamps
    return {"ready": True, "engine": "silero-onnx", "sampleRate": 16000}


def analyze(payload):
    warmup()
    import numpy as np
    import torch
    raw = base64.b64decode(payload.get("pcmBase64", ""), validate=True)
    if not raw or len(raw) % 2:
        raise WorkerError("invalid_audio", "pcmBase64 must contain non-empty PCM16 little-endian audio.")
    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    timestamps = get_speech_timestamps_fn(
        torch.from_numpy(samples),
        model,
        sampling_rate=16000,
        threshold=max(0.05, min(0.95, float(payload.get("threshold", 0.5)))),
        min_speech_duration_ms=int(payload.get("minSpeechMs", 180)),
        return_seconds=False,
    )
    speech_samples = sum(max(0, int(item["end"]) - int(item["start"])) for item in timestamps)
    return {"hasSpeech": bool(timestamps), "speechMs": round(speech_samples / 16.0), "segments": len(timestamps), "audioMs": round(len(samples) / 16.0)}


class WorkerError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def respond(request, success, result=None, error=None, started=0.0):
    body = {"protocolVersion": 1, "requestId": request.get("requestId", "unknown"), "success": success, "elapsedMs": round((time.monotonic() - started) * 1000, 2)}
    body["result" if success else "structuredError"] = result if success else error
    print(json.dumps(body), flush=True)


for line in sys.stdin:
    started = time.monotonic()
    request = {}
    try:
        request = json.loads(line)
        command = request.get("command")
        if command == "health":
            ok, code, message = availability()
            respond(request, True, {"offlineReady": ok, "reason": code, "message": message}, started=started)
        elif command == "warmup":
            respond(request, True, warmup(), started=started)
        elif command == "analyze":
            respond(request, True, analyze(request.get("payload") or {}), started=started)
        elif command == "shutdown":
            respond(request, True, {"shuttingDown": True}, started=started)
            break
        else:
            raise WorkerError("unsupported_command", f"Unsupported command: {command}")
    except WorkerError as error:
        respond(request, False, error={"code": error.code, "message": str(error)}, started=started)
    except Exception as error:
        respond(request, False, error={"code": "internal_error", "message": str(error)}, started=started)
