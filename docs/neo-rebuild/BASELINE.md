# Neo local-first rebuild baseline

Captured: 2026-07-11 (Asia/Calcutta)

## Repository state

- Branch: `master`.
- Remote: legacy product remote removed during the Neo identity migration. No push is authorized.
- Working tree: already heavily modified and contains untracked user work. No branch or checkpoint commit was created because separating ownership safely is not currently possible.
- Runtime tools: Node 24.18.0, npm 11.4.0, .NET SDK 10.0.301/10.0.109 with .NET 8 and 10 runtimes, Python 3.14.6 default and Python 3.11 available.

## Existing verification

| Command | Result | Duration |
| --- | --- | ---: |
| `npm run lint` | PASS | 10,188 ms |
| `npm run typecheck` | PASS | 3,407 ms |
| `npm run verify:interactions` | PASS, 25 loops / 1,010 assertions | 3,270 ms |
| `node scripts/verify-agents.js` | PASS, 9 checks | 2,801 ms |
| `node scripts/verify-react.js` | PASS | 185 ms |
| `node scripts/verify-grounding-pipeline.js` | PASS, 22 checks | 165 ms |

These checks do not prove microphone quality, local model operation, native-helper behavior, packaged runtime behavior, or offline operation.

## Current architecture

```text
Electron main
  -> CompanionManager -> deterministic planner / ReAct -> PowerShell-backed Windows tools
  -> cloud vision adapter (NVIDIA/Groq)
  -> renderer chat -> getUserMedia -> MediaRecorder(Opus/WebM)
                   -> AudioContext decode -> Int16 PCM -> main IPC -> STT provider
  -> TTS provider -> PowerShell playback
```

## Current audio path

1. Electron global shortcut toggles recording.
2. Main process opens/waits for the chat renderer.
3. Chat renderer calls `getUserMedia` with mono, echo cancellation and noise suppression requests.
4. `MediaRecorder` encodes Opus in WebM chunks every 200 ms.
5. On stop, a new `AudioContext({sampleRate: 16000})` decodes the compressed recording.
6. The renderer copies only decoded channel 0, clamps Float32 samples and converts them to Int16.
7. Main IPC assumes the bytes are 16 kHz mono PCM and applies an RMS-only rejection gate.
8. The selected STT provider receives the PCM; the non-dictation default may be cloud-backed.

The browser is not required to grant a 16 kHz decode context, and the implementation does not inspect `decoded.sampleRate`. It also does not preserve the device format, mix multiple channels, provide pre-roll/post-roll, or retain diagnostic raw audio. See `AUDIO-DIAGNOSIS.md`.

## Providers and local behavior

- Vision/planning: NVIDIA NIM and Groq adapters are the implemented AI path; at least one key is currently expected for screen AI.
- STT: Groq, AssemblyAI, OpenAI, and a per-request `whisper.cpp` CLI adapter exist. Provider selection can silently prefer Groq when keyed.
- TTS: Cartesia is hard-wired in the current companion response path; other provider implementations exist but are not the active orchestration path.
- Memory: six recent user/assistant pairs are held in process memory; there is no durable session database.

## PowerShell hot paths

PowerShell is launched for key monitoring, UIA, OCR, Win32 cursor/input helpers, window focus, text injection, and audio playback. Repeated UIA/pointer operations therefore do not yet satisfy the persistent native-core requirement.

## Known reproduction and risk register

| Risk | Evidence | Status |
| --- | --- | --- |
| Initial/final speech can be lost | renderer must open before capture; no pre/post roll | Not hardware-reproduced in this run |
| Sample-rate mismatch | decoded rate is never checked before main assumes 16 kHz | Confirmed in source |
| Stereo handling incorrect | only channel 0 is used | Confirmed in source |
| Lossy intermediate | microphone is encoded to Opus/WebM before PCM | Confirmed in source |
| Silence gate rejects quiet speech | RMS `< 0.008` aborts without VAD | Confirmed in source |
| Dictation is not an independent capture path | dictation notification has no renderer handler found in the current chat capture block | Requires runtime reproduction |
| Unverified coordinate actions remain possible | `NEO_UIA_ONLY_ACTIONS` example default is false | Confirmed in configuration |
| Required local-first stack absent | no native helper, warmed Faster-Whisper worker, SQLite memory, llama.cpp lifecycle, or Kokoro worker | Confirmed by repository inventory |

## Phase 0 exit status

PARTIAL. Source mapping and baseline checks are captured. A real diagnostic microphone recording, audio metadata, and measured startup/action timing still require the diagnostic capture implementation and a manual microphone run on the target hardware.
