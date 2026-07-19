const fs = require("node:fs");
const path = require("node:path");
const { LocalPlannerService } = require("../dist/services/local-planner");

delete process.env.NEO_LLAMA_SERVER;
delete process.env.NEO_PLANNER_MODEL;
delete process.env.NEO_LOCAL_MODELS_MANIFEST;
process.env.NEO_PLANNER_TIMEOUT_MS = "120000";
process.env.NEO_PLANNER_START_TIMEOUT_MS = "120000";

const cases = [
  ["Open Downloads", "Desktop with taskbar", "open_path"],
  ["Click the Save button", "Button name=Save controlType=Button", "click_uia"],
  ["Type hello into the Name field", "Edit name=Name controlType=Edit", "type_text"],
  ["Wait for the dialog", "Window name=Loading", "wait"],
  ["Observe the current screen", "Unknown application window", "observe"],
];

(async () => {
  const planner = new LocalPlannerService();
  const beforeStart = performance.now();
  const status = await planner.start();
  const loadMs = performance.now() - beforeStart;
  if (!status.available || !status.running) throw new Error(JSON.stringify(status));
  const samples = [];
  try {
    for (const [goal, observation, expectedTool] of cases) {
      const before = performance.now();
      const result = await planner.plan({ goal, observation, historyLines: [] });
      samples.push({ goal, expectedTool, elapsedMs: performance.now() - before, result, valid: Boolean(result?.tool && result?.label) });
    }
  } finally { await planner.stop(); }
  const sorted = samples.map(x => x.elapsedMs).sort((a, b) => a - b);
  const report = { backend: "llama.cpp CPU", model: "Qwen3-4B Q4_K_M", loadMs, runs: samples.length, medianMs: sorted[Math.floor(sorted.length / 2)], worstMs: sorted.at(-1), schemaValidityRate: samples.filter(x => x.valid).length / samples.length, exactToolRate: samples.filter(x => x.result?.tool === x.expectedTool).length / samples.length, samples };
  fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
  fs.writeFileSync(path.resolve("artifacts/local-planner-benchmark.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
