/**
 * Free keyboard injection via shared NeoWin32 + clipboard paste.
 */
import { clipboard } from "electron";
import { pressChordVks, tapVk } from "./win32";

/** Type text into the focused control (clipboard paste — most reliable). */
export async function typeText(text: string): Promise<void> {
  if (!text) return;
  await pasteText(text);
}

export async function pasteText(text: string): Promise<void> {
  const prev = safeReadClipboard();
  try {
    clipboard.writeText(text);
    await sleep(40);
    await pressChordVks([0x11, 0x56]); // Ctrl+V
    await sleep(60);
  } finally {
    setTimeout(() => {
      try {
        if (prev != null) clipboard.writeText(prev);
      } catch {
        /* ignore */
      }
    }, 400);
  }
}

export async function replaceFieldText(text: string): Promise<void> {
  await pressChordVks([0x11, 0x41]); // Ctrl+A
  await sleep(40);
  await pasteText(text);
}

export async function pressEnter(): Promise<void> {
  await tapVk(0x0d);
}

export async function pressEscape(): Promise<void> {
  await tapVk(0x1b);
}

export async function pressVk(vk: number): Promise<void> {
  await tapVk(vk);
}

export async function typeChar(ch: string): Promise<void> {
  if (!ch) return;
  if (ch === "/") {
    await tapVk(0xbf); // VK_OEM_2
    return;
  }
  await pasteText(ch);
}

export async function focusAddressBar(): Promise<void> {
  await pressChordVks([0x11, 0x4c]); // Ctrl+L
}

function safeReadClipboard(): string | null {
  try {
    return clipboard.readText();
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
