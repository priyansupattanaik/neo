const fs = require("node:fs");
const path = require("node:path");
const { LocalVlmService } = require("../dist/services/local-vlm");

delete process.env.NEO_LLAMA_SERVER;
delete process.env.NEO_VLM_MODEL;
delete process.env.NEO_VLM_MMPROJ;
delete process.env.NEO_LOCAL_MODELS_MANIFEST;
process.env.NEO_VLM_TIMEOUT_MS = "180000";
process.env.NEO_VLM_START_TIMEOUT_MS = "180000";
process.env.NEO_VLM_MAX_TOKENS = "220";
const imagePath = process.argv[2] || path.resolve("artifacts/verification-ui-vlm.jpg");
const runs = Number(process.argv[3] || 3);
if (!fs.existsSync(imagePath) || !Number.isInteger(runs) || runs < 3) throw new Error("JPEG fixture and at least three runs are required");

(async () => {
  const vlm = new LocalVlmService();
  const beforeStart = performance.now();
  const status = await vlm.start();
  const loadMs = performance.now() - beforeStart;
  if (!status.available || !status.running) throw new Error(JSON.stringify(status));
  const screenshot = { data: fs.readFileSync(imagePath).toString("base64"), imageDimensions: { width: 1100, height: 850 }, displayId: 1 };
  const samples = [];
  try {
    for (let i = 0; i < runs; i++) {
      const before = performance.now();
      const result = await vlm.query({ transcript: "Describe this Neo verification settings screen briefly.", intent: "describe", screenshots: [screenshot], cursorOnScreens: [], conversationHistory: [], entityMemory: [], uiaCatalog: "(none)", uiaCount: 0 });
      samples.push({ elapsedMs: performance.now() - before, status: result?.status, action: result?.action, answer: result?.answer, coordinateNeutral: !result?.targets?.some(target => target.x || target.y || target.confidence), valid: Boolean(result?.answer) });
    }
  } finally { await vlm.stop(); }
  const sorted = samples.map(x => x.elapsedMs).sort((a, b) => a - b);
  const report = { backend: "llama.cpp CPU on-demand", model: "Gemma-3-4B-it Q4_K_M + F16 mmproj (Qwen3-VL blocked by stock llama.cpp)", loadMs, runs, medianMs: sorted[Math.floor(sorted.length / 2)], worstMs: sorted.at(-1), proposalValidityRate: samples.filter(x => x.valid).length / runs, coordinateNeutralRate: samples.filter(x => x.coordinateNeutral).length / runs, samples };
  fs.writeFileSync(path.resolve("artifacts/local-vlm-benchmark.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
