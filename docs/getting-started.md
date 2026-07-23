# Getting started

Neo is a Windows-native, local-first agentic cursor. No API key is required for UI Automation, pointer actions, memory, microphone capture, or local STT/VAD/planning. Spoken replies need `CARTESIA_API_KEY` (Cartesia is the only TTS provider).

## Run from source

```powershell
cd <path-to-neo-checkout>
npm install
npm run typecheck
npm run dev
```

Or build the current unsigned installer and ZIP with `npm run make` and use the artifacts under `out\make`.

## First launch

1. Open **Settings & Local Engines** from the Neo tray icon.
2. Confirm **Windows core** is ready.
3. Review local STT, VAD, planner, vision, and TTS readiness.
4. Choose a microphone, select **Record test**, speak, then stop and analyze.
5. Compare **Play raw** with **Play processed** and inspect VAD/transcript/latency.
6. Keep dry-run enabled while validating a new machine, or enable step-through to approve each action.

Local runtimes and models are explicit per-user installations under `%LOCALAPPDATA%\Neo`; Neo does not download them at startup. Optional cloud credentials may be placed in `.env` as fallback paths.

## Everyday controls

| Control | Action |
| --- | --- |
| `Ctrl+Shift+Space` | Push-to-talk (toggle, left hand) |
| `Ctrl+Shift+Enter` | Dictate into the focused field |
| Hold CapsLock, draw, release | Explain the circled region |
| Tray click | Open Chat |

Try:

- “What is on my screen?”
- “Answer question number 13.”
- “Click South.”
- “Open Notepad and type hello.”

Question-solving requests are not treated as UI labels to click. Neo first reads UIA/OCR text, uses the local text reasoner, explains the answer, and only acts when you explicitly ask for an action.

## Safe validation

```dotenv
NEO_UIA_ONLY_ACTIONS=true
NEO_AGENT_DRY_RUN=true
NEO_AGENT_STEP_THROUGH=false
```

Dry-run resolves and displays the real target but sends no Windows input. Step-through pauses before input and waits for **Continue**. **Cancel active task** wakes a pending approval and stops the run.

See [voice and TTS](./voice-and-tts.md), [troubleshooting](./troubleshooting.md), and the [test matrix](./neo-rebuild/TEST-MATRIX.md).
