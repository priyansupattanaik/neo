/**
 * Windows UI Automation — primary source of truth for find/click.
 *
 * Best practice for accurate desktop agents:
 *  1) Enumerate real accessible controls (name + bounds + runtime id)
 *  2) Rank/match the user query against those names (local, free)
 *  3) Click via InvokePattern when possible (not freehand pixel guessing)
 *  4) Fall back to center-of-bounds mouse only if Invoke fails
 */
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { screen } from "electron";
import { getActiveNativeCore } from "./native-core";

export interface UiaElement {
  id: number;
  name: string;
  type: string;
  automationId: string;
  className: string;
  /** Absolute DIP top-left */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Center absolute DIP */
  cx: number;
  cy: number;
  /** Physical pixels (for re-hit via UIA) */
  physCx: number;
  physCy: number;
  /** Serialized RuntimeId for re-find / invoke */
  runtimeId: string;
  source: "uia" | "ocr";
}

export interface UiaScanResult {
  elements: UiaElement[];
  error?: string;
  ms: number;
}

export interface UiaMatch {
  element: UiaElement;
  score: number;
  reason: string;
}

/**
 * Deep-ish UIA scan of interactive controls (bounded for latency).
 */
export async function scanUiAutomation(opts?: {
  maxElements?: number;
}): Promise<UiaScanResult> {
  const maxElements = opts?.maxElements ?? 180;
  const t0 = Date.now();

  const native = getActiveNativeCore();
  if (native) {
    try {
      const response = await native.request<{ elements: Array<{ runtimeId: string; automationId: string; controlType: string; name: string; className: string; offscreen: boolean; bounds: { x: number; y: number; width: number; height: number } }> }>("scan_uia", { maxElements }, 15000);
      if (!response.success || !response.result) throw new Error(response.structuredError?.message || "native UIA scan failed");
      const elements: UiaElement[] = [];
      for (const row of response.result.elements) {
        const b = row.bounds;
        if (row.offscreen || b.width < 3 || b.height < 3 || b.width > 8000 || b.height > 8000) continue;
        const tl = physToDip(b.x, b.y);
        const br = physToDip(b.x + b.width, b.y + b.height);
        const centerX = b.x + b.width / 2;
        const centerY = b.y + b.height / 2;
        const center = physToDip(centerX, centerY);
        elements.push({ id: elements.length, name: row.name || row.automationId || `(${row.controlType || "control"})`, type: row.controlType || "Unknown", automationId: row.automationId || "", className: row.className || "", x: tl.x, y: tl.y, width: Math.max(1, br.x - tl.x), height: Math.max(1, br.y - tl.y), cx: center.x, cy: center.y, physCx: Math.round(centerX), physCy: Math.round(centerY), runtimeId: row.runtimeId || "", source: "uia" });
      }
      const ms = Date.now() - t0;
      console.log(`[UIA/native] scanned ${elements.length} elements in ${ms}ms`);
      return { elements, ms };
    } catch (error) {
      console.warn("[Neo] Native UIA scan unavailable; using explicit PowerShell compatibility path:", error instanceof Error ? error.message : error);
    }
  }
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$max = ${maxElements}
$bag = New-Object System.Collections.Generic.List[object]
$seen = @{}

function Rid($el) {
  try {
    $ids = $el.GetRuntimeId()
    if ($null -eq $ids) { return '' }
    return ($ids -join '.')
  } catch { return '' }
}

function Add-El($el) {
  if ($bag.Count -ge $max) { return }
  if ($null -eq $el) { return }
  try {
    $c = $el.Current
    if ($c.IsOffscreen) { return }
    $rect = $c.BoundingRectangle
    if ($rect.Width -lt 3 -or $rect.Height -lt 3) { return }
    if ($rect.Width -gt 8000 -or $rect.Height -gt 8000) { return }

    $nm = if ($c.Name) { $c.Name.Trim() } else { '' }
    $aid = if ($c.AutomationId) { $c.AutomationId.Trim() } else { '' }
    $cls = if ($c.ClassName) { $c.ClassName.Trim() } else { '' }
    $ctype = $c.ControlType.ProgrammaticName
    if ($ctype) { $ctype = $ctype -replace 'ControlType\\.','' }

    $interesting = 'Button|MenuItem|ListItem|TreeItem|TabItem|Hyperlink|Edit|ComboBox|CheckBox|RadioButton|SplitButton|ToolBar|Window|Document|DataItem|Text|Image|Custom|Pane|Thumb|HeaderItem|ToolTip'
    if ($ctype -notmatch $interesting -and -not $nm -and -not $aid) { return }
    if (-not $nm -and -not $aid -and $ctype -match '^(Pane|Custom|Thumb)$') { return }

    $rid = Rid $el
    $key = if ($rid) { $rid } else { "$nm|$ctype|$([int]$rect.X)|$([int]$rect.Y)|$([int]$rect.Width)" }
    if ($seen.ContainsKey($key)) { return }
    $seen[$key] = $true

    $bag.Add([pscustomobject]@{
      name = $nm
      type = $ctype
      automationId = $aid
      className = $cls
      x = [int][math]::Round($rect.X)
      y = [int][math]::Round($rect.Y)
      width = [int][math]::Round($rect.Width)
      height = [int][math]::Round($rect.Height)
      cx = [int][math]::Round($rect.X + $rect.Width/2.0)
      cy = [int][math]::Round($rect.Y + $rect.Height/2.0)
      runtimeId = $rid
    }) | Out-Null
  } catch {}
}

function Walk($el, $depth, $maxDepth) {
  if ($bag.Count -ge $max) { return }
  if ($null -eq $el -or $depth -gt $maxDepth) { return }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  try {
    $child = $walker.GetFirstChild($el)
    while ($null -ne $child) {
      Add-El $child
      if ($depth -lt $maxDepth) { Walk $child ($depth + 1) $maxDepth }
      if ($bag.Count -ge $max) { return }
      $child = $walker.GetNextSibling($child)
    }
  } catch {}
}

try {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

  # Top-level windows
  $tops = New-Object System.Collections.Generic.List[object]
  $ch = $walker.GetFirstChild($root)
  while ($null -ne $ch) {
    $tops.Add($ch) | Out-Null
    Add-El $ch
    $ch = $walker.GetNextSibling($ch)
  }

  # Deep-scan taskbar shells first (high value for "icon on taskbar")
  foreach ($w in $tops) {
    if ($bag.Count -ge $max) { break }
    try {
      $cls = $w.Current.ClassName
      if ($cls -match 'Shell_TrayWnd|Shell_SecondaryTrayWnd|Windows.UI.Core.CoreWindow') {
        Walk $w 0 6
      }
    } catch {}
  }

  # Foreground window deep scan
  try {
    $fg = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $fg) {
      $wcond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Window)
      $fw = $fg.FindFirst([System.Windows.Automation.TreeScope]::Ancestors, $wcond)
      if ($null -eq $fw) { $fw = $fg }
      Walk $fw 0 5
    }
  } catch {}

  # Other top-level apps (moderate depth)
  foreach ($w in $tops) {
    if ($bag.Count -ge $max) { break }
    try {
      $cls = $w.Current.ClassName
      if ($cls -match 'Shell_TrayWnd|Shell_SecondaryTrayWnd') { continue }
      Walk $w 0 3
    } catch {}
  }

  $bag | ConvertTo-Json -Compress -Depth 5
} catch {
  (@{ error = $_.Exception.Message }) | ConvertTo-Json -Compress
}
`;

  try {
    const raw = await runPs(script, 15000);
    const ms = Date.now() - t0;
    const list = parseJsonArray(raw);
    if (!list) {
      return {
        elements: [],
        error: raw.slice(0, 160) || "UIA empty",
        ms,
      };
    }

    const elements: UiaElement[] = [];
    let id = 0;
    for (const row of list) {
      const name = String(row.name || "").trim();
      const type = String(row.type || "").trim();
      const automationId = String(row.automationId || "").trim();
      const className = String(row.className || "").trim();
      const px = num(row.x);
      const py = num(row.y);
      const pw = num(row.width);
      const ph = num(row.height);
      const pcx = num(row.cx, px + pw / 2);
      const pcy = num(row.cy, py + ph / 2);
      if (pw < 3 || ph < 3) continue;

      const tl = physToDip(px, py);
      const br = physToDip(px + pw, py + ph);
      const c = physToDip(pcx, pcy);

      elements.push({
        id: id++,
        name: name || automationId || `(${type || "control"})`,
        type: type || "Unknown",
        automationId,
        className,
        x: tl.x,
        y: tl.y,
        width: Math.max(1, br.x - tl.x),
        height: Math.max(1, br.y - tl.y),
        cx: c.x,
        cy: c.y,
        physCx: Math.round(pcx),
        physCy: Math.round(pcy),
        runtimeId: String(row.runtimeId || ""),
        source: "uia",
      });
    }

    console.log(`[UIA] scanned ${elements.length} elements in ${ms}ms`);
    return { elements, ms };
  } catch (err) {
    const ms = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[UIA] scan failed:", msg);
    return { elements: [], error: msg, ms };
  }
}

/**
 * Most accurate click: InvokePattern / Toggle / SelectionItem / Legacy default action.
 * Falls back to SetCursorPos+SendInput at element center.
 */
export async function invokeUiaElement(el: UiaElement): Promise<{
  ok: boolean;
  method: string;
  detail?: string;
}> {
  const native = getActiveNativeCore();
  if (native) {
    try {
      const response = await native.request<{ invoked: boolean; method: string }>("invoke_uia", { target: { automationId: el.automationId || undefined, name: el.name || undefined, controlType: el.type || undefined }, dryRun: false }, 10000);
      if (response.success && response.result?.invoked) return { ok: true, method: response.result.method, detail: "native semantic UIA action" };
      return { ok: false, method: "failed", detail: response.structuredError?.message || "native UIA semantic action failed" };
    } catch (error) {
      console.warn("[Neo] Native UIA invoke unavailable; using explicit PowerShell compatibility path:", error instanceof Error ? error.message : error);
    }
  }
  // Prefer re-find by RuntimeId, then by name+physical center proximity
  const rid = (el.runtimeId || "").replace(/'/g, "''");
  const name = (el.name || "").replace(/'/g, "''");
  const pcx = el.physCx;
  const pcy = el.physCy;

  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

function Try-Invoke($el) {
  if ($null -eq $el) { return $false }
  $patterns = @(
    [System.Windows.Automation.InvokePattern]::Pattern,
    [System.Windows.Automation.TogglePattern]::Pattern,
    [System.Windows.Automation.SelectionItemPattern]::Pattern,
    [System.Windows.Automation.ExpandCollapsePattern]::Pattern
  )
  foreach ($p in $patterns) {
    try {
      $obj = $el.GetCurrentPattern($p)
      if ($null -eq $obj) { continue }
      if ($p -eq [System.Windows.Automation.InvokePattern]::Pattern) { $obj.Invoke(); return 'Invoke' }
      if ($p -eq [System.Windows.Automation.TogglePattern]::Pattern) { $obj.Toggle(); return 'Toggle' }
      if ($p -eq [System.Windows.Automation.SelectionItemPattern]::Pattern) { $obj.Select(); return 'Select' }
      if ($p -eq [System.Windows.Automation.ExpandCollapsePattern]::Pattern) {
        if ($obj.Current.ExpandCollapseState -ne 'Expanded') { $obj.Expand() } else { $obj.Collapse() }
        return 'ExpandCollapse'
      }
    } catch {}
  }
  try {
    $legacy = $el.GetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern)
    if ($null -ne $legacy) { $legacy.DoDefaultAction(); return 'LegacyDefault' }
  } catch {}
  return $null
}

$target = $null
$ridStr = '${rid}'
if ($ridStr -ne '') {
  try {
    $parts = $ridStr.Split('.') | ForEach-Object { [int]$_ }
    # Find by walking and matching runtime id (Find by RuntimeId API is limited across processes)
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $stack = New-Object System.Collections.Generic.Stack[object]
    $stack.Push($root)
    $guard = 0
    while ($stack.Count -gt 0 -and $guard -lt 8000) {
      $guard++
      $el = $stack.Pop()
      try {
        $ids = $el.GetRuntimeId()
        if ($null -ne $ids) {
          $s = ($ids -join '.')
          if ($s -eq $ridStr) { $target = $el; break }
        }
      } catch {}
      try {
        $c = $walker.GetFirstChild($el)
        while ($null -ne $c) { $stack.Push($c); $c = $walker.GetNextSibling($c) }
      } catch {}
    }
  } catch {}
}

if ($null -eq $target) {
  # Proximity + name search from root
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $cond = [System.Windows.Automation.Condition]::TrueCondition
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $best = $null
  $bestDist = 1e12
  $wantName = '${name}'.ToLowerInvariant()
  foreach ($el in $all) {
    try {
      $r = $el.Current.BoundingRectangle
      if ($r.Width -lt 2 -or $r.Height -lt 2) { continue }
      $cx = $r.X + $r.Width/2.0
      $cy = $r.Y + $r.Height/2.0
      $d = [math]::Abs($cx - ${pcx}) + [math]::Abs($cy - ${pcy})
      $nm = if ($el.Current.Name) { $el.Current.Name.ToLowerInvariant() } else { '' }
      if ($wantName -ne '' -and $nm -eq $wantName -and $d -lt 120) { $best = $el; $bestDist = $d; break }
      if ($d -lt 28 -and $d -lt $bestDist) { $best = $el; $bestDist = $d }
    } catch {}
  }
  $target = $best
}

if ($null -eq $target) {
  # Mouse fallback at physical center
  Add-Type @"
using System; using System.Runtime.InteropServices; using System.Threading;
public class ClickFallback {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public int type; public int dx; public int dy; public int mouseData; public int dwFlags; public int time; public IntPtr extra; }
  // simplified path via mouse_event
  [DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int d, int extra);
  public static void Go(int x, int y) {
    SetCursorPos(x,y); Thread.Sleep(40);
    mouse_event(0x0002,0,0,0,0); Thread.Sleep(30); mouse_event(0x0004,0,0,0,0);
  }
}
"@
  [ClickFallback]::Go(${pcx}, ${pcy})
  'method=MouseFallback'
  exit 0
}

$method = Try-Invoke $target
if ($null -eq $method) {
  $r = $target.Current.BoundingRectangle
  $cx = [int][math]::Round($r.X + $r.Width/2.0)
  $cy = [int][math]::Round($r.Y + $r.Height/2.0)
  Add-Type @"
using System.Runtime.InteropServices; using System.Threading;
public class Click2 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(int f, int dx, int dy, int d, int extra);
  public static void Go(int x, int y) {
    SetCursorPos(x,y); Thread.Sleep(40);
    mouse_event(0x0002,0,0,0,0); Thread.Sleep(30); mouse_event(0x0004,0,0,0,0);
  }
}
"@
  [Click2]::Go($cx, $cy)
  'method=MouseAtElement'
} else {
  "method=$method"
}
`;

  try {
    const out = (await runPs(script, 20000)).trim();
    const method = (out.match(/method=(\w+)/) || [])[1] || out || "unknown";
    console.log(`[UIA] invoke "${el.name}" -> ${method}`);
    return { ok: true, method, detail: out };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.warn(`[UIA] invoke failed for "${el.name}":`, detail);
    return { ok: false, method: "failed", detail };
  }
}

/**
 * Rank UIA elements against the user query (local, free, no LLM).
 */
export function matchUiaElement(
  query: string,
  elements: UiaElement[]
): UiaMatch | null {
  if (!elements.length) return null;
  const q = normalize(query);
  const tokens = q
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));

  let displayH = 1080;
  try {
    displayH = Math.max(
      ...screen.getAllDisplays().map((d) => d.bounds.y + d.bounds.height),
      1080
    );
  } catch {
    displayH = Math.max(1080, ...elements.map((e) => e.cy + e.height));
  }

  const wantsTaskbar = /\btaskbar\b|\bsystem tray\b|\bstart menu\b|\bstart button\b/.test(
    q
  );
  const wantsClose = /\bclose\b|\bdismiss\b/.test(q);
  const wantsStart = /\bstart\b/.test(q) && !/\bstart\s*up\b/.test(q);

  let best: UiaMatch | null = null;

  for (const el of elements) {
    const name = normalize(el.name);
    const aid = normalize(el.automationId);
    const type = normalize(el.type);
    const blob = `${name} ${aid} ${type} ${normalize(el.className)}`;

    let score = 0;
    let tokenHits = 0;
    let containment = false;
    const reasons: string[] = [];

    if (name && name.length > 1) {
      if (q.includes(name) && name.length > 2) {
        containment = true;
        score += 50 + Math.min(25, name.length);
        reasons.push("query⊃name");
      }
      if (name.includes(q) && q.length > 3) {
        containment = true;
        score += 40;
        reasons.push("name⊃query");
      }
      // token coverage
      let hits = 0;
      for (const t of tokens) {
        if (name.includes(t) || aid.includes(t)) {
          hits++;
          score += 14;
        }
      }
      tokenHits = hits;
      if (hits) reasons.push(`tokens=${hits}/${tokens.length}`);
      // fuzzy: all significant tokens present
      if (tokens.length >= 1 && tokens.every((t) => blob.includes(t))) {
        score += 20;
        reasons.push("all-tokens");
      }
    }

    if (wantsTaskbar) {
      if (el.cy > displayH * 0.88) {
        score += 28;
        reasons.push("taskbar-band");
      } else {
        score -= 18;
      }
    }

    if (wantsStart) {
      if (
        name === "start" ||
        aid.includes("start") ||
        /start/i.test(el.name)
      ) {
        score += 40;
        reasons.push("start-name");
      }
      if (el.cy > displayH * 0.9 && el.cx < 120) score += 15;
    }

    if (wantsClose) {
      if (name === "close" || /close/i.test(el.name) || aid.includes("close")) {
        score += 45;
        reasons.push("close-name");
      }
      if (type === "button" && el.cy < displayH * 0.12) score += 8;
    }

    if (type === "button" || type === "menuitem" || type === "listitem") {
      score += 5;
    }
    if (type === "window" && el.width * el.height > 400000) score -= 25;
    if (el.width * el.height > 900000) score -= 12;

    // Prefer non-empty human names
    if (name && !name.startsWith("(")) score += 3;

    if (tokens.length >= 2 && !containment && tokenHits < Math.max(2, Math.ceil(tokens.length * 0.5))) continue;
    if (!best || score > best.score) {
      best = { element: el, score, reason: reasons.join(",") || "score" };
    }
  }

  if (!best || best.score < 16) return null;
  return best;
}

export function formatUiaForPrompt(elements: UiaElement[], limit = 80): string {
  const slice = elements.slice(0, limit);
  if (!slice.length) return "UI Automation: (no elements)";
  const lines = slice.map(
    (e) =>
      `  [${e.id}] "${e.name}" type=${e.type} aid="${e.automationId}" centerDIP=(${e.cx},${e.cy})`
  );
  return [
    "REAL UI controls from Windows UI Automation (prefer these; pick element_id):",
    ...lines,
  ].join("\n");
}

/** Merge OCR boxes as synthetic elements for matching. */
export function mergeOcrAsElements(
  base: UiaElement[],
  ocr: Array<{ text: string; cx: number; cy: number; w: number; h: number }>
): UiaElement[] {
  const out = [...base];
  let id = base.length;
  for (const o of ocr) {
    const text = (o.text || "").trim();
    if (text.length < 2) continue;
    out.push({
      id: id++,
      name: text,
      type: "OcrText",
      automationId: "",
      className: "",
      x: Math.round(o.cx - o.w / 2),
      y: Math.round(o.cy - o.h / 2),
      width: o.w,
      height: o.h,
      cx: Math.round(o.cx),
      cy: Math.round(o.cy),
      physCx: Math.round(o.cx), // caller should pass DIP already for OCR path we convert
      physCy: Math.round(o.cy),
      runtimeId: "",
      source: "ocr",
    });
  }
  return out;
}

const STOP = new Set([
  "the", "a", "an", "on", "in", "at", "to", "for", "of", "and", "or", "please",
  "click", "press", "open", "show", "me", "my", "icon", "button", "window",
  "app", "application", "where", "is", "find", "go", "the", "that", "this",
]);

function normalize(s: string): string {
  return (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function num(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) {
    return Number(v);
  }
  return fallback;
}

function physToDip(px: number, py: number): { x: number; y: number } {
  try {
    const d = screen.screenToDipPoint({ x: px, y: py });
    return { x: Math.round(d.x), y: Math.round(d.y) };
  } catch {
    const disp = screen.getDisplayNearestPoint({ x: px, y: py });
    const sf = disp.scaleFactor || 1;
    return { x: Math.round(px / sf), y: Math.round(py / sf) };
  }
}

function parseJsonArray(raw: string): Array<Record<string, unknown>> | null {
  const text = (raw || "").trim();
  if (!text) return null;
  try {
    const p = JSON.parse(text);
    if (Array.isArray(p)) return p as Array<Record<string, unknown>>;
    if (p && typeof p === "object") {
      const o = p as Record<string, unknown>;
      if (typeof o.error === "string") return null;
      if (Array.isArray(o.elements)) return o.elements as Array<Record<string, unknown>>;
      if (o.name !== undefined) return [o];
    }
  } catch {
    const i = text.indexOf("[");
    if (i >= 0) {
      try {
        return JSON.parse(text.slice(i)) as Array<Record<string, unknown>>;
      } catch {
        return null;
      }
    }
  }
  return null;
}

function runPs(script: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const tmp = path.join(
      os.tmpdir(),
      `neo-uia-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.ps1`
    );
    // UTF-8 BOM — Windows PowerShell 5.x defaults to system ANSI for -File
    fs.writeFileSync(tmp, "\uFEFF" + script, "utf8");
    execFile(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tmp],
      {
        timeout: timeoutMs,
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 12 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* ignore */
        }
        if (err) {
          reject(
            new Error(
              (err.message || "powershell failed") +
                (stderr ? ` | ${String(stderr).slice(0, 240)}` : "")
            )
          );
        } else resolve(String(stdout || ""));
      }
    );
  });
}
