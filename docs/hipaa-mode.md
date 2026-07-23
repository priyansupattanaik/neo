# Local-only privacy mode

`HIPAA_MODE=true` is a technical data-routing safeguard. It is not a certification and does not by itself make a deployment HIPAA compliant.

When enabled, Neo enforces:

- local Faster-Whisper transcription even if a cloud STT provider is configured;
- no cloud vision or cloud ReAct replanning;
- local UI Automation, OCR, planner/reasoner, SQLite memory, and native Windows input.

TTS remains **Cartesia only** (spoken text leaves the device when TTS is enabled). Disable `TTS_ENABLED` if spoken replies must not leave the machine.

If the required local vision path is unavailable, Neo fails explicitly instead of falling back to a configured cloud key. A dedicated runtime test verifies these overrides with cloud credentials/providers intentionally present.

Recommended privacy configuration:

```dotenv
HIPAA_MODE=true
NEO_EXTERNAL_HISTORY=false
NEO_AUDIO_DEBUG=false
NEO_UIA_ONLY_ACTIONS=true
NEO_REACT_CLOUD_LLM=false
```

Operational responsibilities remain with the deploying organization: Windows account/device controls, disk encryption, access reviews, log retention, incident response, model licensing, backup handling, and any required agreements with services that are enabled outside local-only mode. Consult qualified privacy/security counsel before handling regulated data.

Normal conversation memory persists locally in `%APPDATA%\Neo\neo.db`. Use private sessions or disable memory where persistence is not appropriate. Opt-in audio diagnostics write bounded artifacts locally until retention cleanup or manual deletion.
