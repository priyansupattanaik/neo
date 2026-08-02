# Agents — one pipeline

```
voice/text
  → intent (heuristic)
  → multi-step?  plan + tools (agency/runtime)
  → else UIA match? act
  → else vision + act
  → Cartesia speak
```

| File | Role |
|------|------|
| `intent.ts` | describe / find / click / task / chat |
| `planner.ts` | multi-step PlanStep[] |
| `tools.ts` | OS actions |
| `agency/runtime.ts` | multi-step loop |
| `agency/catalog.ts` | tiny runtime labels for “list agents” |
| `catalog.ts` | apps/sites from env |

No consult personas. No linear executor. No ReAct product — `react.ts` is a thin alias only.
