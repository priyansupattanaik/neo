import json
import os
import sys
import tempfile
import time
import threading
import winsound
from pathlib import Path

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

pipeline = None
current_path = None
playback_thread = None
cancel_event = threading.Event()
playback_error = None


def availability():
    model_dir = os.environ.get("NEO_KOKORO_MODEL_DIR", "").strip()
    if not model_dir:
        return False, "model_not_configured", "Set NEO_KOKORO_MODEL_DIR to an explicitly downloaded Kokoro-82M model directory."
    if not Path(model_dir).is_dir():
        return False, "model_not_found", f"Kokoro model directory was not found: {model_dir}"
    try:
        import kokoro  # noqa: F401
        import numpy  # noqa: F401
        import soundfile  # noqa: F401
    except ImportError as error:
        return False, "runtime_not_installed", f"Local Kokoro runtime is unavailable: {error}"
    return True, None, None


def warmup():
    global pipeline
    ok, code, message = availability()
    if not ok:
        raise WorkerError(code, message)
    if pipeline is None:
        from kokoro import KPipeline
        pipeline = KPipeline(lang_code=os.environ.get("NEO_KOKORO_LANG", "a"), repo_id=os.environ["NEO_KOKORO_MODEL_DIR"])
    return {"ready": True}


def _play_chunks(text):
    global current_path, playback_error
    try:
        import soundfile as sf
        produced = False
        for _, _, audio in pipeline(text, voice=os.environ.get("NEO_KOKORO_VOICE", "af_heart"), speed=float(os.environ.get("NEO_KOKORO_SPEED", "1.0"))):
            if cancel_event.is_set():
                break
            produced = True
            fd, current_path = tempfile.mkstemp(prefix="neo-kokoro-", suffix=".wav")
            os.close(fd)
            sf.write(current_path, audio, 24000, subtype="PCM_16")
            winsound.PlaySound(current_path, winsound.SND_FILENAME | winsound.SND_NODEFAULT)
            try:
                os.unlink(current_path)
            except OSError:
                pass
            current_path = None
        if not produced and not cancel_event.is_set():
            playback_error = "Kokoro produced no audio."
    except Exception as error:
        playback_error = str(error)
    finally:
        if current_path:
            try:
                os.unlink(current_path)
            except OSError:
                pass
            current_path = None


def speak(payload):
    global playback_thread, playback_error
    warmup()
    stop()
    text = " ".join(str(payload.get("text", "")).split())[:4000]
    if not text:
        return {"started": False, "speaking": False}
    playback_error = None
    cancel_event.clear()
    playback_thread = threading.Thread(target=_play_chunks, args=(text,), daemon=True, name="Neo Kokoro Playback")
    playback_thread.start()
    return {"started": True, "speaking": True, "chunked": True}


def state():
    return {"speaking": playback_thread is not None and playback_thread.is_alive(), "error": playback_error}


def stop():
    global current_path, playback_thread
    cancel_event.set()
    winsound.PlaySound(None, 0)
    thread = playback_thread
    if thread and thread.is_alive() and thread is not threading.current_thread():
        thread.join(timeout=1.0)
    playback_thread = None
    if current_path:
        try:
            os.unlink(current_path)
        except OSError:
            pass
        current_path = None
    return {"stopped": True, "speaking": False}


class WorkerError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def respond(request, success, result=None, error=None, started=0.0):
    body = {"protocolVersion": 1, "requestId": request.get("requestId", "unknown"), "success": success, "elapsedMs": round((time.monotonic() - started) * 1000, 2)}
    if success:
        body["result"] = result
    else:
        body["structuredError"] = error
    print(json.dumps(body), flush=True)


for line in sys.stdin:
    started = time.monotonic()
    try:
        request = json.loads(line)
        command = request.get("command")
        if command == "health":
            ok, code, message = availability()
            respond(request, True, {"offlineReady": ok, "reason": code, "message": message}, started=started)
        elif command == "warmup":
            respond(request, True, warmup(), started=started)
        elif command == "speak":
            respond(request, True, speak(request.get("payload") or {}), started=started)
        elif command == "state":
            respond(request, True, state(), started=started)
        elif command == "stop":
            respond(request, True, stop(), started=started)
        elif command == "shutdown":
            stop()
            respond(request, True, {"shuttingDown": True}, started=started)
            break
        else:
            raise WorkerError("unsupported_command", f"Unsupported command: {command}")
    except WorkerError as error:
        respond(request if "request" in locals() else {}, False, error={"code": error.code, "message": str(error)}, started=started)
    except Exception as error:
        respond(request if "request" in locals() else {}, False, error={"code": "internal_error", "message": str(error)}, started=started)
