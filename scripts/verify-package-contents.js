const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const asar = require("@electron/asar");

const root = path.resolve("out/Neo-win32-x64");
const archive = path.join(root, "resources/app.asar");
assert.ok(fs.existsSync(archive), "packaged app.asar is missing");
assert.ok(fs.statSync(archive).size < 5_000_000, `app.asar is unexpectedly large: ${fs.statSync(archive).size}`);

const rawEntries = asar.listPackage(archive);
const entries = rawEntries.map(entry => entry.replaceAll("\\", "/"));
const required = [
  "/dist/main/index.js", "/dist/preload/index.js", "/src/renderer/chat/index.html",
  "/src/renderer/settings/index.html", "/src/renderer/overlay/index.html",
  "/src/renderer/companion-cursor/index.html", "/assets/neo-mark.svg", "/assets/icon.ico",
];
for (const entry of required) assert.ok(entries.includes(entry), `packaged file missing: ${entry}`);

const forbidden = [
  /^\/\.env(?:\.|$)/, /^\/\.venv-local(?:\/|$)/, /^\/(?:docs|scripts|artifacts|native)(?:\/|$)/,
  /\.(?:ts|map|log)$/i, /^\/node_modules\/\.package-lock\.json$/,
];
for (const entry of entries) for (const pattern of forbidden) assert.doesNotMatch(entry, pattern, `forbidden packaged entry: ${entry}`);

for (const relative of [
  "resources/net8.0/Neo.WinCore.exe", "resources/worker/neo_stt_worker.py",
  "resources/silero-worker/neo_vad_worker.py", "resources/kokoro-worker/neo_kokoro_worker.py",
]) assert.ok(fs.existsSync(path.join(root, relative)), `external runtime resource missing: ${relative}`);

const identity = new RegExp(Buffer.from("aGV5WyAtXT9jbGlja3l8dGVrcmFtfGNsaWNreVsgLV0/d2luZG93c3xjbGlja3l3aW58ZmFyemFhXC9jbGlja3l8XGJjbGlja3lcYg==", "base64").toString("utf8"), "i");
for (const rawEntry of rawEntries.filter(entry => /\.(?:js|json|html|svg|txt)$/i.test(entry))) {
  const entry = rawEntry.replaceAll("\\", "/");
  const text = asar.extractFile(archive, rawEntry.slice(1)).toString("utf8");
  assert.doesNotMatch(text, identity, `legacy identity found in packaged ${entry}`);
}

console.log(`PASS package contents: lean ASAR=${fs.statSync(archive).size} bytes, Neo mark/renderers present, helper/workers external, dev/runtime/secrets/legacy identity absent`);
