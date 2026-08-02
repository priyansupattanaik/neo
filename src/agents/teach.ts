/**
 * Local teach/learn lessons — no vision, no cloud required.
 * "How do I use VS Code" must not go through find/UIA (that path fails).
 */

export function isTeachRequest(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return false;
  if (/\b(teach|tutorial|walk\s*me\s*through|guide\s*me|coach\s*me)\b/i.test(t)) return true;
  if (/\bmake\s+me\s+learn\b/i.test(t)) return true;
  if (/\b(learn|learning)\b/i.test(t) && /\b(how|use|using|basics|start|begin|with\s+me)\b/i.test(t))
    return true;
  // "learn vscode", "learn File Explorer" (short topic-only)
  if (/^\s*(?:please\s+)?learn\b/i.test(t) && t.split(/\s+/).length <= 8) return true;
  if (/\bhow\s+(do\s+i|to|can\s+i|should\s+i)\s+(use|learn|open|start|work\s+with)\b/i.test(t)) return true;
  if (/\bhow\s+(is|does)\s+.+\s+(used|work|works)\b/i.test(t)) return true;
  if (/\bshow\s+me\s+how\b/i.test(t)) return true;
  if (/\b(basics|introduction|intro)\s+(of|to|for)\b/i.test(t)) return true;
  return false;
}

/** True when the user also wants the app opened for a hands-on walkthrough. */
export function teachWantsOpenApp(text: string): boolean {
  return /\b(open|launch|start|show\s+me\s+in|hands[- ]?on)\b/i.test(text || "");
}

export function extractTeachTopic(text: string): string {
  const t = (text || "").trim();
  // Prefer well-known apps before generic strip
  if (/\b(vs\s*code|vscode|visual\s*studio\s*code|code\s*editor)\b/i.test(t)) return "vscode";
  if (/\b(visual\s*studio)\b/i.test(t) && !/\bcode\b/i.test(t)) return "visual-studio";
  if (/\b(notepad)\b/i.test(t)) return "notepad";
  if (/\b(file\s*explorer|explorer|windows\s*explorer)\b/i.test(t)) return "explorer";
  if (/\b(calculator|calc)\b/i.test(t)) return "calc";
  if (/\b(chrome|google\s*chrome)\b/i.test(t)) return "chrome";
  if (/\b(edge|microsoft\s*edge)\b/i.test(t)) return "edge";
  if (/\b(windows|desktop|this\s*pc)\b/i.test(t)) return "windows";

  const stripped = t
    .replace(/\b(please|can you|could you|would you|hey|neo)\b/gi, " ")
    .replace(
      /\b(make me learn|teach me|teach|learn|learning|how do i use|how to use|how can i use|how is .+ used|show me how|walk me through|guide me|tutorial|basics of|intro to|introduction to)\b/gi,
      " "
    )
    .replace(/\b(how|it|is|used|use|using|works|work|with|the|a|an|my|to|for|of|in|on)\b/gi, " ")
    .replace(/[?.!,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return stripped || "general";
}

/**
 * Free offline lesson. Returns null only for unknown topics that need cloud/chat.
 */
export function buildLocalLesson(topic: string): string | null {
  const key = (topic || "").toLowerCase().replace(/\s+/g, "");
  if (
    key === "vscode" ||
    key.includes("vscode") ||
    key.includes("visualstudiocode") ||
    key === "code" ||
    key.includes("codeeditor")
  ) {
    return vscodeLesson();
  }
  if (key === "notepad") {
    return (
      "Notepad is Windows' simple text editor. Open it, type freely, then Ctrl+S to save. " +
      "Use File → Open to edit existing files. For coding, Visual Studio Code is a better next step — say “teach me VS Code”."
    );
  }
  if (key === "explorer") {
    return (
      "File Explorer is where your files live. Left sidebar is quick access and drives. " +
      "Double-click folders to open them. Address bar shows the path. " +
      "Say “open volume D” or “open Documents” and I can navigate for you."
    );
  }
  if (key === "windows" || key === "general") {
    return (
      "I can teach desktop apps step by step. Try: “teach me VS Code”, “how do I use File Explorer”, " +
      "or “open Notepad and type hello”. For long explanations, hold the push-to-talk hotkey until you finish speaking, then release."
    );
  }
  return null;
}

/** Resolve catalog/app id for hands-on open during a lesson. */
export function teachAppId(topic: string): string | null {
  const key = (topic || "").toLowerCase();
  if (key.includes("vscode") || key.includes("visual studio code") || key === "code") return "vscode";
  if (key.includes("notepad")) return "notepad";
  if (key.includes("explorer")) return "explorer";
  if (key.includes("calc")) return "calc";
  if (key.includes("chrome")) return "chrome";
  if (key.includes("edge")) return "msedge";
  return null;
}

function vscodeLesson(): string {
  return [
    "Here's how Visual Studio Code (VS Code) is used — a practical starter lesson.",
    "",
    "1) What it is: VS Code is a free code editor. You open a folder as a project, edit files in tabs, run a terminal, and install extensions.",
    "",
    "2) Main areas:",
    "• Left Activity Bar — Explorer (files), Search, Source Control (Git), Run/Debug, Extensions.",
    "• Center — the editor tabs where you write code.",
    "• Bottom — Terminal, Problems, Output (View → Terminal, or Ctrl+`).",
    "• Top — menus and the Command Palette.",
    "",
    "3) Most important shortcut: Ctrl+Shift+P opens the Command Palette. Type what you want (for example “format document” or “open settings”) and press Enter.",
    "",
    "4) Everyday workflow:",
    "• File → Open Folder… to open your project (not just a single file).",
    "• Click files in Explorer to edit them. Ctrl+S saves.",
    "• Ctrl+P quick-opens a file by name.",
    "• Ctrl+` toggles the integrated terminal to run npm, git, or python.",
    "• Ctrl+B toggles the sidebar if you need more editor space.",
    "",
    "5) Extensions: click the Extensions icon (or Ctrl+Shift+X), search (Python, ESLint, Prettier), install, then reload if asked.",
    "",
    "6) Editing tips: Alt+Up/Down moves a line; Ctrl+/ toggles comments; multi-cursor with Alt+Click.",
    "",
    "7) With me (Neo): say “open VS Code”, “click Extensions”, or “type this in the terminal” and I can drive the UI step by step. Circle a button while holding CapsLock and I'll explain what it is.",
    "",
    "Next steps you can say: “open VS Code”, “show me the Explorer”, or “open VS Code and type hello in a new file”.",
  ].join("\n");
}
