# HARDCODE_AUDIT.md

**Scope:** `src/`, `native/` (representative), configs.  
**Rule:** values that are fixed in source or defaults without user settings, or legacy names.

---

## Critical / High

| Location | Finding | Risk | Recommended fix |
|----------|---------|------|-----------------|
| `src/services/tts/interface.ts` | TTS factory **forces Fish**; other providers unreachable | Config UI lists cartesia/local/etc. but they no-op / error | Align settings schema + UI with Fish-only or re-wire factory |
| `src/services/tts/fish-audio.ts` | Default model `s2.1-pro-free`; URL `https://api.fish.audio/v1/tts` | Vendor lock; free tier may change | Keep URL in config; document model enum |
| `src/main/settings.ts` defaults | `groqModel: "qwen/qwen3.6-27b"`, Cartesia voice UUIDs, Fish defaults | Stale models break vision (history: llama-4-scout 404) | Versioned model list; health-check on start |
| `src/services/vision-models.ts` | Hardcoded NIM/Groq model ID lists + base URLs | Same | Env-driven catalogs |
| `src/services/nvidia-nim.ts` | Prompt strings (large), `D:\\Folder` example in planner prompt | Prompt drift; path example Windows-specific | Prompt modules; OS-agnostic examples |
| `src/main/native-core.ts` | Pipe `\\.\pipe\neo-wincore-v1` | Multi-instance conflict | Unique pipe per session/pid |
| `src/services/local-planner.ts` / `local-vlm.ts` | `127.0.0.1` ports 18081/18082 defaults | Port collision | Env already partially present; document |
| `src/main/settings.ts` AppData path | `Neo` under appData | Brand folder fixed | Acceptable product identity |
| `scripts/run-dev.js` | String markers (`runAgencyAgent`, buildId) | Dev fails if renamed | Keep markers next to symbols or generate |

## Medium

| Location | Finding | Risk | Fix |
|----------|---------|------|-----|
| `neo-config.ts` | Many numeric defaults (mouse ms, UIA scores, image dim 1280) | Tunable only via env | Document env table |
| `agents/catalog.ts` | Default browser `msedge`, poll 350ms | Wrong default browser | Env `NEO_DEFAULT_BROWSER` exists — ensure used |
| `planner.ts` | Heuristic patterns, drive letters, folder regex | Limited locales | Expand or LLM-assist |
| `screenshot.ts` | Field name `claudeSize` | Confusing legacy name | Rename to `imageSize` |
| `companion.ts` | Sleep 40/16 ms before capture; max refine 2 targets | Magic numbers | Config |
| `hotkey.ts` | Poll 50ms, timeout 1200, failure thresholds | Magic | Config |
| `circle-explain` | min path length / box size from config — OK | — | — |
| `renderer/settings` | Example keys `nvapi-...`, `gsk_...` | Docs only | Keep as examples |

## Low / Acceptable

| Location | Finding | Note |
|----------|---------|------|
| `package.json` productName Neo | Brand | Intentional |
| `assets/*` | Icon paths | Intentional |
| `NOTICE` MIT attributions | Legal | Keep |

## API keys

- **No hardcoded secrets found in src** (keys from env; logging redacts `nvapi-`/`gsk_`/`sk-` in `logging.ts`).
- Risk remains: plain-text `.env` / AppData `.env` (documented in SECURITY.md).

## Paths like D:\ C:\ Downloads

- Planner/tools open **user-supplied or catalog** paths; example strings in prompts (`D:\\Folder`) are documentation in model text, not filesystem hardcodes of user machine.
- Catalog apps resolved via env / `NEO_CATALOG_JSON` pattern in `catalog.ts` (verify when changing).

## Should remove (after confirmation)

| Item | Why |
|------|-----|
| Unused TTS modules if Fish-only permanent | Dead weight |
| `executor.ts` if never re-enabled | Dead |
| `spatial-context.ts` if unused | Dead |
| Stale history UI verify scripts | Misleading |

## Should redesign

| Item | Why |
|------|-----|
| Dual env files (project + AppData) | Caused Cartesia vs Fish conflicts historically |
| Settings `ttsProvider` union vs Fish-only factory | Config lie |
| neo-config `NEO_TTS_PROVIDER` kokoro/sapi vs settings fish | **Conflict between config layers** |
