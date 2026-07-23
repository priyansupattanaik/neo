# VOICE_AUDIT.md

## Current engines (from source)

| Layer | Implementation | Evidence |
|-------|----------------|----------|
| **Mic capture (primary)** | Neo.WinCore WASAPI → temp WAV | `hotkey.ts` start/stop_audio_capture; `audio.processNativeCapture` |
| **Mic capture (compat)** | Renderer getUserMedia → PCM | chat HTML + `audio:recording-complete` |
| **VAD** | Optional Silero Python worker | `transcription/vad-worker.ts`, `audio.detectSpeech` |
| **STT** | **Selected one of:** faster-whisper-local, groq, openai, assemblyai, whisper-local | `transcription/interface.ts`; `audio.transcribe` **no multi-fallback** |
| **TTS** | **Fish Audio only** | `tts/interface.ts` → `FishAudioTTS`; chat plays MP3 via HTML5 |
| **Playback** | Renderer `Audio()` + `tts:play` IPC | `fish-audio.ts`, chat `onTTSPlay` |
| **Unused TTS** | Cartesia, Kokoro, Edge/WinRT, ElevenLabs, OpenAI, Local SAPI, NativeSapi classes | Comments mark UNUSED; not in factory |

## Settings defaults (settings.ts)

- `transcriptionProvider` default in defaults: `faster-whisper-local`
- `ttsProvider` default: `fish`
- Env: `FISH_API_KEY`, `FISH_AUDIO_MODEL` default `s2.1-pro-free`

## Pipeline latency sources

1. Hold-to-talk wait for user release  
2. Native WAV decode + optional VAD RPC  
3. Full utterance STT (segment loop possible)  
4. Full agent/vision path before speech  
5. Fish API network RTT (sentence-streamed chunks)  
6. HTML5 decode + autoplay unlock requirement  

## Limits / cleanup

- Max utterance: `NEO_STT_MAX_UTTERANCE_MS` (config)  
- Pre/post roll: config  
- Temp WAV unlinked in `processNativeCapture` finally  
- Fish abort via AbortController + `tts:stop`  

## Interruptions

- `stop_playback` before capture start (barge-in attempt)  
- Fish `stop()` sends `tts:stop` to windows  

## Device switching

- Diagnostics can list devices; main PTT path uses native default/device id from capture metadata  
- Full hot-swap UX: **PARTIAL**

## Broken / fragile (observed from code + prior runtime logs)

| Issue | Evidence |
|-------|----------|
| Fish empty key hard-fails | interface throws/speaks error |
| Chat must exist for HTML5 play | fish-audio finds chat URL |
| Autoplay policy | chat unlocks on first gesture |
| Config contradiction | `neo-config.localAudio.ttsProvider` enum **kokoro\|sapi** vs settings **fish** |
| Kokoro worker still started on app boot | `index.ts` imports `kokoroWorker` / stop on quit — cost without use |

## Recommended FREE stack (audit recommendation only)

| Rank | STT | Notes |
|------|-----|-------|
| 1 | **Faster-Whisper** (already in tree) | Best quality/latency local when installed |
| 2 | whisper.cpp / whisper-local | Present as provider |
| 3 | Vosk | **Not in tree** — would be new work |

| Rank | TTS | Notes |
|------|-----|-------|
| 1 | **Piper** | Not in tree; true free offline |
| 2 | **Kokoro** | In tree but **disconnected** from factory |
| 3 | **Windows Native SAPI** | In tree (`native-sapi`, `local.ts`) but **disconnected** |

**Female voice free options:** Kokoro `af_heart` (env `NEO_KOKORO_VOICE` in config); Piper female voices; SAPI Zira.  
**Fish Audio** is **cloud / account-based** — not free-offline; currently **only active** TTS.

## Quality / latency / memory (qualitative)

| Engine | Quality | Latency | Memory |
|--------|---------|---------|--------|
| Fish s2.1-pro-free | High (cloud) | Network-bound | Low local |
| Faster-Whisper large | High | CPU seconds | High if model loaded |
| Kokoro 82M | Medium-high | Local | Medium |
| SAPI | Low (robotic) | Very low | Low |

## Score contribution (for executive report)

Voice maturity limited by: single cloud TTS dependency, unused local engines still packaged, STT/VAD optional install complexity.
