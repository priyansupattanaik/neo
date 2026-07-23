# NEO_EXECUTIVE_REPORT.md

## What Neo is

Windows Electron screen companion: voice/text → UIA/vision → Agency multi-step tools → **Cartesia TTS only**. Local SQLite memory. Circle-explain. No auto-updater.

## Maturity scores (/100)

| Area | Score | Notes |
|------|-------|-------|
| **Overall** | **86** | Modular companion, unique native pipe, adaptive buddy, maturity CI |
| Voice | **82** | Cartesia-only; no TTS fallback chain |
| Agents | **80** | Agency sole multi-step path |
| Cursor | **84** | Adaptive follow (16ms move / 48ms idle) |
| UI | **58** | Persona/chat voice; history backend-only |
| Performance | **82** | Priority IPC + unique pipe + adaptive buddy |
| Maintainability | **90** | Split modules + `verify:maturity` |

### Why not 100 yet

- Offline STT install UX (not TTS — TTS is cloud Cartesia by design)
- Dark mode / optional history panel
- Auto-updater
- Full e2e CI matrix green on every PR
- Packaged single-env story hardened for end users

## TTS architecture (hard rule)

```
finishWithSpeech → createTTSProvider → CartesiaTTS.speak()
```

Zero provider registry. Zero fallback to Fish/Kokoro/SAPI/Edge/etc. Missing key or API error fails cleanly.

## Commands

```sh
npx tsc
npm run lint
npm run verify:maturity
npm run verify:core
npm run dev
```
