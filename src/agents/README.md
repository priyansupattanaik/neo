# Agents in Neo — what each file does

Neo is a **Windows screen companion**, not a free-form multi-agent coding IDE.  
Agents here are **pipeline stages** (runtime) or **advice personas** (consult).

## Runtime path (controls the desktop)

| File | Job |
|------|-----|
| `intent.ts` | Free router: describe / find / click / task / chat |
| `planner.ts` | Turns multi-step speech into ordered tools (open, click, type…) |
| `tools.ts` | **OS tools** — open_path, click_uia, type_text, hotkey, observe… |
| `agency/runtime.ts` | **Multi-step executor** (replaces ReAct): plan → act → observe → verify → recover |
| `agency/manager.ts` | List / activate / deactivate agents (chat commands) |
| `agency/catalog.ts` | Roster: Neo runtime crew + curated consult personas |
| `executor.ts` | Legacy linear plan runner (rarely used) |
| `crew.ts` | Role definitions & stage labels |
| `catalog.ts` | App/site catalog from env (what “open Chrome” maps to) |
| `spatial-context.ts` | Spatial helpers for pointing |
| `react.ts` | **Shim only** — re-exports Agency runtime for old scripts |

Orchestrator entry: **`src/main/companion.ts`** (`processQuery`).

### Multi-step flow

```
User: "Open D: and folder Migration"
  → Intent = task
  → PlanAgent → tool queue
  → Agency runtime:
       Orchestrator focuses specialists
       Act runs open_path / click_uia
       Perceive observes UIA after each step
       Recover if soft-fail
  → Speak (Cartesia TTS only)
```

## Consult path (advice only — no mouse)

From [agency-agents](https://github.com/msitarzewski/agency-agents) (MIT), **curated** subset only.

Chat: `list agents` · `activate Voice AI` · `deactivate agent`

These use LLM system prompts. They **cannot** click or open apps.

## What agents do *not* do

- Marketing / Salesforce / game personas from the full Agency repo are **not** installed  
- Consult agents never call `tools.ts`  
- TTS is **Cartesia only** — no alternate speech providers  

## Related folders

| Path | Role |
|------|------|
| `src/main/` | Electron main, UIA, audio, pointer, companion |
| `src/services/tts/` | **Cartesia** only (`cartesia.ts`, `interface.ts`, `text-cleanup.ts`) |
| `src/services/transcription/` | STT providers |
| `native/Neo.WinCore/` | .NET helper: UIA, mic, memory SQLite |
