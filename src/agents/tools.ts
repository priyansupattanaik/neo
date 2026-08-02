/**
 * Desktop tools — single OS action stack for ReAct and linear executor.
 * Each tool is one atomic action with a string result for the agent loop.
 */
import { shell } from "electron";
import { spawn } from "child_process";
import type { PlanStep } from "./planner";
import {
  defaultBrowser,
  resolveApp,
  timing,
} from "./catalog";
import {
  invokeUiaElement,
  matchUiaElement,
  scanUiAutomation,
  UiaElement,
} from "../main/uia";
import { flyToUiaCenter } from "../main/pointer";
import { focusWindow } from "../main/window-focus";
import {
  focusAddressBar,
  pressEnter,
  replaceFieldText,
  typeChar,
  typeText,
} from "../main/keyboard";
import { logCrewAgent } from "./crew";
import { getActiveNativeCore } from "../main/native-core";
import { neoConfig } from "../config/neo-config";
import { waitForStep } from "../main/step-gate";
import { updateVerificationState } from "../main/verification-state";
import { pressChordVks } from "../main/win32";

export type ToolName =
  | "open_path"
  | "open_app"
  | "open_url"
  | "focus_window"
  | "click_uia"
  | "type_text"
  | "hotkey"
  | "wait"
  | "observe"
  | "done";

export interface ToolCall {
  tool: ToolName;
  /** Human label for UI / logs */
  label: string;
  args?: Record<string, unknown>;
}

export interface ToolResult {
  ok: boolean;
  detail: string;
  /** Optional structured data for verify */
  data?: Record<string, unknown>;
}

export interface AgentContext {
  autoClick: boolean;
  lastFocus: {
    processName?: string;
    titleHints?: string[];
  };
}

export function createAgentContext(autoClick: boolean): AgentContext {
  return { autoClick, lastFocus: {} };
}

export async function executeTool(
  call: ToolCall,
  ctx: AgentContext
): Promise<ToolResult> {
  const args = call.args || {};
  const reactConfig = neoConfig().react;
  const dryRun = reactConfig.dryRun;
  logCrewAgent("Tool", `${call.tool} — ${call.label}`);
const mutating = call.tool === "open_path" || call.tool === "open_app" || call.tool === "open_url" || call.tool === "focus_window" || call.tool === "click_uia" || call.tool === "type_text" || call.tool === "hotkey";
  if (!dryRun && reactConfig.stepThrough && mutating && call.tool !== "click_uia") {
    const allowed = await waitForStep(call.label);
    if (!allowed) return { ok: false, detail: `cancelled before ${call.tool}`, data: { cancelled: true } };
  }
  try {
    switch (call.tool) {
      case "open_path": {
        const pathArg = String(args.path || "").trim();
        if (!pathArg) return { ok: false, detail: "open_path: missing path" };
        if (dryRun) return dryRunResult(call, { path: pathArg, processName: "explorer" });
        ctx.lastFocus = {
          processName: "explorer",
          titleHints: ["file explorer", "explorer", pathArg.slice(0, 12)],
        };
        await openExplorerPath(pathArg);
        await sleep(400);
        await focusWindow({
          processName: "explorer",
          titleHints: ctx.lastFocus.titleHints,
          timeoutMs: 4000,
        });
        return { ok: true, detail: `opened path ${pathArg}`, data: { path: pathArg, processName: "explorer" } };
      }

      case "open_app": {
        let appId = String(args.app || args.target || "").trim();
        // Guard against planner garbage ("Open", "and", empty)
        if (
          !appId ||
          /^(open|launch|start|and|the|a|an|app|application)$/i.test(appId)
        ) {
          const browser = defaultBrowser();
          appId = browser.id;
          logCrewAgent(
            "Tool",
            `open_app: invalid target → default browser ${browser.id}`
          );
        }
        if (dryRun) return dryRunResult(call, { app: appId });
        const app = resolveApp(appId) || resolveApp(String(args.name || ""));
        if (!app) {
          // bare command — only allow safe executable-like tokens
          const cmd = appId.split(/\s+/)[0];
          if (!cmd || !/^[\w.-]+$/.test(cmd) || cmd.length < 2) {
            const browser = defaultBrowser();
            await openViaStart(browser.cmd);
            ctx.lastFocus = {
              processName: browser.process,
              titleHints: browser.titleHints,
            };
            return {
              ok: true,
              detail: `unknown “${appId}” → opened ${browser.id}`,
            };
          }
          await openViaStart(cmd);
          ctx.lastFocus = { processName: cmd, titleHints: [cmd] };
          return { ok: true, detail: `started ${cmd}`, data: { app: cmd, processName: cmd } };
        }
        await openViaStart(app.cmd);
        ctx.lastFocus = {
          processName: app.process,
          titleHints: app.titleHints,
        };
        await sleep(300);
        return { ok: true, detail: `started ${app.id}`, data: { app: app.id, processName: app.process } };
      }

      case "open_url": {
        const url = String(args.url || "").trim();
        if (!url) return { ok: false, detail: "open_url: missing url" };
        if (!/^https?:\/\//i.test(url)) {
          return { ok: false, detail: `open_url: not a URL: ${url}` };
        }
        if (dryRun) return dryRunResult(call, { url });
        const preferred =
          resolveApp(String(args.app || args.browser || "")) ||
          defaultBrowser();
        ctx.lastFocus = {
          processName: preferred.process,
          titleHints: preferred.titleHints,
        };
        // Prefer OS default handler (most reliable on Windows)
        try {
          await shell.openExternal(url);
          logCrewAgent("Tool", `openExternal ${url}`);
        } catch {
          try {
            await openViaStart(preferred.cmd, url);
            logCrewAgent("Tool", `openViaStart ${preferred.cmd} ${url}`);
          } catch (err2) {
            return {
              ok: false,
              detail: `failed to open URL: ${
                err2 instanceof Error ? err2.message : String(err2)
              }`,
            };
          }
        }
        await sleep(600);
        // Best-effort focus browser after launch
        try {
          await focusWindow({
            processName: preferred.process,
            titleHints: preferred.titleHints,
            timeoutMs: 5000,
          });
        } catch {
          /* non-fatal */
        }
        return {
          ok: true,
          detail: `opened ${url}`,
          data: { url, processName: preferred.process },
        };
      }

      case "focus_window": {
        const processName = String(
          args.process || ctx.lastFocus.processName || ""
        ).trim();
        const titleHints = (args.titleHints as string[]) ||
          ctx.lastFocus.titleHints ||
          [];
        if (dryRun) return dryRunResult(call, { processName, titleHints });
        const r = await focusWindow({
          processName: processName || undefined,
          titleHints,
          timeoutMs: Number(args.timeoutMs) || 4000,
        });
        if (r.ok) {
          ctx.lastFocus = {
            processName: processName || ctx.lastFocus.processName,
            titleHints,
          };
        }
        return { ok: r.ok, detail: r.detail, data: { processName, titleHints } };
      }

      case "click_uia": {
        const query = String(args.query || args.target || call.label).trim();
        if (!query) return { ok: false, detail: "click_uia: empty query" };
        await ensureFocus(ctx, 2500);
        const el = await pollForUia(query, Number(args.timeoutMs) || 7000);
        if (!el) {
          return { ok: false, detail: `no UI match for “${query}”` };
        }
        if (dryRun) return dryRunResult(call, { name: el.name, cx: el.cx, cy: el.cy, physCx: el.physCx, physCy: el.physCy, method: "dry-run", targetSignature: `${el.source}:${el.automationId || el.name}:${el.type}` });
        if (reactConfig.stepThrough && !await waitForStep(`${call.label} [${el.source}:${el.automationId || el.name}:${el.type}]`)) return { ok: false, detail: "cancelled before click_uia", data: { cancelled: true } };
        const beforeHash = observationSignature(await observeQuick());
        const doClick = ctx.autoClick && args.click !== false;
        // Always fly the real cursor to the control (physical UIA center when known)
        try {
          await flyToUiaCenter(el, {
            label: el.name || query,
            click: false, // move first; activate via UIA or mouse second
          });
        } catch (err) {
          logCrewAgent(
            "Tool",
            `fly failed: ${err instanceof Error ? err.message : err}`
          );
        }
        if (doClick && el.source === "uia") {
          const inv = await invokeUiaElement(el);
          if (inv.ok) {
            return {
              ok: true,
              detail: `pointed + activated “${el.name}” via ${inv.method}`,
              data: { name: el.name, cx: el.cx, cy: el.cy, physCx: el.physCx, physCy: el.physCy, beforeHash, method: inv.method },
            };
          }
        }
        if (doClick) {
          await flyToUiaCenter(el, { label: el.name || query, click: true });
        }
        return {
          ok: true,
          detail: doClick
            ? `clicked “${el.name || query}”`
            : `pointed at “${el.name || query}”`,
          data: { name: el.name, cx: el.cx, cy: el.cy, physCx: el.physCx, physCy: el.physCy, beforeHash, method: doClick ? "mouse" : "point" },
        };
      }

      case "type_text": {
        const text = String(args.text || "").trim();
        if (!text) return { ok: false, detail: "type_text: empty" };
        if (dryRun) return dryRunResult(call, { text });
        await ensureFocus(ctx, 3000);
        const beforeHash = observationSignature(await observeQuick());
        // Prefer search/edit field; always move cursor so multi-step is visible
        const search = await findSearchEdit(1500);
        if (search) {
          try {
            await flyToUiaCenter(search, {
              label: search.name || "field",
              click: false,
            });
          } catch {
            /* non-fatal */
          }
          if (search.source === "uia") {
            const inv = await invokeUiaElement(search);
            if (!inv.ok) {
              await flyToUiaCenter(search, { click: true });
            }
          } else {
            await flyToUiaCenter(search, { click: true });
          }
          await sleep(100);
        } else {
          // No search box — still show motion into the focused document/edit
          try {
            const scan = await scanUiAutomation({ maxElements: 80 });
            const edit =
              scan.elements.find((e) => /edit|document/i.test(e.type)) ||
              scan.elements.find((e) => e.type === "Window");
            if (edit) await flyToUiaCenter(edit, { click: true });
          } catch {
            /* non-fatal */
          }
        }
        await replaceFieldText(text);
        if (args.submit) {
          await sleep(timing().typeSettleMs);
          await pressEnter();
          return { ok: true, detail: `typed+enter “${text}”`, data: { text, submitted: true, beforeHash } };
        }
        return { ok: true, detail: `typed “${text}”`, data: { text, submitted: false, beforeHash } };
      }

      case "hotkey": {
        const key = String(args.key || "").trim().toLowerCase();
        if (dryRun) return dryRunResult(call, { key });
        await ensureFocus(ctx, 2500);
        const beforeHash = observationSignature(await observeQuick());
        if (key === "/" || key === "slash") {
          await typeChar("/");
          return { ok: true, detail: "pressed /", data: { key, beforeHash } };
        }
        if (key === "enter" || key === "return") {
          await pressEnter();
          return { ok: true, detail: "Enter", data: { key, beforeHash } };
        }
        if (key === "tab") {
          await pressChordVks([0x09]);
          return { ok: true, detail: "Tab", data: { key, beforeHash } };
        }
        if (key === "escape" || key === "esc") {
          await pressChordVks([0x1b]);
          return { ok: true, detail: "Escape", data: { key, beforeHash } };
        }
        if (key === "ctrl+l" || key === "address") {
          await focusAddressBar();
          return { ok: true, detail: "Ctrl+L", data: { key, beforeHash } };
        }
        if (key === "ctrl+a") {
          await pressChordVks([0x11, 0x41]); // Ctrl+A
          return { ok: true, detail: "Ctrl+A", data: { key, beforeHash } };
        }
        await typeText(key);
        return { ok: true, detail: `hotkey ${key}`, data: { key, beforeHash } };
      }

      case "wait": {
        const ms = Math.min(15000, Math.max(50, Number(args.ms) || 400));
        await sleep(ms);
        return { ok: true, detail: `waited ${ms}ms` };
      }

      case "observe": {
        const obs = await observeQuick();
        return {
          ok: true,
          detail: `observed ${obs.elementCount} controls, titles: ${obs.windowTitles.slice(0, 4).join(" | ") || "(none)"}`,
          data: obs as unknown as Record<string, unknown>,
        };
      }

      case "done": {
        return {
          ok: true,
          detail: String(args.summary || call.label || "done"),
          data: { done: true },
        };
      }

      default:
        return { ok: false, detail: `unknown tool ${(call as ToolCall).tool}` };
    }
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

function dryRunResult(call: ToolCall, data: Record<string, unknown>): ToolResult {
  return {
    ok: true,
    detail: `dry-run: resolved ${call.tool} without sending input`,
    data: { ...data, dryRun: true },
  };
}
export interface QuickObservation {
  elementCount: number;
  windowTitles: string[];
  topNames: string[];
  foreground?: { hwnd: string; processName: string; title: string; visible: boolean };
  cursor?: { x: number; y: number };
  ms: number;
}

export async function observeQuick(): Promise<QuickObservation> {
  const t0 = Date.now();
  try {
    const native = getActiveNativeCore();
    const [scan, foregroundResponse, cursorResponse] = await Promise.all([
      scanUiAutomation({ maxElements: 80 }),
      native ? native.request<{ hwnd: string; processName: string; title: string; visible: boolean }>("get_foreground_window", {}, 1500).catch(() => null) : Promise.resolve(null),
      native ? native.request<{ x: number; y: number }>("get_cursor_position", {}, 1500).catch(() => null) : Promise.resolve(null),
    ]);
    const windows = scan.elements.filter((element) => element.type === "Window" && element.name).map((element) => element.name);
    const names = scan.elements.filter((element) => element.name && !element.name.startsWith("(")).map((element) => element.name).slice(0, 24);
    return { elementCount: scan.elements.length, windowTitles: [...new Set(windows)].slice(0, 8), topNames: names, foreground: foregroundResponse?.success ? foregroundResponse.result : undefined, cursor: cursorResponse?.success ? cursorResponse.result : undefined, ms: Date.now() - t0 };
  } catch {
    return { elementCount: 0, windowTitles: [], topNames: [], ms: Date.now() - t0 };
  }
}

export function observationSignature(observation: QuickObservation): string {
  return JSON.stringify({ foreground: observation.foreground?.hwnd || "", title: observation.foreground?.title || "", names: [...new Set(observation.topNames.map((name) => name.toLowerCase()))].sort() });
}

async function ensureFocus(ctx: AgentContext, timeoutMs: number): Promise<void> {
  if (!ctx.lastFocus.processName && !ctx.lastFocus.titleHints?.length) return;
  const r = await focusWindow({
    processName: ctx.lastFocus.processName,
    titleHints: ctx.lastFocus.titleHints,
    timeoutMs,
  });
  logCrewAgent("Tool", `focus: ${r.detail}`);
  await sleep(120);
}

async function pollForUia(
  query: string,
  timeoutMs: number
): Promise<UiaElement | null> {
  const t = timing();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const scan = await scanUiAutomation({ maxElements: 160 });
    const match = matchUiaElement(query, scan.elements);
    if (match && match.score >= 12) {
      updateVerificationState({ targetSignature: `${match.element.source}:${match.element.automationId || match.element.name}:${match.element.type}`, targetScore: match.score, plannedPostcondition: "observable UI state must change" });
      return match.element;
    }
    await sleep(t.pollIntervalMs);
  }
  return null;
}

async function findSearchEdit(timeoutMs: number): Promise<UiaElement | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const scan = await scanUiAutomation({ maxElements: 100 });
    const edits = scan.elements.filter((e) => {
      const name = (e.name || "").toLowerCase();
      const type = (e.type || "").toLowerCase();
      const isEdit =
        type === "edit" || type === "combobox" || type === "document";
      if (!isEdit) return false;
      return /search/i.test(name) || /search/i.test(e.automationId);
    });
    edits.sort((a, b) => a.cy - b.cy);
    if (edits[0]) return edits[0];
    await sleep(200);
  }
  return null;
}

export async function openExplorerPath(pathArg: string): Promise<void> {
  const native = getActiveNativeCore();
  if (!native) {
    await openViaStart("explorer.exe", pathArg);
    return;
  }

  const explorerIds = async (): Promise<Set<string>> => {
    const response = await native.request<{ windows: Array<{ hwnd: string; processName: string; title: string }> }>("list_windows", {}, 3000);
    if (!response.success || !response.result) throw new Error(response.structuredError?.message || "Could not inspect Explorer windows");
    return new Set(response.result.windows.filter(window => /explorer/i.test(window.processName) && !/^Program Manager$/i.test(window.title)).map(window => window.hwnd));
  };
  const before = await explorerIds();
  await openViaStart("explorer.exe");
  let ownedHwnd = "";
  const waitForOwnedWindow = async (timeoutMs: number): Promise<string> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const current = await explorerIds();
      const found = [...current].find(hwnd => !before.has(hwnd));
      if (found) return found;
      await sleep(100);
    }
    return "";
  };
  ownedHwnd = await waitForOwnedWindow(1500);
  if (!ownedHwnd) {
    await focusWindow({ processName: "explorer", titleHints: ["file explorer"], timeoutMs: 3000 });
    await pressChordVks([0x11, 0x4e]); // Ctrl+N creates an owned Explorer window.
    ownedHwnd = await waitForOwnedWindow(3000);
  }
  if (!ownedHwnd) throw new Error("Explorer did not create a new window");
  const focused = await native.request<{ focused: boolean }>("focus_window", { hwnd: ownedHwnd, timeoutMs: 3000 }, 5000);
  if (!focused.success || !focused.result?.focused) throw new Error("Could not focus the new Explorer window");
  await focusAddressBar();
  await replaceFieldText(pathArg);
  await pressEnter();
  await sleep(500);
}

function openViaStart(cmd: string, arg?: string, prefixArgs: string[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    // Never pass agent-controlled values through cmd.exe: direct argv keeps
    // shell metacharacters inert while still supporting paths with spaces.
    const child = spawn(cmd, [...prefixArgs, ...(arg ? [arg] : [])], {
      detached: true,
      windowsHide: true,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isFsPath(arg: string): boolean {
  return /^[a-z]:\\/i.test(arg) || /^shell:/i.test(arg) || /^\\\\/.test(arg);
}

/** Convert heuristic PlanStep[] into ToolCall[] (shared by ReAct + linear executor). */
export function planStepsToTools(steps: PlanStep[]): ToolCall[] {
  const out: ToolCall[] = [];
  for (const s of steps) {
    if (s.op === "wait_for") {
      out.push({
        tool: "wait",
        label: s.label || "Wait",
        args: {
          ms: s.waitKind === "window" ? 500 : 300,
        },
      });
      if (s.waitKind === "window" && (s.processName || s.titleHints?.length)) {
        out.push({
          tool: "focus_window",
          label: `Focus ${s.processName || s.target || "window"}`,
          args: {
            process: s.processName,
            titleHints: s.titleHints,
            timeoutMs: 4000,
          },
        });
      }
      continue;
    }

    if (s.op === "open") {
      if (s.arg && isFsPath(s.arg)) {
        out.push({
          tool: "open_path",
          label: s.label || `Open ${s.arg}`,
          args: { path: s.arg },
        });
      } else if (s.arg && /^https?:\/\//i.test(s.arg)) {
        out.push({
          tool: "open_url",
          label: s.label || `Open URL`,
          args: {
            url: s.arg,
            app: s.target || s.processName || undefined,
          },
        });
      } else {
        out.push({
          tool: "open_app",
          label: s.label || `Open ${s.target}`,
          args: { app: s.target || s.arg || "" },
        });
      }
      continue;
    }

    if (s.op === "click" || s.op === "find") {
      out.push({
        tool: "click_uia",
        label: s.label || `Click ${s.target}`,
        args: {
          query: s.target || s.label,
          click: s.op === "click",
        },
      });
      continue;
    }

    if (s.op === "type") {
      out.push({
        tool: "type_text",
        label: s.label || "Type",
        args: { text: s.arg || s.target, submit: !!s.submit },
      });
      continue;
    }

    if (s.op === "hotkey") {
      out.push({
        tool: "hotkey",
        label: s.label || `Hotkey ${s.arg}`,
        args: { key: s.arg || s.target },
      });
    }
  }
  return out;
}
