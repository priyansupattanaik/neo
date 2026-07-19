<p align="center"><img src="assets/neo-mark.svg" width="92" alt="Neo forward cursor"></p>

# Neo for Windows

Neo is a tray-resident, Windows-native agentic cursor with explicit hosted and optional local engine profiles. It understands typed or push-to-talk requests, inspects Windows UI Automation, reads circled regions with OCR, explains visible questions, points to targets, and executes bounded multi-step desktop tasks.

## Safety model

- UI Automation is authoritative for actions; model coordinates never click directly.
- ReAct actions use typed postconditions, a two-attempt ceiling, cancellation, dry-run, and approval-gated step-through.
- Screen questions use UIA/OCR text and the local text reasoner. Direct visual quiz solving abstains.
- Audio capture uses the bundled .NET 8 WASAPI helper. RMS is diagnostic-only; Silero performs speech detection.
- Conversation memory is local SQLite under `%APPDATA%\Neo` and can be disabled, cleared, or made private.
- Models are installed explicitly. Neo does not download weights during startup.
- Paid providers are optional fallbacks and history is not sent externally unless `NEO_EXTERNAL_HISTORY=true`.

## Build and run

Requirements: Windows 11 x64, Node.js/npm, .NET 8 SDK, and Python 3.11 for optional local workers.

```powershell
npm install
npm run typecheck
npm run dev
```

Build the unpacked app, Squirrel installer, and ZIP:

```powershell
npm run make
```

Artifacts are written under `out\make`. Development installers are unsigned.

## Current configured profile

This installation uses Groq transcription and Cartesia natural speech. The previously downloaded Qwen, Gemma, SmolVLM, Distil-Whisper, llama.cpp, STT and VAD runtime assets were removed at the user's request. Local engine support remains optional source functionality and requires a new explicit installation.

## Local engines

Neo auto-discovers explicit per-user installations through `%LOCALAPPDATA%\Neo\local-models.json` and the runtime folders under `%LOCALAPPDATA%\Neo\runtime`. Environment variables override that manifest.

Installed Neo reads provider settings from %APPDATA%\Neo\.env; development falls back to the repository .env. Credentials remain outside the package, and an explicitly selected natural voice persists after installation.

- STT: Faster-Whisper with `distil-large-v3.5-ct2` on CPU/int8.
- VAD: Silero VAD through its persistent local worker.
- Planner/reasoner: `llama-server` with Qwen3-4B Q4_K_M.
- Vision fallback: a llama.cpp-compatible multimodal GGUF plus its matching projector. The tested stock build uses Gemma 3 4B; the official Qwen3-VL GGUF is rejected by that stock build.
- TTS: Kokoro when explicitly installed; cancellable Windows SAPI otherwise.

The Settings page reports readiness without exposing local paths or credentials. See [model benchmarks](docs/neo-rebuild/MODEL-BENCHMARKS.md) for measured CPU results and limitations.

## Controls

- Push-to-talk: `Ctrl+Shift+Space`
- Dictation: `Ctrl+Alt+D`
- Circle explain: hold Alt alone, draw around a region, release
- Tray: Chat, Settings & Local Engines, Quit

Settings includes microphone selection, record/analyze, raw device-format playback, processed 16 kHz mono playback, local-engine readiness, live trace/plan/target/postcondition fields, Continue, and Cancel.

## Configuration

Copy `.env.example` to `.env`. Credentials belong only in `.env`; renderer IPC returns masked values. Important safe defaults:

```dotenv
NEO_NATIVE_CORE=true
NEO_UIA_ONLY_ACTIONS=true
NEO_AGENT_DRY_RUN=false
NEO_AGENT_STEP_THROUGH=false
NEO_EXTERNAL_HISTORY=false
NEO_AUDIO_DEBUG=false
```

## Verification

Focused checks live under `scripts\verify-*.js`; owned Windows scenarios cover renderer safety, cursor rendering, physical pointer activation, dry-run, step-through, microphone capture/playback, OCR question 13, Notepad, Calculator, Explorer, memory recovery, package contents, and packaged startup.

Current acceptance evidence and remaining external/manual boundaries are in [the test matrix](docs/neo-rebuild/TEST-MATRIX.md) and [final report](docs/neo-rebuild/FINAL-REPORT.md).

## License

MIT. See `LICENSE` and `NOTICE`.
