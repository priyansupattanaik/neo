# UI_AUDIT.md

## Surfaces

| Window | File | Purpose |
|--------|------|---------|
| Chat | `renderer/chat/index.html` | Messages, mic, TTS toggle, pin, stages |
| Overlay | `renderer/overlay/index.html` | Status chip, circle trail, (pointer hidden path) |
| Companion cursor | `renderer/companion-cursor/index.html` | Neo triangle buddy |
| Settings | `renderer/settings/index.html` | Local engines readiness, diagnostics hooks |

## Design system (chat)

- CSS variables: light blue palette (`--bg-primary #f0f7ff`, accent `#3b82f6`)  
- Glass-ish panels, 8–20px radii  
- Frameless custom titlebar  
- **No dark mode toggle** in chat CSS  

## History

- Conversation list UI **removed** from chat  
- IPC `conversation:*` still exists for potential future / scripts  
- Backend memory still records turns  

## Recording UX

- Status bar + stage labels via `companion:stage`  
- Level meter / wave canvas in chat  
- Hotkey + mic button  

## Notifications

- No OS notification center integration found  
- In-app status stages only  

## Accessibility

| Item | Status |
|------|--------|
| Keyboard send | Enter |
| Aria on some buttons | Partial (history removed) |
| Contrast | Light theme — generally OK; tertiary text low contrast |
| Screen reader | Limited (custom window) |
| Focus management | Input autofocus |

## Consistency issues

- Settings page style ≠ chat light glass  
- TTS label "FISH" after last change vs product "Neo voice"  
- Settings still document NVIDIA/Groq keys; TTS factory Fish-only  

## Apple-inspired improvements (recommendation)

- Dark/light semantic tokens  
- Reduce chrome; larger hit targets 44px  
- Subtle motion on stage transitions  

## Windows-native improvements

- Optional native titlebar mode  
- Fluent acrylic vs custom glass  
- System accent color sync  
