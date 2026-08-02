/**
 * Fail-safe dev launcher (Windows):
 * 1) compile TypeScript
 * 2) optional Neo.WinCore rebuild
 * 3) verify dist markers
 * 4) start Electron binary directly (skip Forge system-check hang)
 */
const { spawnSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
process.chdir(root);

// Immediate feedback — never look hung on first line
console.log("");
console.log("[run-dev] Neo dev launcher starting…");
console.log("[run-dev] cwd =", root);

function fail(msg) {
  console.error("\n[run-dev] FATAL:", msg);
  process.exit(1);
}

function mustContain(src, fileLabel, needles) {
  for (const n of needles) {
    if (!src.includes(n)) {
      fail(`${fileLabel} missing marker "${n}" — wrong or incomplete build`);
    }
  }
}

function resolveLocal(modulePath) {
  try {
    return require.resolve(modulePath, { paths: [root] });
  } catch {
    fail(`cannot resolve ${modulePath} — run: npm install`);
  }
}

// --- 1) TypeScript ---
console.log("[run-dev] Compiling TypeScript…");
const tscPath = resolveLocal("typescript/bin/tsc");
const tsc = spawnSync(process.execPath, [tscPath, "-p", root], {
  cwd: root,
  stdio: "inherit",
  env: process.env,
  shell: false,
});
if (tsc.error) fail(`tsc spawn failed: ${tsc.error.message}`);
if (tsc.status !== 0) fail("tsc failed — fix TypeScript errors first");
console.log("[run-dev] tsc OK");

// --- 2) Native helper if missing/stale ---
const nativeExe = path.join(
  root,
  "native",
  "Neo.WinCore",
  "bin",
  "Debug",
  "net8.0",
  "Neo.WinCore.exe"
);
const nativeProj = path.join(
  root,
  "native",
  "Neo.WinCore",
  "Neo.WinCore.csproj"
);
const nativeSrc = [
  path.join(root, "native", "Neo.WinCore", "Program.cs"),
  path.join(root, "native", "Neo.WinCore", "Protocol.cs"),
];
function needsNativeBuild() {
  if (!fs.existsSync(nativeExe)) return true;
  const exeM = fs.statSync(nativeExe).mtimeMs;
  return nativeSrc.some(
    (f) => fs.existsSync(f) && fs.statSync(f).mtimeMs > exeM
  );
}
if (needsNativeBuild()) {
  console.log("[run-dev] Building Neo.WinCore (Debug)…");
  const nativeBuild = spawnSync(
    "dotnet",
    ["build", nativeProj, "-c", "Debug", "--nologo"],
    { cwd: root, stdio: "inherit", env: process.env, shell: true }
  );
  if (nativeBuild.error) {
    fail(`native build failed: ${nativeBuild.error.message}`);
  }
  if (nativeBuild.status !== 0 || !fs.existsSync(nativeExe)) {
    fail("native build failed — install .NET 8 SDK and retry");
  }
  console.log("[run-dev] native OK");
} else {
  console.log("[run-dev] native helper up to date");
}

// --- 3) Dist markers ---
const files = {
  index: path.join(root, "dist", "main", "index.js"),
  companion: path.join(root, "dist", "main", "companion.js"),
  input: path.join(root, "dist", "main", "input-control.js"),
  win32: path.join(root, "dist", "main", "win32.js"),
  circle: path.join(root, "dist", "main", "circle-explain.js"),
  config: path.join(root, "dist", "config", "neo-config.js"),
  crew: path.join(root, "dist", "agents", "crew.js"),
};

for (const [k, f] of Object.entries(files)) {
  if (!fs.existsSync(f)) fail(`missing after tsc: ${path.relative(root, f)} (${k})`);
}

const src = Object.fromEntries(
  Object.entries(files).map(([k, f]) => [k, fs.readFileSync(f, "utf8")])
);

mustContain(src.index, "dist/main/index.js", [
  "clampBuddyPos",
  "startCursorBuddy",
  "followIdleMs",
  "CircleExplainService",
]);
mustContain(src.companion, "dist/main/companion.js", [
  "explainRegion",
  "runExplainRegion",
  "runAgencyAgent",
  "formatAgencyAnswer",
  'require("./speech")',
]);
mustContain(src.input, "dist/main/input-control.js", [
  "smoothMoveMouse",
  "movePathPhysical",
  "dipToScreenPoint",
]);
mustContain(src.win32, "dist/main/win32.js", [
  "NeoWin32",
  "SetCursorPos",
  "MovePath",
]);
mustContain(src.circle, "dist/main/circle-explain.js", [
  "CircleExplainService",
  "overlay:trail",
  "keyMonitor",
]);
mustContain(src.config, "dist/config/neo-config.js", [
  "neo-v27-forward-mark",
  "circleExplain",
  "NEO_BUDDY_OFFSET_X",
  "NEO_CURSOR_FOLLOW_IDLE_MS",
  "requireSolo",
  "NEO_REACT",
]);
mustContain(src.crew, "dist/agents/crew.js", ["logCrewAgent", "stageLabel"]);

const agencyRuntimeJs = path.join(
  root,
  "dist",
  "agents",
  "agency",
  "runtime.js"
);
if (!fs.existsSync(agencyRuntimeJs)) fail("missing agency/runtime.js");
mustContain(fs.readFileSync(agencyRuntimeJs, "utf8"), "agency/runtime.js", [
  "runAgencyAgent",
  "formatAgencyAnswer",
  "planStepsToTools",
]);

const cartesiaJs = path.join(root, "dist", "services", "tts", "cartesia.js");
if (!fs.existsSync(cartesiaJs)) fail("missing services/tts/cartesia.js");
mustContain(fs.readFileSync(cartesiaJs, "utf8"), "cartesia.js", [
  "CartesiaTTS",
  "api.cartesia.ai",
]);
const ttsInterfaceJs = path.join(
  root,
  "dist",
  "services",
  "tts",
  "interface.js"
);
mustContain(fs.readFileSync(ttsInterfaceJs, "utf8"), "tts/interface.js", [
  "CartesiaTTS",
  "createTTSProvider",
]);
if (fs.readFileSync(ttsInterfaceJs, "utf8").includes("ChainedTTS")) {
  fail("TTS interface still has ChainedTTS fallback architecture");
}
if (fs.existsSync(path.join(root, "dist", "services", "tts", "fish-audio.js"))) {
  fail("fish-audio.js must be deleted — Cartesia only");
}

const nativeCoreJs = path.join(root, "dist", "main", "native-core.js");
if (!fs.existsSync(nativeCoreJs)) fail("missing native-core.js");
mustContain(fs.readFileSync(nativeCoreJs, "utf8"), "native-core.js", [
  "NativeCoreClient",
  "priorityFor",
  "resolvePipeName",
  "--pipe",
]);

console.log("[run-dev] DIST CHECK OK");

// --- 4) Start Electron (direct — not Forge, avoids "Checking your system" stall)
let electronBin;
try {
  electronBin = require("electron");
} catch {
  fail("electron package missing — run: npm install");
}
if (typeof electronBin !== "string" || !electronBin) {
  fail("electron binary path not resolved");
}

console.log("[run-dev] Launching Electron…");
console.log("[run-dev]   binary:", electronBin);
console.log("[run-dev]   main:  ", path.join(root, "dist", "main", "index.js"));
console.log(
  "[run-dev] Tip: if the window never appears, kill other Neo/Electron instances"
);
console.log("");

const child = spawn(electronBin, ["."], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
  },
  windowsHide: false,
});

child.on("error", (err) => fail(`Electron failed to start: ${err.message}`));
child.on("exit", (code, signal) => {
  if (signal) {
    console.log(`[run-dev] Electron killed (${signal})`);
    process.exit(1);
  }
  process.exit(code ?? 0);
});
