const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const owned = [
  "package.json", "package-lock.json", "LICENSE", "NOTICE", "README.md", "CLAUDE.md",
  "PROJECT-OVERVIEW.md", "PLAN-processing-status.md", "SECURITY.md", "TODO.md",
  "forge.config.ts", "src", "native", "scripts", "docs",
];
const excluded = new Set(["node_modules", "dist", "out", "artifacts", ".git"]);
const legacy = new RegExp(Buffer.from("aGV5WyAtXT9jbGlja3l8dGVrcmFtfGNsaWNreVsgLV0/d2luZG93c3xjbGlja3l3aW58ZmFyemFhXC9jbGlja3l8XGJjbGlja3lcYg==", "base64").toString("utf8"), "i");
const findings = [];

function scan(candidate) {
  const stat = fs.statSync(candidate);
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(candidate)) if (!excluded.has(name)) scan(path.join(candidate, name));
    return;
  }
  if (stat.size > 2_000_000 || /\.(?:png|ico|jpg|jpeg|wav|exe|dll|pdb|db)$/i.test(candidate)) return;
  if (legacy.test(fs.readFileSync(candidate, "utf8"))) findings.push(path.relative(root, candidate));
}

for (const entry of owned) {
  const candidate = path.join(root, entry);
  if (fs.existsSync(candidate)) scan(candidate);
}
assert.deepEqual(findings, [], `Legacy product identity remains in: ${findings.join(", ")}`);

const mark = fs.readFileSync(path.join(root, "assets", "neo-mark.svg"), "utf8");
assert.match(mark, /#2563EB/i);
assert.match(mark, /#60B5FF/i);
assert.match(mark, /neo-glow/);
for (const file of ["src/renderer/companion-cursor/index.html", "src/renderer/overlay/index.html", "src/renderer/chat/index.html", "src/renderer/settings/index.html"]) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  assert.match(source, /neo-(?:blue|accent|glow|mark)/, `${file} does not use the Neo mark`);
}
const userFacingFiles = ["src/main/companion.ts", "src/agents/crew.ts", "src/agents/react.ts", "src/renderer/chat/index.html", "src/renderer/overlay/index.html", "src/renderer/settings/index.html"];
const internalTerms = /ReAct agent|Intent agent|Planner agent|Crew agent|Capture agent|Perceive agent|Act agent|Speak agent|tool loop|recovery agent/i;
for (const file of userFacingFiles) assert.doesNotMatch(fs.readFileSync(path.join(root, file), "utf8"), internalTerms, `${file} exposes internal agent terminology`);console.log("PASS Neo branding: supplied two-layer cursor palette/glow is present on cursor, overlay, and chat; legacy product strings are absent from owned text");
