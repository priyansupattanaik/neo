# CURSOR_AUDIT.md

## How movement works

1. Target resolved (UIA element center DIP or vision→display DIP).  
2. `flyPointerTo` / `clickAt` (`pointer.ts`) → `smoothMoveMouse` (`input-control.ts`).  
3. Native path via Neo.WinCore `MovePath` / `SetCursorPos` (`win32` / native Windows).  
4. **Companion buddy** window follows OS cursor on interval (`index.ts` `startCursorBuddy`, ~`NEO_CURSOR_FOLLOW_MS` default 16).  

Overlay **fly triangle animation disabled** for dual-cursor fix; only buddy mark + OS cursor.

## Clicks

- Prefer **UIA Invoke** (`invokeUiaElement`) when element from UIA.  
- Else mouse click after flight if `autoClickEnabled` and intent wants click.  
- Dry-run skips input (`NEO_AGENT_DRY_RUN`).  

## UIA

- `uia.ts` native scan preferred; PowerShell path fallback in code.  
- Match scoring `matchUiaElement`; thresholds in `neo-config` uia.*.  
- Tools poll for elements (`tools.pollForUia`).

## OCR

- `ocr.ts` for sparse labels / circle / screen questions.  
- Merged as synthetic elements sometimes (`mergeOcrAsElements`).

## Target verification

- Soft postconditions in `agency/runtime.ts` `verifyToolPostcondition`.  
- Optional vision `verifyTarget` refine path in companion (when UIA-only false).  
- `verification-state.ts` snapshots for settings UI.

## Multi-monitor / DPI

- Screenshots per display; bounds DIP.  
- Overlay windows per display.  
- Buddy clamps to workArea.  
- Physical vs DIP conversion in input-control / uia.  

## Stuck states / conflicts

| Issue | Mechanism |
|-------|-----------|
| Buddy destroyed | Recreate after fail count |
| Overlay residual pointer | `clearOverlayPointer` |
| Dual triangle | Fly no longer paints overlay triangle |
| Circle + buddy | Circle does not fly to center |

## Lifecycle

- Buddy starts if `cursorBuddyEnabled`  
- Overlay always for status/trail  
- Click-through windows (`setIgnoreMouseEvents`)
