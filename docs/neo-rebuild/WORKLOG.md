# Worklog

> **Current TTS (post-2026-07):** Cartesia only — Fish/Kokoro/SAPI multi-provider paths were removed from `src/services/tts/`. Entries below are historical.

## 2026-07-11 - Phase 0 baseline

- Hypothesis: audio is degraded before STT by renderer-dependent startup, lossy intermediate encoding, and unchecked sample-rate/channel assumptions.
- Files inspected: root instructions and configuration, project overview, source/script inventory, audio/hotkey/preload/transcription paths, provider and PowerShell launch searches.
- Files changed: the initial evidence documents under `docs/neo-rebuild/`.
- Commands run: repository/toolchain inventory; legacy/provider/PowerShell searches; lint, typecheck, interaction, agent, ReAct, and grounding verification commands.
- Results: all six existing scripted checks passed; microphone/native/local-model/memory requirements remain unverified or absent.
- Measurements: lint 10,188 ms; typecheck 3,407 ms; interactions 3,270 ms; agent checks 2,801 ms; ReAct 185 ms; grounding 165 ms.
- Remaining defect: no opt-in diagnostic capture exists, so the reported voice defect is not yet recorded on target hardware.
- Next action: add deterministic audio conversion/metadata tests and opt-in diagnostic capture before altering STT selection.

## 2026-07-11 - Branding audit and local planner boundary

- Hypothesis: stale product aliases and a cloud-key gate prevented Neo from being an independent local-first ReAct agent.
- Files inspected: renderer/preload branding and Help links, package metadata, Git remotes, ReAct planner callback, llama.cpp official server documentation.
- Files changed: branding/docs links, preload/renderer Neo API alias, package metadata, `src/services/local-planner.ts`, ReAct integration/config, shutdown lifecycle, example environment and focused check.
- Commands run: tracked legacy string audits; `npx tsc --noEmit`; `npm run lint`; interaction and ReAct safety loops; emitting `npx tsc`; `node scripts/verify-local-planner.js`.
- Results: no legacy product alias or invented `neo-project` URL remains in owned product text; typecheck/lint and safety loops pass; local planner reports an explicit not-installed state without downloading or silently using cloud.
- Measurements: interaction loop 25 passes/1,010 assertions; planner unavailable-state check completes without starting a process.
- Remaining defects: llama.cpp and Qwen 3 4B GGUF are not installed, so real local planning latency/accuracy is not verified; local VLM and Kokoro remain absent.
- Next action: package the updated source, re-audit ASAR/security, then implement the on-demand local VLM boundary without downloading weights.
## 2026-07-11 - On-demand local VLM boundary

- Hypothesis: local visual reasoning can be added after UIA/OCR without allowing model-generated coordinates to bypass deterministic grounding.
- Files inspected: `src/main/companion.ts`, screenshot/crop utilities, NVIDIA grounding parser and action/refinement paths, llama.cpp server documentation.
- Files changed: `src/services/local-vlm.ts`, companion perception and circle-explain integration, app shutdown lifecycle, example configuration, focused verifier and test matrix.
- Commands run: TypeScript compile/no-emit, lint, local VLM unavailable-state and coordinate sanitizer check, local planner check and ReAct safety check.
- Results: local VLM is started only after UIA/OCR miss, binds to localhost, sleeps after configured idle time, never downloads, and zeroes confidence/coordinates while demoting click to point before action code. All focused checks pass.
- Measurements: real inference latency and RAM are unavailable because llama.cpp/Qwen3-VL weights are not installed.
- Remaining defects: no real Qwen3-VL inference benchmark; model management/download UI is absent; clean-environment packaged smoke and package audit must be rerun.
- Next action: rerun full regression/package checks and clean-working-directory packaged startup, then address model management and remaining Kokoro/VAD gaps.
## 2026-07-11 - Quiet-speech policy and Kokoro-first TTS

- Hypothesis: RMS rejection causes quiet dictation failures, while a persistent offline Kokoro worker can improve local speech without sacrificing the proven SAPI fallback.
- Files inspected: both audio ingestion paths, TTS provider factory, native SAPI lifecycle, preload playback remnants and official Kokoro usage documentation.
- Files changed: RMS gates removed, audio policy verifier, persistent Python Kokoro worker/client/provider, provider factory, shutdown lifecycle, package resources, example configuration and focused fallback verifiers.
- Commands run: TypeScript compile, lint, audio policy check, direct Kokoro worker health, and real native SAPI fallback start/cancel/state test.
- Results: quiet audio always reaches STT; RMS is diagnostic-only. Kokoro is preferred when explicitly installed and offline-ready; otherwise the same provider falls back visibly and cancellably to the long-running native SAPI helper. No model is downloaded.
- Measurements: SAPI fallback cancellation/state test passed; Kokoro synthesis latency and RAM remain unmeasured because the runtime/model directory is absent.
- Remaining defects: Silero/verified VAD is absent; real Kokoro quality/latency is unverified; model management UI is absent.
- Next action: rebuild/audit the package with the Kokoro worker, then add an explicit local model readiness surface and VAD worker boundary.
## 2026-07-11 - Silero VAD and readiness surface

- Hypothesis: speech/no-speech classification must use a verified model rather than amplitude, and users need one safe view of which local engines are actually ready.
- Files inspected: native and compatibility audio entry points, worker lifecycle patterns, settings IPC/preload/UI, official Silero VAD ONNX documentation.
- Files changed: persistent Silero ONNX worker/client, all four audio entry paths, shutdown/package resources, example configuration, VAD and RMS-policy verifiers, and local-engine readiness panel.
- Commands run: TypeScript compile, lint, audio policy verifier, Python worker health, and package-resource collision checks.
- Results: when installed, Silero decides speech using 16 kHz PCM and official timestamp processing; when absent or failed, Neo logs the explicit reason and continues to STT. RMS cannot reject speech. Settings reports native/STT/VAD/planner/vision/TTS readiness without exposing paths or secrets.
- Measurements: current Python 3.11 environment reports Silero runtime not installed; no speech accuracy or latency can be claimed.
- Remaining defects: real Silero inference benchmark and microphone corpus are blocked by missing runtime; packaged settings readiness UI needs runtime smoke.
- Next action: rebuild/package, inspect resources, and smoke the readiness IPC from a clean environment.
## 2026-07-12 — Action verification, native circle monitor, and current package

- Phase: 6, 12, 14, 15
- Hypothesis: result-only action checks and the PowerShell circle monitor could report success or retain a legacy process without proving the intended Windows state.
- Files inspected: `src/agents/tools.ts`, `src/agents/react.ts`, `src/main/key-monitor.ts`, native protocol/Windows helpers, package config and verification scripts.
- Files changed: typed observation/postcondition paths, native `get_key_state`, native key monitor, Windows regression assertions, Forge worker exclusions, evidence documents.
- Commands run: TypeScript, lint, all source verification scripts, thirteen process-bound integration scripts, native Windows regression, owned pointer E2E, Electron package, packaged startup process-tree audit, ASAR/identity/renderer/secret scans.
- Results: pointer fixture changed state and restored cursor; process-bound regressions passed; native build had 0 warnings/errors; package stayed alive with bundled helper and no PowerShell child; workers exist outside and not inside ASAR; scans passed.
- Measurements: interaction loop 25 runs / 1,010 assertions; memory 55 turns; packaged observation window 8–10 seconds. Model performance samples remain unavailable.
- Remaining defects: local model runtimes/weights absent; physical speech corpus and complete Windows scenario matrix incomplete; full developer step-through/dry-run surface absent; make/install/uninstall not rerun; invalid startup configuration currently logs an unhandled promise rejection.
- Next action: install model assets only through explicit user action, then run real audio/model benchmarks and the remaining visible/manual acceptance matrix.
## 2026-07-12 — Enforced dry-run and visible step-through verification

- Phase: 6, 12, 14, 15
- Hypothesis: a developer mode that only labels itself dry-run, or displays stale placeholders, cannot prove Neo withheld Windows input or selected the intended UIA target.
- Files changed: typed config, tool gate, verification state, companion/audio state hooks, context-isolated IPC, Settings panel, owned Electron fixtures.
- Commands run: `npx tsc`, `npm run lint`, config/ReAct/interaction checks, dry-run E2E, step-gate test, approval-gated UIA E2E, Settings render test, `npm run package`, packaged ASAR inspection, packaged `--settings` process-tree smoke.
- Results: dry-run exact button target resolved with hard tripwires on spawn/focus/pointer/keyboard/UIA invoke/URL; no input sent. Step-through paused with unchanged fixture, exposed the exact target signature, then activated only after Continue. Settings safely rendered 24 fields and malicious transcript text. Package contains the panel and starts with no PowerShell child.
- Remaining defects: local model runtime/weights and real inference benchmarks absent; physical spoken first/last-word corpus incomplete; full disposable Windows scenario matrix and installer/uninstaller consent test incomplete.
- Next action: complete safe Notepad/Calculator/Explorer/local-browser E2E scenarios, then run make/install boundary checks; model/audio benchmarks remain externally asset-dependent.
## 2026-07-12 — Ownership-proven disposable Windows scenarios

- Phase: 2, 6, 12, 13, 15
- Hypothesis: process existence and generic window titles cannot prove Neo acted on the disposable window rather than a user window.
- Changes: bounded native `list_windows`; pre-test PID/HWND snapshots; exact foreground ownership checks; UIA ValuePattern Notepad edit; file-byte save verification; Calculator UIA result verification; unique Explorer HWND verification; owned cleanup.
- Commands: native Debug build, `node scripts/e2e-windows-disposable.js`.
- Result: PASS for Notepad, Calculator and Explorer. The test refused weak Notepad title evidence during its first iteration, cleaned the exact owned PID, then passed using PID ownership and UIA. Local Electron browser control tests already pass. Physical voice E2E remains incomplete.
## 2026-07-13 — STT/log trust boundaries and measured UIA latency

- Phase: 2, 5, 12, 13, 15
- Defects: logs did not globally redact secrets; STT worker envelopes/results were weakly typed; pathological repeated transcripts were accepted; per-node UIA TreeWalker traversal exceeded one second and missed the foreground target at its element budget.
- Changes: recursive cycle-safe log redaction; typed STT envelope/result/segment validation; repeated-phrase rejection; bounded native UIA descendant collection; 15-run owned benchmark.
- Verification: typecheck/lint, secret-redaction checks, STT validation/worker checks, native Windows regression, 15 automation samples.
- Measurements: scan median 77.68 ms/worst 145.23; match 0.10/0.58; invoke 26.90/47.23; total 104.20/187.22; wrong target 0/15; false success 0/15. Original TreeWalker calibration was 1,015 ms for one failed scan.
- Remaining: local model/audio metrics require explicit assets/fixtures. Installer make passes, but live-profile install/uninstall needs explicit user approval.
## 2026-07-13 — Final trust, memory, dependency and lean-package pass

- Phase: 5, 8, 10, 11, 12, 13, 15
- Defects fixed: weak STT envelopes/repetition acceptance; secret-shaped log/message persistence; unused updater/ws dependencies; vulnerable transitive tar/tmp; volatile active tasks/entities/actions; cloud history sharing without explicit opt-in; weak multi-token UIA match; slow TreeWalker scan; development source in ASAR.
- Verification: complete non-Electron verifier suite; owned Settings/history/dry-run/step-through/pointer/Notepad/Calculator/Explorer fixtures; network-disabled live companion; 55-turn and layered-memory restart; 15 automation samples; package/startup/ASAR; full npm audit; typecheck/lint/diff/process scans.
- Current automation: scan 84.93 ms median / 143.36 worst; total action 117.01 / 189.70; wrong target 0/15; false success 0/15.
- Packaging: ASAR 675,459 bytes, current Squirrel/ZIP make passed, bundled helper found, no PowerShell child, no owned process after exit. Installer remains unsigned.
- External/manual blockers: local inference assets and user speech corpus absent. Live-profile install/uninstall was not run because approval review requires explicit user authorization. Automatic legacy-directory migration lacks an authoritative legacy path/contract and intentionally does not guess or delete user data.
## 2026-07-13 - Packaged settings migration

- Fixed pre-ready Electron user-data resolution by explicitly using %APPDATA%\Neo.
- Added bounded two-source UX migration with UTF-8 BOM handling and a three-boolean allowlist.
- Packaged audit passed; both legacy SHA-256 hashes and directories remained unchanged; cleanup was not invoked.

## 2026-07-13 - Hosted voice rollback and local model removal

- Phase: user-requested voice/performance rollback.
- Hypothesis: installed Neo fell back to robotic SAPI because provider credentials existed only in the repository configuration, while local Qwen/Gemma/Whisper paths added multi-second inference.
- Files inspected: TTS/transcription factories, SettingsStore, local planner/VLM manifests, installed Neo model/runtime folders.
- Files changed: src/main/env.ts, src/main/settings.ts, provider regression verifier, README and voice/rebuild documentation.
- External assets removed: Neo-owned model directory, model manifest, llama.cpp/STT/VAD runtimes and .venv-local.
- Measurements: 12.494 GB reclaimed; Cartesia natural-voice generation plus complete playback 4,007 ms.
- Tests: lint PASS; typecheck PASS; installed provider construction PASS; Cartesia HTTP/audio playback PASS; Forge make PASS; package content PASS; packaged startup PASS.
- Remaining defects: physical voice corpus, subjective user confirmation, unsigned installer, live install/uninstall, and Explorer HWND ownership.
## 2026-07-13 - Repository cleanup

- Phase: GitHub preparation.
- Preserved: .env, .env.example, live source, regression tests, documentation, agent rules, user data and node_modules for continued local development.
- Removed: root logs, artifacts, dist, out, native bin/obj, temporary WAV/JPEG fixtures, three obsolete legacy provider tests and four one-off mutation/diagnostic scripts.
- Space reclaimed: 755.72 MB.
- Git hygiene: .env remains ignored; .env.example is explicitly unignored; generated logs/artifacts/native outputs are ignored.
- Verification: secret-value comparison scan, legacy identity scan, lint, typecheck, dependency audit and final Git status.