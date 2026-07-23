/** Native key-state monitor for circle-explain. */
import { neoConfig } from "../config/neo-config";
import { getActiveNativeCore } from "./native-core";

let voiceBusy = false;
export function setVoiceBusy(busy: boolean): void { voiceBusy = busy; }
export function isVoiceBusy(): boolean { return voiceBusy; }

export class KeyMonitor {
  private timer: NodeJS.Timeout | null = null;
  private modifierDown = false;
  private solo = false;
  private started = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    const cfg = neoConfig().circleExplain;
    const vk = cfg.modifierVk;
    const poll = Math.max(15, cfg.pollMs);
    const block = cfg.blockVks.length ? cfg.blockVks : defaultBlockVks(vk);
    let polling = false;
    this.timer = setInterval(() => {
      if (polling) return;
      const native = getActiveNativeCore();
      if (!native) return;
      polling = true;
      void native.request<{ states: Array<{ key: number; down: boolean }> }>("get_key_state", { keys: [vk, ...block] }, 1000)
        .then(response => {
          if (!response.success || !response.result) return;
          const states = new Map(response.result.states.map(state => [state.key, state.down]));
          this.modifierDown = states.get(vk) === true;
          this.solo = this.modifierDown && !block.some(key => states.get(key) === true);
        })
        .catch(() => { this.modifierDown = false; this.solo = false; })
        .finally(() => { polling = false; });
    }, poll);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.started = false;
    this.modifierDown = false;
    this.solo = false;
  }

  isModifierDown(): boolean { return this.modifierDown; }
  isCircleArmed(): boolean {
    if (voiceBusy) return false;
    return neoConfig().circleExplain.requireSolo ? this.solo : this.modifierDown;
  }
}

function defaultBlockVks(circleVk: number): number[] {
  const CTRL = 0x11,
    SHIFT = 0x10,
    ALT = 0x12,
    WIN = 0x5b,
    RWIN = 0x5c;
  // Always block PTT/dictation modifiers so voice chords never arm circle.
  const all = [CTRL, SHIFT, ALT, WIN, RWIN];
  if (circleVk === CTRL) return [SHIFT, ALT, WIN, RWIN];
  if (circleVk === ALT) return [CTRL, SHIFT, WIN, RWIN];
  if (circleVk === SHIFT) return [CTRL, ALT, WIN, RWIN];
  // ScrollLock / Pause / CapsLock / etc.: block all common modifiers
  return all.filter((value) => value !== circleVk);
}

export const keyMonitor = new KeyMonitor();