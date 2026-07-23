# CLAUDE.md

## Ponytail (always-on)

This project uses [ponytail](https://github.com/DietrichGebert/ponytail): **think before you build**.
Full rules: **`AGENTS.md`** (ladder: YAGNI → reuse → stdlib → platform → dep → one line → min code).
Do not over-engineer. Fix root causes. Prefer deletion. No brand hardcoding; keys/catalogs from `.env`.

---

Notes for agents working in this repo. Prefer **`src/` + AGENTS.md** over older “Neo / Claude-only” wording elsewhere.

## What this is

**Neo** is an Electron + TypeScript AI screen companion for Windows: voice or text → screen / UIA → point or multi-step OS actions → TTS.

## Architecture

```
src/
├── main/                  # Electron main (Node)
│   ├── index.ts           # Windows, IPC, bootstrap
│   ├── companion.ts       # Orchestrator (intent → ReAct | UIA/vision → act → speak)
│   ├── screenshot.ts      # desktopCapturer + crops
│   ├── pointer.ts         # Cursor flight + overlay IPC
│   ├── uia.ts / ocr.ts    # Accessibility + OCR
│   ├── audio.ts / hotkey.ts / tray.ts / settings.ts
│   └── circle-explain.ts  # CapsLock-hold region explain
├── agents/
│   ├── intent.ts          # Free intent router
│   ├── planner.ts         # Heuristic PlanStep[]
│   ├── tools.ts           # Single OS tool implementation
│   ├── react.ts           # ReAct loop (default multi-step path)
│   ├── executor.ts        # Linear fallback (NEO_REACT=false) → tools
│   └── catalog.ts         # Env-driven apps/sites
├── services/
│   ├── nvidia-nim.ts      # Vision + planReactNext (NVIDIA NIM / Groq backends)
│   ├── transcription/     # AssemblyAI / OpenAI / Groq / whisper-local
│   └── tts/               # Cartesia only (cartesia.ts + interface + text-cleanup)
├── config/neo-config.ts
├── preload/
└── renderer/              # chat, overlay, companion-cursor, settings
```

### End-to-end query flow

1. Chat `chat:query` or PTT → PCM → transcription → `CompanionManager.processQuery`
2. **Intent** (free) + heuristic plan preview
3. If multi-step / open-heavy → **Agency** (`runAgencyAgent`) using tools only when possible (no vision)
4. Else **UIA scan**; strong match → act without screenshot/LLM
5. Else capture screens → vision describe or grounded JSON (element_id preferred)
6. Act via UIA Invoke / mouse; optional free-VL refine only if `NEO_UIA_ONLY_ACTIONS` is false
7. TTS (Cartesia) async; text returns to chat immediately

### Coordinate spaces (pointing)

Still three spaces when using vision refine:

1. **imageDimensions** — JPEG sent to the model (cap `NEO_MAX_IMAGE_DIM`, default 1568)
2. **native crop** — high-DPI crop from `_source` for refine
3. **display DIP** — overlay / `flyPointerTo`

Never send pass-1 images larger than the max dim. Never put `_source` NativeImage on IPC. Strip POINT tags before TTS.

### Dev

```sh
npm install
npx tsc
npm run dev
```

Checks: `node scripts/verify-agents.js`, `node scripts/verify-react.js`.

### Security

API keys in settings / `.env` plain text — fine for personal local tools, not for locked-down distribution without encryption. See `SECURITY.md`.
