# Optional provider gateway

Neo does not include or require a proxy server. Local UI Automation, OCR, STT/VAD, planning, memory, and pointer actions work without one. Cartesia TTS requires outbound HTTPS when voice is enabled.

If an organization enables optional cloud providers, credentials are read from `.env`. A managed gateway can be introduced only if it implements the exact provider API expected by the selected adapter and preserves TLS, authentication, request limits, redaction, and audit requirements.

There is no `worker/` gateway implementation in this repository, no generic proxy URL setting in the current Settings UI, and no claim that a third-party gateway is compatible. Do not follow older deployment instructions that refer to nonexistent routes or provider adapters.

For a team deployment, document and test each configured endpoint separately. Keep credentials out of renderer IPC, source control, command lines, screenshots, and support logs. `HIPAA_MODE=true` disables cloud vision/STT/TTS routes rather than sending them through a gateway.
