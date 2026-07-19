/** Convert a visible Neo answer into concise speech without leaking tool syntax. */
export function cleanSpeechText(answer: string, maxCharacters = 500): string {
  const lines = String(answer || "")
    .replace(/\[POINT:[^\]]+\]/gi, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .split(/\r?\n/)
    .filter(line => !/^\s*[✓✗]/u.test(line) && !looksLikeJson(line));
  return lines
    .join(" ")
    .replace(/https?:\/\/[^\s)\]}]+/gi, value => spokenUrl(value))
    .replace(/\be\.g\./gi, "for example")
    .replace(/\bi\.e\./gi, "that is")
    .replace(/[*_#>`~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, Math.max(0, maxCharacters));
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
