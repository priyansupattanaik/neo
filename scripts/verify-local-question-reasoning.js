const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { LocalPlannerService } = require("../dist/services/local-planner");

delete process.env.NEO_LLAMA_SERVER;
delete process.env.NEO_PLANNER_MODEL;
delete process.env.NEO_LOCAL_MODELS_MANIFEST;
process.env.NEO_PLANNER_TIMEOUT_MS = "120000";
process.env.NEO_PLANNER_START_TIMEOUT_MS = "120000";
const text = "Question 13. A man is facing North. He turns right, then turns right again. Which direction is he facing now? A. North B. South C. East D. West";

(async () => {
  const planner = new LocalPlannerService();
  const status = planner.status();
  if (!status.available) {
    console.log(`SKIP local question reasoning: ${status.reason || "model_not_installed"}`);
    return;
  }
  const samples = [];
  try {
    for (let i = 0; i < 3; i++) {
      const before = performance.now();
      const answer = await planner.answerText(text);
      samples.push({ elapsedMs: performance.now() - before, answer });
      assert.match(answer || "", /south/i);
    }
  } finally { await planner.stop(); }
  const times = samples.map(x => x.elapsedMs).sort((a, b) => a - b);
  const report = { runs: 3, medianMs: times[1], worstMs: times[2], correctRate: 1, samples };
  fs.writeFileSync(path.resolve("artifacts/local-question-reasoning.json"), JSON.stringify(report, null, 2));
  console.log(`PASS local question reasoning: 3/3 South; median=${report.medianMs.toFixed(1)}ms worst=${report.worstMs.toFixed(1)}ms`);
})().catch(error => { console.error(error); process.exitCode = 1; });
