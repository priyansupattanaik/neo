# Final report

Status: **PARTIAL PASS**.

On 2026-07-13 the user explicitly requested removal of the local Qwen/model pipeline and restoration of the previously configured faster, natural voice behavior. Neo now selects CartesiaTTS for speech and GroqWhisperProvider for transcription from both the development configuration and the installed per-user configuration at %APPDATA%\Neo\.env.

Removed Neo-owned assets:

- all model weights under %LOCALAPPDATA%\Neo\models, including Qwen3, Qwen3-VL, Gemma, SmolVLM and Distil-Whisper;
- %LOCALAPPDATA%\Neo\local-models.json;
- llama.cpp, local STT and local VAD runtimes;
- the repository temporary local Python environment.

The removal reclaimed 12.494 GB. Neo conversation history, neo.db, user settings, native Windows helper, source workers and branding were preserved.

Verification:

- actual installed-profile provider construction: CartesiaTTS and GroqWhisperProvider;
- local planner and VLM report unavailable;
- no Qwen/llama/Gemma model process is running;
- Cartesia returned HTTP 200 and audible natural speech; generation plus complete playback took 4,007 ms;
- lint and typecheck pass;
- native helper Release build passes with zero warnings/errors;
- installer, ZIP and nupkg rebuilt and verified, then removed from the working tree as reproducible generated output during repository cleanup;
- packaged content contains no .env, local model runtime, secret or legacy identity;
- packaged Neo stayed alive for eight seconds with its bundled native helper and no PowerShell child.

Partial boundaries:

1. Naturalness was audibly exercised but remains subjective; the user should confirm the restored voice on their speakers.
2. A representative physical-microphone corpus was not recorded.
3. The older unique-Explorer-HWND claim is stale; ownership-safe Explorer launch remains unresolved.
4. The installer is unsigned and live install/uninstall was not run.
5. Historical local-model benchmark results remain in MODEL-BENCHMARKS.md only as historical evidence; those models are no longer installed or active.