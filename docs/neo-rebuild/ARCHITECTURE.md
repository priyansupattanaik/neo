# Target architecture

This is an incremental migration target, not a claim about the current implementation.

```text
Electron UI and orchestrator
  <-> versioned current-user named pipe
Persistent Neo.WinCore (.NET 8)
  - WASAPI capture and playback
  - hotkey down/up
  - UI Automation and WinEvent observation
  - SendInput, focus and postcondition state

Electron orchestrator
  <-> persistent stdio/named-pipe local workers
  - Faster-Whisper STT (resident)
  - llama.cpp planner (on demand)
  - llama.cpp VLM (last-resort, on demand)
  - Kokoro TTS (warm/on demand), SAPI fallback
  <-> SQLite durable memory
```

Migration order: observability, native interface and health command, microphone parity, warmed STT, deterministic UIA verification, local planner/VLM fallback, SQLite memory, local TTS, then legacy removal.
