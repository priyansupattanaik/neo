/**
 * Fail-safe dev launcher (Windows-safe):
 * 1) compile TypeScript via node + typescript/bin/tsc
 * 2) verify dist markers
 * 3) start electron-forge
 */
const { spawnSync, spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
process.chdir(root);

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
    fail(`cannot resolve ${modulePath} — run npm install`);
  }
}

console.log("============================================================");
console.log("[run-dev] Compiling TypeScript (tsc)...");
console.log("============================================================");

const tscPath = resolveLocal("typescript/bin/tsc");
const tsc = spawnSync(process.execPath, [tscPath, "-p", root], {
  cwd: root,
  stdio: "inherit",
  env: process.env,
});
if (tsc.error) fail(`tsc spawn failed: ${tsc.error.message}`);
if (tsc.status !== 0) fail("tsc failed — fix TypeScript errors first");

const nativeExe = path.join(root, "native", "Neo.WinCore", "bin", "Debug", "net8.0", "Neo.WinCore.exe");
const nativeProj = path.join(root, "native", "Neo.WinCore", "Neo.WinCore.csproj");
const nativeSrc = [
  path.join(root, "native", "Neo.WinCore", "Program.cs"),
  path.join(root, "native", "Neo.WinCore", "Protocol.cs"),
];
function needsNativeBuild() {
  if (!fs.existsSync(nativeExe)) return true;
  const exeM = fs.statSync(nativeExe).mtimeMs;
  return nativeSrc.some((f) => fs.existsSync(f) && fs.statSync(f).mtimeMs > exeM);
}
if (needsNativeBuild()) {
  console.log("[run-dev] Building Neo.WinCore (Debug) — missing or sources newer…");
  const nativeBuild = spawnSync(
    "dotnet",
    ["build", nativeProj, "-c", "Debug", "--nologo"],
    { cwd: root, stdio: "inherit", env: process.env }
  );
  if (nativeBuild.error) fail(`native build failed: ${nativeBuild.error.message}`);
  if (nativeBuild.status !== 0 || !fs.existsSync(nativeExe)) {
    fail("native build failed — install the .NET 8 SDK and retry");
  }
}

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
  "BUILD=${cfg.buildId}",
  "clampBuddyPos",
  "startCursorBuddy",
  "followIdleMs",
  "CircleExplainService",
]);
mustContain(src.companion, "dist/main/companion.js", [
  "explainRegion",
  "runExplainRegion",
  "explainClickWhy",
  "flyPointerTo",
  "planTaskHeuristic",
  // Multi-step desktop path is Agency runtime (ReAct was replaced)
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
mustContain(src.crew, "dist/agents/crew.js", ["logCrewAgent", "CREW_AGENTS", "AgencyRuntime"]);

// Agency multi-step runtime (canonical). react.js is only a compatibility shim.
const agencyRuntimeJs = path.join(root, "dist", "agents", "agency", "runtime.js");
if (!fs.existsSync(agencyRuntimeJs)) fail("missing agency/runtime.js");
mustContain(fs.readFileSync(agencyRuntimeJs, "utf8"), "dist/agents/agency/runtime.js", [
  "runAgencyAgent",
  "formatAgencyAnswer",
  "verifyToolPostcondition",
  "planStepsToTools",
]);
const cartesiaJs = path.join(root, "dist", "services", "tts", "cartesia.js");
if (!fs.existsSync(cartesiaJs)) fail("missing services/tts/cartesia.js");
mustContain(fs.readFileSync(cartesiaJs, "utf8"), "dist/services/tts/cartesia.js", [
  "CartesiaTTS",
  "api.cartesia.ai",
]);
const ttsInterfaceJs = path.join(root, "dist", "services", "tts", "interface.js");
mustContain(fs.readFileSync(ttsInterfaceJs, "utf8"), "dist/services/tts/interface.js", [
  "CartesiaTTS",
  "createTTSProvider",
]);
if (fs.readFileSync(ttsInterfaceJs, "utf8").includes("ChainedTTS")) {
  fail("TTS interface still has ChainedTTS fallback architecture");
}
if (fs.existsSync(path.join(root, "dist", "services", "tts", "fish-audio.js"))) {
  fail("fish-audio.js must be deleted — Cartesia only");
}
const reactJs = path.join(root, "dist", "agents", "react.js");
if (!fs.existsSync(reactJs)) fail("missing react.js (compat shim)");
mustContain(fs.readFileSync(reactJs, "utf8"), "dist/agents/react.js", [
  "runAgencyAgent",
  "planStepsToTools",
]);
const toolsJs = path.join(root, "dist", "agents", "tools.js");
if (!fs.existsSync(toolsJs)) fail("missing tools.js");
mustContain(fs.readFileSync(toolsJs, "utf8"), "dist/agents/tools.js", [
  "executeTool",
  "open_path",
  "click_uia",
]);
const keyMon = path.join(root, "dist", "main", "key-monitor.js");
if (!fs.existsSync(keyMon)) fail("missing key-monitor.js");
mustContain(fs.readFileSync(keyMon, "utf8"), "dist/main/key-monitor.js", [
  "KeyMonitor",
  "get_key_state",
]);
const visionModels = path.join(root, "dist", "services", "vision-models.js");
if (!fs.existsSync(visionModels)) fail("missing vision-models.js");
mustContain(fs.readFileSync(visionModels, "utf8"), "dist/services/vision-models.js", [
  "NIM_VISION_MODELS",
  "GROQ_VISION_MODELS",
  "llama-3.1-nemotron-nano-vl-8b-v1",
  "qwen/qwen3.6-27b",
  "visionFallbackChain",
  "groqVisionFallbackChain",
]);
const nimJs = path.join(root, "dist", "services", "nvidia-nim.js");
mustContain(fs.readFileSync(nimJs, "utf8"), "dist/services/nvidia-nim.js", [
  "resolveBackends",
  "groq.com",
  "NEO_COMPANION_PERSONA",
  "stripModelReasoning",
]);
const settingsJs = path.join(root, "dist", "main", "settings.js");
mustContain(fs.readFileSync(settingsJs, "utf8"), "dist/main/settings.js", [
  "ENV_ONLY_KEYS",
  "loadDotEnvFile",
  "memoryEnabled",
  "cartesiaApiKey",
]);
const nativeCoreJs = path.join(root, "dist", "main", "native-core.js");
if (!fs.existsSync(nativeCoreJs)) fail("missing native-core.js");
mustContain(fs.readFileSync(nativeCoreJs, "utf8"), "dist/main/native-core.js", [
  "NativeCoreClient",
  "get_hotkey_state",
  "priorityFor",
  "resolvePipeName",
  "--pipe",
]);
const regionExplainJs = path.join(root, "dist", "main", "region-explain.js");
if (!fs.existsSync(regionExplainJs)) fail("missing region-explain.js");
mustContain(fs.readFileSync(regionExplainJs, "utf8"), "dist/main/region-explain.js", [
  "runExplainRegion",
  "looksLikeQuestionText",
]);
const speechJs = path.join(root, "dist", "main", "speech.js");
if (!fs.existsSync(speechJs)) fail("missing speech.js");
mustContain(fs.readFileSync(speechJs, "utf8"), "dist/main/speech.js", [
  "finishWithSpeech",
  "createTTSProvider",
]);
const plannerJs = path.join(root, "dist", "agents", "planner.js");
mustContain(fs.readFileSync(plannerJs, "utf8"), "dist/agents/planner.js", [
  "generic multi-step plan",
  "splitIntoClauses",
  "clauseToSteps",
]);
// Planner must NOT hardcode brand-only multi-step paths
if (fs.readFileSync(plannerJs, "utf8").includes("Open msedge → YouTube")) {
  fail("planner still has hardcoded Edge/YouTube path");
}

console.log("============================================================");
mustContain(fs.readFileSync(path.join(root, "dist", "main", "key-monitor.js"), "utf8"), "key-monitor", [
  "isCircleArmed",
  "setVoiceBusy",
  "requireSolo",
]);

console.log("[run-dev] DIST CHECK OK — neo-v27-forward-mark");
console.log("[run-dev] Starting Electron…");
console.log("============================================================");

const forgePath = resolveLocal("@electron-forge/cli/dist/electron-forge.js");
const child = spawn(process.execPath, [forgePath, "start"], {
  cwd: root,
  stdio: "inherit",
  env: process.env,
});

child.on("error", (err) => fail(`failed to start electron-forge: ${err.message}`));
child.on("exit", (code) => process.exit(code ?? 0));
