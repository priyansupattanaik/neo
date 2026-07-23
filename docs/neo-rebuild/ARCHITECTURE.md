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
  - Faster-Whisper STT (resident, optional)
  - llama.cpp planner (on demand, optional)
  - llama.cpp VLM (last-resort, on demand, optional)
  - Cartesia TTS only (no offline speech fallback)
  <-> SQLite durable memory
```

Migration order: observability, native interface and health command, microphone parity, warmed STT, deterministic UIA verification, local planner/VLM, SQLite memory, Cartesia TTS path, then legacy removal.
