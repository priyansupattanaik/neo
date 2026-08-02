# CLAUDE.md

## Ponytail (always-on)

This project uses [ponytail](https://github.com/DietrichGebert/ponytail): **think before you build**.
Full rules: **`AGENTS.md`** (ladder: YAGNI → reuse → stdlib → platform → dep → one line → min code).
Do not over-engineer. Fix root causes. Prefer deletion. No brand hardcoding; keys/catalogs from `.env`.

---

Notes for agents working in this repo. Prefer **`src/` + AGENTS.md** over older “Neo / Claude-only” wording elsewhere.

## What this is

**Neo** is an Electron + TypeScript AI screen companion for Windows: voice or text → screen / UIA → point or multi-step OS actions → TTS.

## Architecture (stripped)

```
voice/text → companion.ts
  → multi-step? agency/runtime + tools
  → else UIA → optional vision → act
  → Cartesia speak
```

- `src/main/companion.ts` — only orchestrator  
- `src/agents/{intent,planner,tools,agency/runtime}.ts` — desktop actions  
- `src/services/tts/` — Cartesia only  
- `src/main/region-explain.ts` — circle  

No consult agent tree. No linear executor. No multi-TTS.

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
