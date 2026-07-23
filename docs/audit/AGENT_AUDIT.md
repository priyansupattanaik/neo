# AGENT_AUDIT.md

## Architecture (current)

```
processQuery (companion.ts)
  ├─ Agency manager commands (list/activate) — free
  ├─ classifyIntent (intent.ts) — free heuristics
  ├─ planTaskHeuristic (planner.ts) — free
  ├─ Multi-step? → runAgencyAgent (agency/runtime.ts)
  │     tools.ts → UIA/native/input
  │     soft verify + recovery
  │     optional planNext: localPlanner / planReactNext (LLM)
  ├─ Else UIA fast path / OCR / vision (nvidia-nim / local-vlm)
  └─ finishWithSpeech → Cartesia TTS
```

## Components

| Piece | LLM? | Role |
|-------|------|------|
| Intent | No | Route |
| Planner heuristic | No | Bootstrap tool queue |
| Agency runtime | No (default) | Execute + observe + recover |
| planNext | Yes if stuck | Local planner or cloud `planReactNext` |
| Perceive vision | Yes | describe/find/click when UIA weak |
| Consult agents | Yes | Chat persona only |
| ReAct | Shim only | `react.ts` aliases agency |

## Is ReAct needed?

**No as a separate product path.** Multi-step is already **Agency runtime** with the same observe/verify/recover loop. Keeping `react.ts` is for scripts/compat only.

## Chain-of-thought

- Vision models may emit CoT; mitigated by `stripModelReasoning` / persona prompts.  
- Grounded path asks JSON `reasoning` field (internal).  
- Agency runtime does **not** require CoT tokens for tool steps when heuristics work.

## LLM call frequency (per user turn)

| Path | Typical calls |
|------|----------------|
| Simple open notepad (heuristic) | **0** LLM + STT/TTS maybe |
| Multi-step with recovery only | **0** unless stuck → +1 planNext |
| Describe screen | **1** vision (or local VLM) |
| Click with refine | **1–3** vision (ground + refine crops) |
| Circle explain | **0–1** (OCR first, else vision) |
| Consult persona chat | **1** textChat |

## Token / latency waste (estimated)

| Source | Waste | Fix direction |
|--------|-------|---------------|
| Full UIA catalog in prompts (historically) | High | Already reduced for circle |
| Vision when UIA would suffice | High | Keep `NEO_UIA_ONLY_ACTIONS` default true |
| Dual vision backends retries (404 models) | High | Prune dead model IDs |
| Memory FTS inject + history turns | Medium | Budget already capped |
| Optional cloud replan disabled by default | Low | `NEO_REACT_CLOUD_LLM=false` |
| Consult + desktop same processQuery | Low | Clear mode split |

## Deterministic routing opportunity

**Already primary** for intent + planner. Expand heuristics before adding LLM agents.

## Dead / unused agent code

| File | Status |
|------|--------|
| `executor.ts` | Unused by companion |
| `spatial-context.ts` | No imports |
| `react.ts` | Shim only |
| Agency consult prompts | Active only if activated |

## Recommendations

1. Delete or wire executor; drop react shim when scripts updated.  
2. Keep multi-step **LLM-free** unless stuck.  
3. One vision call budget for click path.  
4. Document Agency as runtime vs consult clearly in UI.
