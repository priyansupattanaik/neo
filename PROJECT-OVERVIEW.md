# Neo project overview

## Product

Neo is a Windows 11 x64 Electron/TypeScript screen companion backed by a bundled .NET 8 native service. It is local-first and does not require a paid account or API key for deterministic desktop actions, microphone capture, conversation storage or Windows SAPI speech.

## Process architecture

```text
Electron renderer (chat, overlays, companion cursor, Settings)
  ↕ context-isolated preload IPC (`window.neo` only)
Electron main (`src/main/companion.ts`)
  ├─ deterministic intent/planner and bounded ReAct loop
  ├─ UIA-first observation, OCR fallback, typed postconditions
  ├─ named pipe → Neo.WinCore.exe
  │    ├─ WASAPI capture and device enumeration
  │    ├─ UI Automation, foreground windows and bounded window inventory
  │    ├─ cursor, keyboard, focus, hotkeys and circle key state
  │    ├─ Windows SAPI
  │    └─ winsqlite3 layered conversation memory
  ├─ persistent Faster-Whisper and Silero Python workers
  ├─ persistent Kokoro worker with SAPI fallback
  └─ on-demand localhost llama.cpp planner/VLM
```

Native helper and Python workers are external package resources, not embedded in ASAR. `.env`, native source and worker duplicates are excluded from ASAR.

## Agent flow

1. Begin a trace and classify intent deterministically.
2. Restore bounded SQLite context: summary, corrected entities, recent messages, active task and recent action outcomes.
3. Use heuristic planning for recognized desktop commands.
4. Observe only the foreground window through UIA.
5. Resolve a real target and retain its signature/score.
6. In dry-run, stop before any input. In step-through, wait for Continue.
7. Execute UIA semantic patterns first; use the native cursor only as a verified fallback.
8. Observe again and require the typed postcondition.
9. Stop after two repeated failures/unchanged states or cancellation.
10. Persist task steps, observations, verifications and action outcomes.

VLM output cannot directly execute coordinates. It must rebind to a real UIA target or Neo abstains.

## Voice

Native hold-to-talk uses WASAPI and emits validated temporary WAV data. TypeScript handles PCM/Float32/extensible WAV, downmixing, resampling and metrics. Silero VAD is authoritative when installed; RMS is diagnostic-only. Faster-Whisper uses a persistent, local-files-only worker. No worker downloads models during startup.

Default local STT profile is CPU INT8 `distil-whisper/distil-large-v3.5-ct2`. Model/runtime assets are currently absent on this machine, so SAPI works but real local STT/Kokoro/Qwen inference remains explicitly unavailable.

## Memory and privacy

`%APPDATA%\Neo\neo.db` contains sessions, messages, summaries, entities, tasks, task steps, action events and application profiles. Context is bounded by recent-turn and token budgets. Migration backup, corruption preservation/recovery, private sessions, disabled memory, deletion, export and clear-all are implemented.

Secrets are masked from renderer settings, globally redacted from logs, and redacted before normal message persistence. Normal history does not store screenshots or microphone audio. Durable history is excluded from optional cloud fallback unless `NEO_EXTERNAL_HISTORY=true`.

## Configuration

Typed settings are in `src/config/neo-config.ts`; `.env.example` parity is tested. Core variables include native enablement, local STT/VAD/TTS/planner/VLM profiles, UIA-only actions, memory bounds, dry-run, step-through, diagnostics and external-history privacy.

Catalogs and optional browser/site mappings come from `.env` / `NEO_CATALOG_JSON`. Secrets are never hardcoded.

## Dependencies and packaging

Runtime dependency surface is Electron. Electron Forge, TypeScript and lint tooling are development dependencies. Unused updater/WebSocket packages were removed. Patched `tar` and `tmp` overrides are pinned; `npm audit` currently reports zero vulnerabilities.

`npm run package` produces the unpacked application. `npm run make` produces Squirrel and ZIP artifacts. The installer is currently unsigned. Live-profile installation/uninstallation was not executed because it requires explicit approval to affect the real user profile.

## Verification status

Passed evidence includes:

- TypeScript, lint, dependency audit and diff checks.
- Native protocol, restart, rejection, audio, UIA, key, cursor, focus, SAPI and SQLite tests.
- 55-turn memory plus layered context/entity/task/action restart recovery.
- Dry-run tripwires and approval-gated step-through E2E.
- Owned Notepad, Calculator, Explorer, local browser and pointer scenarios.
- Packaged startup, helper discovery, no PowerShell child and ASAR/resource audit.
- 15-run automation benchmark with zero wrong targets and false successes.

External/manual blockers are real model assets/inference benchmarks, a physical spoken first/last-word corpus, code signing, explicit live installer approval, and an authoritative legacy user-directory contract.

See `docs/neo-rebuild/TEST-MATRIX.md`, `MODEL-BENCHMARKS.md`, `WORKLOG.md` and `FINAL-REPORT.md` for exact evidence boundaries.