const assert = require("assert");
const { LocalVlmService, sanitizeLocalVlmResponse, requiresTextGrounding } = require("../dist/services/local-vlm");

delete process.env.NEO_LLAMA_SERVER;
delete process.env.NEO_VLM_MODEL;
process.env.NEO_LOCAL_MODELS_MANIFEST = require('path').join(__dirname, 'missing-local-models.json');
const sanitized = sanitizeLocalVlmResponse({
  answer: "target", status: "found", action: "click", reasoning: "model", candidatesConsidered: [], rawText: "raw",
  targets: [{ screen: 0, x: 901, y: 722, label: "Submit", matchReason: "visual", confidence: 0.99 }],
});
assert.strictEqual(requiresTextGrounding("Answer question number 13"), true);
assert.strictEqual(requiresTextGrounding("Describe the desktop"), false);
assert.strictEqual(sanitized.action, "point");
assert.deepStrictEqual({ x: sanitized.targets[0].x, y: sanitized.targets[0].y, confidence: sanitized.targets[0].confidence }, { x: 0, y: 0, confidence: 0 });
const vlm = new LocalVlmService();
assert.strictEqual(vlm.status().reason, "binary_not_configured");
vlm.start().then(status => {
  assert.strictEqual(status.available, false);
  assert.strictEqual(status.running, false);
  console.log("PASS local VLM: explicit not-installed state; no implicit download or coordinate action path");
});
