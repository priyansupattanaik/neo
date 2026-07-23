# PROJECT_MAP.md — Neo Windows Agent (current state)

**Audit date:** 2026-07-23  
**Repo root:** discovery from live tree + `package.json`, `src/`, `native/`  
**Method:** read source only; no assumptions from prior docs.

---

## 1. What Neo is (from code)

Electron + TypeScript desktop app (`productName: "Neo"`, package `neo-windows@0.1.0`) for **Windows** that:

- Accepts text chat and push-to-talk / dictation voice
- Reads screen via screenshots + Windows UI Automation (+ optional OCR)
- Plans multi-step OS tasks and executes tools (open path/app/url, click UIA, type, hotkeys)
- Points with a companion cursor overlay
- Explains CapsLock-hold circle brush regions
- Speaks answers via **Cartesia TTS only** (when configured)
- Persists conversation memory in local SQLite via **Neo.WinCore** (.NET 8)

Entry: `package.json` → `"main": "dist/main/index.js"` · bootstrap `src/main/index.ts`.

---

## 2. Toolchain (verified)

| Component | Evidence |
|-----------|----------|
| **Electron** | `package.json` → `"electron": "^43.1.0"` |
| **TypeScript** | `"typescript": "^5.7.0"`; local `tsc` reported **5.9.3** |
| **Node (dev host)** | Shell: **v24.18.0** |
| **npm** | **11.4.0** |
| **Build** | `tsc` → `dist/`; `scripts/run-dev.js` then Electron Forge |
| **Packaging** | `@electron-forge/cli` ^7.6; makers Squirrel + ZIP (`forge.config.ts`) |
| **Native helper** | .NET 8 project `native/Neo.WinCore/` (`dotnet build`) |
| **Lint** | ESLint 9 + `@typescript-eslint` on `src/` |
| **Runtime deps** | **None** in `package.json` `dependencies` — app uses Node built-ins + Electron + native process |

---

## 3. Top-level folders

| Path | Role |
|------|------|
| `src/` | Application TypeScript source |
| `dist/` | Compiled JS (tsc output) |
| `native/Neo.WinCore/` | .NET named-pipe server: UIA, audio, hotkeys, SAPI, SQLite memory |
| `assets/` | Icons, tray mark, SVG |
| `scripts/` | verify/e2e/benchmark/run-dev |
| `docs/` | Guides, plans, neo-rebuild notes |
| `stt/worker/`, `vad/silero-worker/` | Optional Python local workers (STT/VAD) |
| `node_modules/` | Dev tooling |

---

## 4. Modules map (`src/`)

### Main process (`src/main/`)

| File | Responsibility |
|------|----------------|
| `index.ts` | App lifecycle, windows, IPC, tray, buddy cursor loop |
| `companion.ts` | **Central orchestrator** — intent → agency/vision → act → TTS |
| `audio.ts` | STT pipeline, native capture hook, diagnostic IPC |
| `hotkey.ts` | PTT / dictation (native hold + Electron toggle) |
| `circle-explain.ts` | CapsLock-hold brush → `explainRegion` |
| `pointer.ts` | Mouse flight (OS cursor only; no dual overlay triangle) |
| `uia.ts` | UI Automation scan/match/invoke |
| `ocr.ts` | Screen OCR |
| `screenshot.ts` | Capture / crop |
| `conversation-memory.ts` | Durable memory client → native SQLite |
| `settings.ts` / `env.ts` | .env + UX flags |
| `native-core.ts` | Pipe client to Neo.WinCore |
| `tray.ts`, `input-control.ts`, `win32.ts`, `keyboard.ts`, … | Support |

### Agents (`src/agents/`)

| File | Role |
|------|------|
| `intent.ts` | Heuristic intent classification |
| `planner.ts` | Heuristic multi-step plans |
| `tools.ts` | OS tool implementations |
| `agency/runtime.ts` | Multi-step executor (**replaces ReAct loop**) |
| `agency/catalog.ts` + `manager.ts` | Agency roster + activate/list |
| `react.ts` | **Compat shim** re-exporting agency runtime |
| `crew.ts` | Crew role definitions / stage labels |
| `catalog.ts` | App/site catalog from env |
| `executor.ts` | Linear plan executor (**no imports from companion**) |
| `spatial-context.ts` | **No src imports found** |

### Services (`src/services/`)

| Path | Role |
|------|------|
| `nvidia-nim.ts` | Cloud vision + text chat (NVIDIA / Groq) |
| `vision-models.ts` | Model ID catalogs / fallbacks |
| `local-planner.ts` / `local-vlm.ts` | Optional localhost llama.cpp |
| `transcription/*` | STT providers |
| `tts/cartesia.ts` + `interface.ts` + `text-cleanup.ts` | **Only TTS path** |

### Renderer / preload

| Path | Role |
|------|------|
| `renderer/chat/index.html` | Chat UI (optional IPC audio; Cartesia plays in main) |
| `renderer/companion-cursor/` | Buddy triangle window |
| `renderer/overlay/` | Fullscreen status + circle trail |
| `renderer/settings/` | Local engines / readiness UI |
| `preload/index.ts` | `contextBridge` API |

---

## 5. IPC routes (main)

**From `index.ts`:**  
`chat:query`, `local:readiness`, `verification:*`, `diagnostics:*`, `agency:list|active|activate|deactivate`, `conversation:*`, `settings:*`, `shell:openExternal`, `window:minimize|close`

**From `audio.ts`:**  
`audio:recording-complete`, `audio:dictation-complete`, `audio:level`

**From `hotkey.ts`:**  
`hotkey:isRecording`, `hotkey:recording-ack`, `hotkey:force-stop-recording`

**From TTS (`cartesia.ts`):**  
Main-process MediaPlayer/SoundPlayer on Cartesia WAV only (no renderer HTML5 path)

**Overlay / companion channels (send):**  
`companion:stage`, `companion:visual-state`, `overlay:trail|fly|point|clear-pointer`, `circle:explain`, …

---

## 6. Native core (`Neo.WinCore`)

Named pipe `\\.\pipe\neo-wincore-v1-<pid>` (`native-core.ts`). Protocol handlers include: health, UIA, cursor, hotkeys, audio capture/playback, memory_* (SQLite under `%APPDATA%\Neo\neo.db` by default). Native `speak_sapi` exists for helper tests only — app TTS is Cartesia, not SAPI.

---

## 7. Config / settings / persistence

| Layer | Source |
|-------|--------|
| Tunables | `src/config/neo-config.ts` ← env |
| Secrets + providers | `.env` / `%APPDATA%\Neo\.env` via `settings.ts` |
| UX flags | `%APPDATA%\Neo\settings.json` |
| Conversation memory | Native SQLite `neo.db` |
| Build id | `NEO_BUILD_ID` default `neo-v27-forward-mark` |

---

## 8. Not found in current code

| Claim | Evidence |
|-------|----------|
| **Auto-updater** | No `autoUpdater` usage in `src/` |
| **Plugin system** | No plugin loader; only Forge `auto-unpack-natives` |
| **Telemetry** | No analytics SDK; only local `trace.ts` + verification-state |
| **Install-time model download** | README/docs state models must be pre-installed |

---

## 9. Model / provider surface (configured, not all active)

| Domain | Providers in tree | Active factory path |
|--------|-------------------|---------------------|
| Vision | NVIDIA NIM, Groq, optional local VLM | `nvidia-nim.ts` + `local-vlm.ts` |
| STT | faster-whisper-local, groq, openai, assemblyai, whisper-local | `transcription/interface.ts` |
| TTS | **Cartesia only** | `tts/interface.ts` → `CartesiaTTS` |
| Planner replan | local llama / optional cloud | `local-planner.ts`, `planReactNext` |

---

## 10. Hotkeys / tray (defaults)

- PTT: `Ctrl+Shift+Space` (`settings` + `hotkey.ts`)
- Dictation: `Ctrl+Shift+Enter`
- Circle: CapsLock alone (`circle-explain` + `key-monitor`; override `NEO_CIRCLE_VK`)
- Tray: Chat, Settings, Quit (`tray.ts`)
