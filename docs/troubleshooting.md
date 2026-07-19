# Troubleshooting

## Neo does not start

- Use Windows 11 x64 with the .NET 8 desktop/runtime support required by the bundled helper.
- From source, run `npm run typecheck` and then `npm run dev` to see the controlled startup error.
- Check Task Manager for another `Neo.exe` instance.
- Invalid numeric or boolean environment values stop startup intentionally; compare `.env` with `.env.example`.

## Tray icon is hidden

Open the taskbar overflow (`^`) and enable Neo under Windows taskbar tray-icon settings. The expected icon is the two-layer blue forward cursor, not a gem or classic mouse arrow.

## Local engine says unavailable

Open **Settings & Local Engines** and read the explicit reason. Neo does not download missing models automatically.

- STT/VAD runtimes are discovered under `%LOCALAPPDATA%\Neo\runtime`.
- Planner/vision paths are read from `%LOCALAPPDATA%\Neo\local-models.json` or the matching `NEO_*` environment override.
- A vision GGUF requires its matching `NEO_VLM_MMPROJ`; a model without a projector is not marked ready.
- Stock llama.cpp b9978 rejects the official Qwen3-VL GGUF architecture on this machine; use a verified compatible model/projector pair.

## “Answer question 13” does not answer

Neo should classify this as screen reasoning, not try to click those words. Confirm the foreground window is visible, then try circling the full question. UIA/OCR text must contain the question and options before the local text reasoner runs. Direct visual quiz solving deliberately abstains.

## Pointer does not move or click

- Keep `NEO_UIA_ONLY_ACTIONS=true` while debugging.
- In Settings, inspect the target signature, score, foreground HWND, planned postcondition, and verification result.
- Use dry-run to confirm target resolution without input.
- Use step-through and click **Continue** only after the correct target appears.
- Full-screen secure desktops and elevated applications may reject input from a non-elevated Neo process.

## Microphone or transcription fails

1. In Windows Privacy > Microphone, allow desktop applications.
2. In Neo Settings, choose the intended microphone and record a test.
3. Check native format, duration, RMS/peak/clipping, VAD, transcript, and latency.
4. Compare **Play raw** and **Play processed**.

Very low RMS is reported but does not reject speech. If VAD says silence, move closer or choose the correct device. If VAD is unavailable, Neo continues to STT and reports the reason.

## Spoken responses are silent

Neo prefers Kokoro only when its explicit local runtime is ready; otherwise it uses cancellable Windows SAPI. Verify Windows has an installed speech voice and the correct output device is selected. Optional cloud TTS runs only when explicitly selected and is disabled by local-only privacy mode.

## Optional cloud fallback errors

Credentials are read from `.env`, never edited in renderer UI. A 401 usually means an invalid/expired key; 429 is provider throttling; 400 commonly indicates an unsupported model/request. Neo’s local deterministic actions and memory should continue without these providers.

## Memory or package concerns

- Conversation memory is `%APPDATA%\Neo\neo.db`; private/disabled sessions are not persisted.
- Use the in-app clear/delete controls rather than editing SQLite while Neo runs.
- The unsigned development installer may trigger Windows reputation warnings.
- Run `node scripts/verify-package-contents.js` after packaging to detect leaked venvs, secrets, source, tests, or legacy identity.
