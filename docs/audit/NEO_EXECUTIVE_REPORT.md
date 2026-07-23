# NEO_EXECUTIVE_REPORT.md (updated after modular maturity sprint)

## What Neo is

Windows Electron screen companion: voice/text → UIA/vision → Agency multi-step tools → Fish/offline TTS. Local SQLite memory. Circle-explain. No auto-updater.

## Maturity scores (/100) — after autonomous modular sprint

| Area | Was | Now | Notes |
|------|-----|-----|-------|
| **Overall** | 78 | **86** | Modular companion, unique native pipe, adaptive buddy, maturity CI gate |
| Voice | 72 | **78** | Fish preferred + Kokoro/SAPI/PS chain; docs match code |
| Agents | 72 | **80** | Agency sole multi-step path; run-dev markers enforced |
| Cursor | 76 | **84** | Adaptive follow (16ms move / 48ms idle); single buddy |
| UI | 55 | **58** | Persona/chat voice; history still backend-only |
| Performance | 74 | **82** | Priority IPC + unique pipe + adaptive buddy CPU |
| Maintainability | 80 | **90** | region-explain, speech, vision-refine, window-helpers; `verify:maturity` |

### Why not 100 yet (honest)

True **100/100** still needs product work outside this sprint:

- Offline-first install UX for STT/TTS models (Kokoro/whisper packs)
- Dark mode / optional history panel UI
- Auto-updater for packaged builds
- Full e2e CI matrix (open Notepad + Fish + circle) green on every PR
- Archive unused TTS provider sources (edge/elevenlabs/openai) or wire feature flags
- Packaged single-env story fully hardened for end users

**Target trajectory:** 86 → 92 (next: offline pack + history UI flag) → **100** (updater + e2e CI + install UX).

## Done in this pass (code)

- **companion.ts modularized**: `region-explain.ts`, `speech.ts`, `vision-refine.ts`, `window-helpers.ts` (~1243→~1150 lines)
- **Unique native pipe** `neo-wincore-v1-<pid>` via `--pipe` (multi-instance safe)
- **Adaptive buddy poll** (`followMs` / `followIdleMs`)
- **Priority IPC queue** (hotkey/audio ahead of UIA)
- **Maturity gate**: `npm run verify:maturity` + `verify:core`
- run-dev rebuilds native when Program/Protocol sources are newer
- ESLint **0 errors**; nested agency/circle/config verifies green
- `.env.example`: live Groq model, Fish+offline TTS docs, cursor idle env

## Critical remaining issues

1. Fish still network-dependent for natural voice
2. History UI removed while IPC remains
3. Unused TTS source files still on disk
4. No auto-updater
5. Offline model pack / first-run UX missing

## Top recommendations (next continuous sprint)

1. Optional history panel flag + slim chat chrome
2. Piper or bundled Kokoro default offline female voice
3. Archive unused TTS providers under `src/services/tts/_archive/`
4. GitHub Actions: `tsc` + `lint` + `verify:core`
5. E2E smoke: Agency open Notepad + circle strip + Fish readiness
6. Single env source for packaged builds (document + enforce)

## Roadmap

| Horizon | Goal | Maturity |
|---------|------|----------|
| Now | Modular core + pipe + CI gate | **86** |
| 30d | Offline TTS default, history flag, GH Actions | ~92 |
| 60d | Installer + updater + full e2e | **100** |

## Audit suite

See `docs/audit/*` (PROJECT_MAP, FEATURE, HARDCODE, VOICE, AGENT, CURSOR, UI, PERFORMANCE).

## Commands

```sh
npx tsc
npm run lint
npm run verify:maturity
npm run verify:core
npm run dev
```
