# FEATURE_AUDIT.md (TTS section refresh)

| Feature | Status | Notes |
|---------|--------|-------|
| **TTS Cartesia** | ACTIVE | Sole path; `CARTESIA_API_KEY` required |
| **TTS other providers** | REMOVED | fish, kokoro, sapi, edge, elevenlabs, openai, local deleted |

Speak path: `finishWithSpeech` → `createTTSProvider` → `CartesiaTTS.speak()`.
