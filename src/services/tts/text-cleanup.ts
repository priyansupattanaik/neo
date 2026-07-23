/** Convert a visible Neo answer into natural speech without tool syntax. */
export function cleanSpeechText(answer: string, maxCharacters = 420): string {
  const lines = String(answer || "")
    .replace(/\[POINT:[^\]]+\]/gi, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .split(/\r?\n/)
    .filter((line) => !/^\s*[✓✗]/u.test(line) && !looksLikeJson(line));
  let t = lines
    .join(" ")
    .replace(/https?:\/\/[^\s)\]}]+/gi, (value) => spokenUrl(value))
    .replace(/\be\.g\./gi, "for example")
    .replace(/\bi\.e\./gi, "that is")
    .replace(/[*_#>`~]+/g, " ")
    // Spoken-friendly punctuation / symbols
    .replace(/[–—]/g, ", ")
    .replace(/\s*\/\s*/g, " or ")
    .replace(/\b(?:OK|Ok)\b/g, "okay")
    .replace(/\s+/g, " ")
    .trim();

  // Prefer ending on a sentence boundary for Cartesia
  if (t.length > maxCharacters) {
    const cut = t.slice(0, maxCharacters);
    const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    t = (lastStop > 80 ? cut.slice(0, lastStop + 1) : cut).trim();
  }
  return t;
}

function looksLikeJson(line: string): boolean {
  const value = line.trim();
  return (value.startsWith("{") && value.endsWith("}")) || (value.startsWith("[") && value.endsWith("]"));
}

function spokenUrl(value: string): string {
  try {
    const url = new URL(value);
    return `link to ${url.hostname.replace(/^www\./i, "").replace(/\./g, " dot ")}`;
  } catch {
    return "link";
  }
}
