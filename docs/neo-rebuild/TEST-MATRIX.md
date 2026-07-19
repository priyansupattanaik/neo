# Test matrix

Current profile: explicit hosted rollback requested on 2026-07-13. Groq handles transcription, Cartesia handles speech, and the downloaded local inference models/runtimes are removed.

| Area | Current evidence | Status |
| --- | --- | --- |
| TypeScript/lint | npm run lint and npm run typecheck | PASS |
| Natural voice | Cartesia raw PCM request returned HTTP 200; audible playback completed; actual provider factory is CartesiaTTS | PASS |
| Voice latency | Short natural-voice generation plus complete playback measured 4,007 ms | PASS, one sample |
| Transcription routing | Installed-profile provider factory is GroqWhisperProvider | PASS |
| Local model removal | Qwen3, Qwen3-VL, Gemma, SmolVLM, Distil-Whisper, llama.cpp, STT/VAD runtimes and temporary local venv removed; 12.494 GB reclaimed | PASS |
| Local planner/VLM | Both report unavailable; no matching model process is running | DISABLED BY USER REQUEST |
| Installed configuration | %APPDATA%\Neo\.env selected; credentials absent from package and settings.json | PASS |
| Cursor and identity | Supplied two-layer Neo mark remains packaged; legacy identity scan clean | PASS |
| Native helper | Release build completed with 0 warnings and 0 errors | PASS |
| Package contents | ASAR 732,598 bytes; Neo assets/helper/workers present; .env, model runtimes, secrets and legacy identity absent | PASS |
| Packaged startup | Isolated profile alive for 8 seconds; bundled helper present; no PowerShell child | PASS |
| Explorer ownership | Latest dedicated-HWND test remains unresolved and contradicts the older PASS claim | PARTIAL PASS |
| Physical spoken microphone | No representative user-spoken first/last-word corpus | PARTIAL PASS |
| Installer | Rebuilt Squirrel installer/ZIP/nupkg; unsigned; live install/uninstall was not run | PARTIAL PASS |

Last verified distributables (the generated out directory was removed during repository cleanup; run npm run make to recreate them):

- Neo-Setup.exe: 140,176,896 bytes; SHA-256 1936D33196C6AA49C478BD73880C94EFFBBD15BF2C3469C3DFDA9BAECDE1C463
- Neo-win32-x64-0.1.0.zip: 144,544,858 bytes; SHA-256 CBE01DC9FAB44DB620E754058758C48A11756A24212F32007E1DA19C346D3814
- Neo-0.1.0-full.nupkg: 139,363,399 bytes; SHA-256 77632A5BB10AF50757F817454AD53D8AFFBFD1F41810F06609D19404E8707EC5