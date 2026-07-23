# FEATURE_AUDIT.md

**Evidence base:** `src/`, `native/`, `package.json`, `scripts/`, renderers.

Status legend: **COMPLETE** · **PARTIAL** · **BROKEN** · **DEAD CODE** · **UNUSED**

---

| Feature | Status | Files | Dependencies | Limitations |
|---------|--------|-------|--------------|-------------|
| **Chat text query** | COMPLETE | `companion.ts`, `index.ts` `chat:query`, chat HTML | Cloud/local vision depending on path | Cloud keys or local VLM for many paths |
| **Push-to-talk** | PARTIAL | `hotkey.ts`, `audio.ts`, chat mic | Neo.WinCore audio | Native poll timeouts under load; Electron toggle fallback |
| **Dictation** | PARTIAL | `hotkey.ts`, `text-injector.ts` | Native capture + STT | Same native reliability issues |
| **STT (configured provider)** | PARTIAL | `transcription/*`, `audio.ts` | Groq/local/etc per settings | Single provider only (no chain); local needs install |
| **VAD (Silero)** | PARTIAL | `vad-worker`, `audio.ts` detectSpeech | Python worker optional | Soft/hard path varies; may be unavailable |
| **TTS Fish Audio** | PARTIAL | `tts/fish-audio.ts`, `interface.ts`, chat play | Network + `FISH_API_KEY` | Empty key → hard error; needs chat window for HTML5 audio |
| **TTS other providers** | DEAD CODE / UNUSED | cartesia, kokoro, edge, elevenlabs, openai, local, native-sapi modules | — | Not returned by `createTTSProvider` |
| **Intent routing** | COMPLETE | `intent.ts` | None | Heuristic only |
| **Heuristic planner** | COMPLETE | `planner.ts` | Catalog env | Limited NL coverage |
| **Agency multi-step runtime** | COMPLETE | `agency/runtime.ts`, `tools.ts` | UIA/native | Soft verify; max steps config |
| **ReAct agent** | DEAD CODE (shim) | `react.ts` re-exports agency | — | Name remains in docs/scripts |
| **Linear executor** | UNUSED | `executor.ts` | tools | No import from `companion.ts` |
| **Agency consult personas** | PARTIAL | `agency/catalog.ts`, manager, companion chat | Cloud LLM | Advice only; no OS tools |
| **UIA scan / match / invoke** | COMPLETE | `uia.ts`, tools | Neo.WinCore or PS fallback | Windows only |
| **OCR** | PARTIAL | `ocr.ts` | Native/platform OCR | Used for sparse UIA / circle |
| **Vision describe/find/click** | PARTIAL | `nvidia-nim.ts`, companion | NVIDIA/Groq APIs | Model IDs churn; Groq deprecations seen in logs |
| **Local VLM / planner** | PARTIAL | `local-vlm.ts`, `local-planner.ts` | User-installed llama.cpp | No auto-download |
| **Companion cursor buddy** | COMPLETE | `index.ts` buddy, companion-cursor HTML | Electron transparent window | Polling ~16ms |
| **Pointer flight** | COMPLETE | `pointer.ts`, `input-control.ts` | Native cursor | Overlay fly triangle disabled |
| **Circle explain** | PARTIAL | `circle-explain.ts`, companion `explainRegion` | Vision/OCR | Meta-leak mitigated; large circles still weak |
| **Conversation history UI** | DEAD CODE | IPC still present; chat panel removed | Memory backend remains | `verify-history-ui.js` may be stale |
| **Conversation memory (backend)** | COMPLETE | `conversation-memory.ts`, NativeMemory.cs | SQLite | FTS search present |
| **Memory FTS semantic recall** | PARTIAL | NativeMemory search, companion inject | Native | Keyword FTS not embeddings |
| **Settings window** | PARTIAL | settings HTML, readiness IPC | local engines status | Keys from .env only |
| **Hotkeys** | PARTIAL | hotkey + key-monitor | Native + Electron | Poll timeout spam historically |
| **Tray** | COMPLETE | `tray.ts` | Electron | — |
| **Overlay status/trail** | COMPLETE | overlay HTML | IPC | — |
| **Step-through / dry-run** | PARTIAL | step-gate, verification-state, tools | Settings UI | Settings verification UI depth unknown |
| **Audio diagnostics** | PARTIAL | audio-diagnostics, settings | Native | Opt-in debug |
| **HIPAA / private session** | PARTIAL | settings flags | Disables cloud TTS path | TTS throws if HIPAA on |
| **Multi-monitor** | PARTIAL | screenshot, overlay per display | Electron screen API | Complex edge cases |
| **Auto-updater** | UNUSED | — | None in src | Not implemented |
| **Plugins** | UNUSED | — | Forge unpack only | — |
| **Telemetry** | UNUSED | — | Local trace only | — |
| **Squirrel installer** | COMPLETE | forge.config makers | Electron Forge | Unsigned per README |
| **Spatial-context agent helper** | DEAD CODE | `spatial-context.ts` | — | No imports |
| **UI heuristics** | COMPLETE | `ui-heuristics.ts` | Used by companion for point bias | Taskbar/start heuristics |

---

## Voice pipeline (as wired)

1. Hotkey → native capture WAV **or** renderer PCM  
2. Optional VAD  
3. `createTranscriptionProvider` **single** provider  
4. `companion.processQuery`  
5. `createTTSProvider` → **Fish only** → chat HTML5 `tts:play`

## Agent multi-step (as wired)

1. `classifyIntent` + `planTaskHeuristic`  
2. If multi/open-heavy → `runAgencyAgent`  
3. Tools in `tools.ts` + soft verify + recovery  
4. Optional `localPlanner` / `planReactNext` when stuck  
