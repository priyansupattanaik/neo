# Neo — TODO

## Done (do not re-build)

- Push-to-talk + STT providers (see `src/main/hotkey.ts`, `src/services/transcription/`)
- Vision via NVIDIA NIM / Groq (`src/services/nvidia-nim.ts`)
- ReAct multi-step desktop agent (`src/agents/react.ts` + `tools.ts`)
- UIA-first click path + anti-hallucination abstain
- Cartesia TTS is the sole speak path (done — no multi-provider TTS)
- Catalog from env (`NEO_CATALOG_JSON`), no hardcoded product brand URLs

## Next (product)

- [ ] Smart screenshot skip for pure follow-up chat (see `docs/plans/PLAN-smart-recapture.md` if present)
- [ ] Multi-monitor overlay polish
- [ ] Conversation export (markdown)
- [ ] Optional: remove unused TTS modules once re-enable is ruled out for good

## Ponytail debt (tech)

- [x] Single multi-step detector (`isMultiStepCommand` shared with intent)
- [x] Linear executor thinned to `tools.ts` (delete executor when `NEO_REACT=false` unused)
- [ ] Harden ReAct verify (process id / window title, not soft elementCount)
- [ ] Keep docs (`README`, `CLAUDE.md`) in sync when providers change

## HIPAA / local-only

- Local Whisper path exists; full audit log + encryption-at-rest still open if needed for a product mode
