/**
 * Maturity gate — structural + smoke checks for Neo 100/100 trajectory.
 * Run after `npx tsc`. Exit 1 on any failure.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const dist = path.join(root, "dist");

function mustExist(rel) {
  const p = path.join(root, rel);
  assert.ok(fs.existsSync(p), `missing: ${rel}`);
  return p;
}

function read(rel) {
  return fs.readFileSync(mustExist(rel), "utf8");
}

function linesOf(rel) {
  return read(rel).split(/\r?\n/).length;
}

console.log("— maturity structure —");

// Modular split (companion no longer owns region/speech bodies)
mustExist("src/main/region-explain.ts");
mustExist("src/main/speech.ts");
mustExist("src/main/window-helpers.ts");
mustExist("dist/main/region-explain.js");
mustExist("dist/main/speech.js");
mustExist("dist/main/window-helpers.js");

const companionSrc = read("src/main/companion.ts");
const companionLines = linesOf("src/main/companion.ts");
assert.ok(
  companionLines < 1350,
  `companion.ts still too large (${companionLines} lines; target <1350 after modular split)`
);
mustExist("src/main/vision-refine.ts");
mustExist("dist/main/vision-refine.js");
assert.ok(
  companionSrc.includes("runExplainRegion"),
  "companion must delegate circle-explain to region-explain"
);
assert.ok(
  /from ["']\.\/speech["']/.test(companionSrc),
  "companion must import speech module"
);
assert.ok(
  !/async explainRegion[\s\S]{200,}scanUiAutomation/.test(companionSrc),
  "explainRegion body must not still live inline in companion"
);

// Agency sole multi-step path
assert.ok(companionSrc.includes("runAgencyAgent"), "Agency runtime required");
assert.ok(!companionSrc.includes("runReactAgent"), "legacy ReAct entry must be gone");

// Native priority + unique pipe
const native = read("src/main/native-core.ts");
assert.ok(native.includes("priorityFor"), "priority queue required");
assert.ok(native.includes("resolvePipeName"), "PID-scoped pipe required");
assert.ok(native.includes("--pipe"), "native spawn must pass --pipe");
const { resolvePipeName, priorityFor } = require(path.join(dist, "main", "native-core.js"));
assert.equal(priorityFor("get_hotkey_state"), 0);
assert.equal(priorityFor("scan_uia"), 1);
assert.match(resolvePipeName(12345), /neo-wincore-v1-12345/);

// Adaptive buddy
const indexSrc = read("src/main/index.ts");
assert.ok(indexSrc.includes("followIdleMs"), "adaptive buddy idle interval");
const cfg = require(path.join(dist, "config", "neo-config.js"));
const cursor = cfg.neoConfig().cursor;
assert.ok(cursor.followMs > 0 && cursor.followIdleMs >= cursor.followMs);

// TTS: Cartesia only — no chain
const tts = read("src/services/tts/interface.ts");
assert.ok(/CartesiaTTS/.test(tts), "Cartesia TTS required");
assert.ok(!/ChainedTTS|FishAudio|Kokoro|NativeSapi|LocalTTS/.test(tts), "no TTS fallback chain");
const ttsDir = fs.readdirSync(path.join(root, "src", "services", "tts")).sort();
assert.deepEqual(
  ttsDir,
  ["cartesia.ts", "interface.ts", "text-cleanup.ts"],
  `TTS folder must be Cartesia-only, got: ${ttsDir.join(", ")}`
);

// No broken vision model markers in dist sources we care about
const nim = read("src/services/nvidia-nim.ts");
assert.ok(!/llama-4-scout/i.test(nim), "stale llama-4-scout must not remain");

// Circle strip still works via dist
console.log("— nested verifies —");
const nested = [
  "verify-agency.js",
  "verify-circle-strip.js",
  "verify-config.js",
  "verify-context-construction.js",
];
for (const script of nested) {
  const r = spawnSync(process.execPath, [path.join(root, "scripts", script)], {
    cwd: root,
    encoding: "utf8",
  });
  if (r.status !== 0) {
    console.error(r.stdout || "");
    console.error(r.stderr || "");
    throw new Error(`nested verify failed: ${script} (exit ${r.status})`);
  }
  process.stdout.write(r.stdout || "");
}

console.log(
  `PASS maturity gate (companion ${companionLines} lines, unique pipe, adaptive buddy, Agency+Cartesia)`
);
