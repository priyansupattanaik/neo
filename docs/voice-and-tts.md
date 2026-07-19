# Voice and text-to-speech

Neo is local-first. Voice input defaults to Faster-Whisper, speech detection to Silero, and spoken output to Kokoro with cancellable Windows SAPI fallback. Cloud adapters remain optional explicit compatibility paths.

## Capture flow

1. The bundled .NET helper opens the selected WASAPI endpoint before the renderer is involved.
2. It writes a bounded temporary WAV with the native rate/channel/format metadata.
3. Neo validates PCM, Float32, and WAVE_FORMAT_EXTENSIBLE input, then downmixes/resamples to 16 kHz mono.
4. Silero decides speech/no-speech when ready. RMS is diagnostic-only.
5. The persistent Faster-Whisper worker transcribes locally.
6. The temporary capture is deleted; normal mode does not retain audio.

## Controls

| Shortcut | Behavior |
| --- | --- |
| `Ctrl+Shift+Space` | Push-to-talk request |
| `Ctrl+Alt+D` | Dictate into the focused field |

Use Settings to select a microphone, record/analyze a sample, compare raw and processed playback, stop playback, and inspect VAD/transcript/latency.

## Explicit local installation

- STT Python/runtime: `%LOCALAPPDATA%\Neo\runtime\stt`
- STT model: configured by `NEO_STT_MODEL` or the per-user installation
- VAD Python/runtime: `%LOCALAPPDATA%\Neo\runtime\vad`
- Kokoro: `NEO_KOKORO_MODEL_DIR` plus its explicitly installed worker runtime

Neo never downloads weights during startup. The Settings readiness panel distinguishes missing runtime, missing model, and ready state.

## TTS

`TTS_PROVIDER=local` selects Kokoro-first behavior. If Kokoro is not ready, Neo uses Windows SAPI through the native helper. `stop()` cancels both paths. Text cleanup removes JSON/action tags and URLs while preserving decimals and Windows paths.

For the previously configured natural hosted voice, set TTS_PROVIDER=cartesia and its credentials in %APPDATA%\Neo\.env (installed) or the repository .env (development). This sends response text to Cartesia and is never selected without that explicit setting.

Optional Cartesia, OpenAI, ElevenLabs, and Edge adapters send text externally only when explicitly selected. `HIPAA_MODE=true` overrides cloud-configured STT/TTS and forces the local providers.

## Diagnostics and privacy

`NEO_AUDIO_DEBUG=false` stores no diagnostic captures. If explicitly enabled, bounded raw/processed artifacts and metadata are retained for `NEO_DIAGNOSTICS_RETENTION_DAYS` and can be deleted from Settings.

The latest measured physical device capture/playback passed, but the user-spoken first/last-word corpus is still a manual acceptance boundary. See `neo-rebuild/AUDIO-DIAGNOSIS.md`.
