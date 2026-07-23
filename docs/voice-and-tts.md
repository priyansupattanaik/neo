# Voice and text-to-speech

Voice input can use local Faster-Whisper / Silero when installed, or configured cloud STT. Spoken output is **Cartesia only** — no offline TTS fallback.

## Capture flow

1. The bundled .NET helper opens the selected WASAPI endpoint before the renderer is involved.
2. It writes a bounded temporary WAV with the native rate/channel/format metadata.
3. Neo validates PCM, Float32, and WAVE_FORMAT_EXTENSIBLE input, then downmixes/resamples to 16 kHz mono.
4. Silero decides speech/no-speech when ready. RMS is diagnostic-only.
5. The STT provider (local Faster-Whisper or configured cloud) transcribes.
6. The temporary capture is deleted; normal mode does not retain audio.

## Controls

| Shortcut | Behavior |
| --- | --- |
| `Ctrl+Shift+Space` | Push-to-talk (toggle) |
| `Ctrl+Shift+Enter` | Dictate into the focused field |
| Hold `CapsLock` + draw | Circle-explain a region |

Use Settings to select a microphone, record/analyze a sample, compare raw and processed playback, stop playback, and inspect VAD/transcript/latency.

## Explicit local installation (STT/VAD only)

- STT Python/runtime: `%LOCALAPPDATA%\Neo\runtime\stt`
- STT model: configured by `NEO_STT_MODEL` or the per-user installation
- VAD Python/runtime: `%LOCALAPPDATA%\Neo\runtime\vad`

Neo never downloads weights during startup. The Settings readiness panel distinguishes missing runtime, missing model, and ready state.

## TTS (Cartesia only)

Architecture:

```
finishWithSpeech → createTTSProvider → CartesiaTTS.speak()
```

Required env (project `.env` in development, or `%APPDATA%\Neo\.env` when packaged):

```
TTS_ENABLED=true
TTS_PROVIDER=cartesia
NEO_TTS_PROVIDER=cartesia
CARTESIA_API_KEY=
CARTESIA_VOICE_ID=f786b574-daa5-4673-aa0c-cbe3e8534c02
CARTESIA_MODEL_ID=sonic-3.5
```

If Cartesia fails (missing key, network, API error), speech fails cleanly and the error is shown in the stage UI. There is no degradation to another provider.

`stop()` aborts the in-flight Cartesia request and playback. Text cleanup removes JSON/action tags and URLs while preserving decimals and Windows paths.

## Diagnostics and privacy

`NEO_AUDIO_DEBUG=false` stores no diagnostic captures. If explicitly enabled, bounded raw/processed artifacts and metadata are retained for `NEO_DIAGNOSTICS_RETENTION_DAYS` and can be deleted from Settings.

See `neo-rebuild/AUDIO-DIAGNOSIS.md` for historical capture measurements.
