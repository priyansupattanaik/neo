# VOICE_AUDIT.md (Cartesia-only TTS)

## Active path

| Stage | Implementation |
|-------|----------------|
| Mic capture | Neo.WinCore WASAPI → temp WAV |
| VAD | Silero when installed; else continue to STT |
| STT | Configured provider (local Faster-Whisper / Groq / …) |
| TTS | **Cartesia only** — `tts/interface.ts` → `CartesiaTTS` |
| Playback | Main-process PowerShell MediaPlayer on Cartesia WAV |

## Files

- `src/services/tts/cartesia.ts`
- `src/services/tts/interface.ts`
- `src/services/tts/text-cleanup.ts`
- `src/main/speech.ts` → `createTTSProvider`

## Env

```
CARTESIA_API_KEY=
CARTESIA_VOICE_ID=
CARTESIA_MODEL_ID=sonic-3.5
TTS_PROVIDER=cartesia
```

## Failure mode

Missing key or API error → stage `error`, no alternate provider.
