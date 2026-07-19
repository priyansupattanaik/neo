const assert = require("assert");
const { LocalPlannerService } = require("../dist/services/local-planner");

delete process.env.NEO_LLAMA_SERVER;
delete process.env.NEO_PLANNER_MODEL;
process.env.NEO_LOCAL_MODELS_MANIFEST = require('path').join(__dirname, 'missing-local-models.json');
const planner = new LocalPlannerService();
assert.deepStrictEqual(planner.status().reason, "binary_not_configured");
planner.start().then(status => {
  assert.strictEqual(status.available, false);
  assert.strictEqual(status.running, false);
  console.log("PASS local planner: explicit not-installed state, no implicit download or cloud fallback");
});
