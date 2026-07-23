# PERFORMANCE_AUDIT.md

## Critical

| Issue | Evidence | Impact |
|-------|----------|--------|
| Native hotkey poll can timeout under load | `hotkey.ts` poll + WinCore single pipe | PTT flaky; starves other native cmds |
| Vision model retry storms | `nvidia-nim` multi-model fallback | Seconds wasted on 404 models |
| Full multi-display capture when one region needed | circle/explain sometimes captures all then crops | CPU/GPU + encode cost |

## High

| Issue | Evidence | Impact |
|-------|----------|--------|
| Cursor buddy 16ms setBounds | `index.ts` interval | Continuous main-process work |
| Circle key monitor + brush poll ~16–20ms | `key-monitor`, `circle-explain` | Always-on when feature on |
| Agency final + per-step UIA observe | `runtime.ts` | Extra scans |
| Fish sequential sentence synthesis | `fish-audio.ts` split stream | Multiple network RTTs |
| Memory FTS + context on every query | companion processQuery | +latency even with 180ms cap |

## Medium

| Issue | Evidence |
|-------|----------|
| Kokoro worker lifecycle on boot | `index.ts` import stopKokoroWorker |
| Large chat HTML single file | rerender whole DOM messages |
| `broadcastStage` to all windows | companion |
| Refine up to 2 crops sequential AI | companion refine |

## Low

| Issue | Evidence |
|-------|----------|
| Logging still present on errors | expected |
| Duplicate env load paths | settings |

## Duplicate listeners / IPC

- Multiple windows subscribe to same stage/trail channels (by design).  
- Compatibility + native hotkey historically dual — currently native OR toggle after failure.  

## Memory leak risks

- Temp files mostly unlinked  
- Fish play timeout listeners removed  
- Long-lived intervals (buddy, circle) if not cleared on quit — `will-quit` handlers exist for workers  

## Ranking summary

1. **Critical:** native pipe contention  
2. **Critical:** vision dead-model retries  
3. **High:** always-on polling  
4. **High:** multi-monitor capture for small crops  
5. **Medium:** unused worker start  
