const assert = require("node:assert/strict");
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

(async () => {
  const image = fs.readFileSync(path.resolve("artifacts/question-13.jpg")).toString("base64");
  const vlm = new LocalVlmService();
  try {
    const result = await vlm.query({
      transcript: "Answer this particular question, question number 13. Explain briefly.", intent: "describe",
      screenshots: [{ data: image, imageDimensions: { width: 1200, height: 700 }, displayId: 1 }],
      cursorOnScreens: [], conversationHistory: [], entityMemory: [], uiaCatalog: "(none)", uiaCount: 0,
    });
    assert.equal(result, null, "direct visual quiz solving must abstain so OCR/text reasoning handles it");
    console.log("PASS local visual question safety: direct VLM abstained; OCR/text reasoner is required");
  } finally { await vlm.stop(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
