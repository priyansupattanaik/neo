/**
 * Offline unit checks for NVIDIA grounded pipeline pure helpers.
 * Stubs electron so we can require compiled modules without a display.
 */
const Module = require("module");
const path = require("path");
const assert = require("assert");

const electronStub = {
  app: {
    isReady: () => false,
    getPath: () => path.join(process.env.TEMP || ".", "neo-verify-userdata"),
  },
  desktopCapturer: {},
  nativeImage: {
    createFromBuffer: () => ({
      crop: () => ({ toJPEG: () => Buffer.from("x"), getSize: () => ({ width: 1, height: 1 }) }),
      getSize: () => ({ width: 1, height: 1 }),
      isEmpty: () => false,
      resize: function () { return this; },
      toJPEG: () => Buffer.from("x"),
    }),
  },
  screen: {
    getAllDisplays: () => [],
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  },
  BrowserWindow: { getAllWindows: () => [] },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") return electronStub;
  return origLoad(request, parent, isMain);
};

const root = path.join(__dirname, "..");
const nim = require(path.join(root, "dist", "services", "nvidia-nim.js"));
const screenshot = require(path.join(root, "dist", "main", "screenshot.js"));

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.error(`FAIL  ${name}`);
    console.error("     ", err.message);
    process.exitCode = 1;
  }
}

// --- extractJsonObject ---
check("extractJsonObject: plain object", () => {
  const o = nim.extractJsonObject('{"a":1,"b":"x"}');
  assert.deepStrictEqual(o, { a: 1, b: "x" });
});

check("extractJsonObject: markdown fence", () => {
  const o = nim.extractJsonObject('```json\n{"status":"found","answer":"hi"}\n```');
  assert.strictEqual(o.status, "found");
  assert.strictEqual(o.answer, "hi");
});

check("extractJsonObject: leading prose + trailing junk", () => {
  const o = nim.extractJsonObject('Sure!\n{"status":"chat","answer":"yo","targets":[]}\nThanks');
  assert.strictEqual(o.status, "chat");
  assert.strictEqual(o.answer, "yo");
});

check("extractJsonObject: strips think tags", () => {
  const o = nim.extractJsonObject(
    '<think>internal</think>{"status":"not_found","answer":"nope","targets":[]}'
  );
  assert.strictEqual(o.status, "not_found");
});

check("extractJsonObject: nested braces in strings", () => {
  const o = nim.extractJsonObject('{"answer":"use {curly} braces","status":"chat","targets":[]}');
  assert.strictEqual(o.answer, "use {curly} braces");
});

check("extractJsonObject: empty / invalid → null", () => {
  assert.strictEqual(nim.extractJsonObject(""), null);
  assert.strictEqual(nim.extractJsonObject("no json here"), null);
});

// --- parseGroundedResponse ---
check("parseGroundedResponse: found with valid target", () => {
  const raw = JSON.stringify({
    reasoning: "saw Save",
    status: "found",
    answer: "Save is here",
    candidates_considered: ["Save", "Share"],
    targets: [
      {
        screen: 0,
        x: 100.7,
        y: 200.2,
        label: "Save button",
        match_reason: "icon",
        confidence: 0.9,
      },
    ],
  });
  const g = nim.parseGroundedResponse(raw, 1);
  assert.strictEqual(g.status, "found");
  assert.strictEqual(g.answer, "Save is here");
  assert.strictEqual(g.targets.length, 1);
  assert.strictEqual(g.targets[0].x, 101);
  assert.strictEqual(g.targets[0].y, 200);
  assert.strictEqual(g.targets[0].confidence, 0.9);
  assert.strictEqual(g.targets[0].matchReason, "icon");
  assert.deepStrictEqual(g.candidatesConsidered, ["Save", "Share"]);
});

check("parseGroundedResponse: demotes found with no targets", () => {
  const raw = JSON.stringify({
    status: "found",
    answer: "oops",
    targets: [],
  });
  const g = nim.parseGroundedResponse(raw, 1);
  assert.strictEqual(g.status, "not_found");
  assert.strictEqual(g.targets.length, 0);
});

check("parseGroundedResponse: drops targets on not_found/ambiguous", () => {
  for (const status of ["not_found", "ambiguous"]) {
    const raw = JSON.stringify({
      status,
      answer: "maybe",
      targets: [{ screen: 0, x: 1, y: 2, label: "x", confidence: 0.99 }],
    });
    const g = nim.parseGroundedResponse(raw, 1);
    assert.strictEqual(g.status, status);
    assert.strictEqual(g.targets.length, 0, status);
  }
});

check("parseGroundedResponse: rejects out-of-range screen index", () => {
  const raw = JSON.stringify({
    status: "found",
    answer: "bad screen",
    targets: [{ screen: 5, x: 10, y: 20, label: "x", confidence: 0.9 }],
  });
  const g = nim.parseGroundedResponse(raw, 2);
  assert.strictEqual(g.status, "not_found"); // demoted — no valid targets
  assert.strictEqual(g.targets.length, 0);
});

check("parseGroundedResponse: clamps confidence + default label", () => {
  const raw = JSON.stringify({
    status: "found",
    answer: "a",
    targets: [{ screen: 0, x: 1, y: 2, confidence: 3.5 }],
  });
  const g = nim.parseGroundedResponse(raw, 1);
  assert.strictEqual(g.targets[0].confidence, 1);
  assert.strictEqual(g.targets[0].label, "target");
});

check("parseGroundedResponse: legacy POINT tags", () => {
  const raw =
    "Look here [POINT:120,340:Submit:screen0] and done";
  const g = nim.parseGroundedResponse(raw, 1);
  assert.strictEqual(g.status, "found");
  assert.strictEqual(g.targets.length, 1);
  assert.strictEqual(g.targets[0].x, 120);
  assert.strictEqual(g.targets[0].y, 340);
  assert.strictEqual(g.targets[0].label, "Submit");
  assert.ok(!g.answer.includes("[POINT:"));
});

check("parseGroundedResponse: unstructured → chat", () => {
  const g = nim.parseGroundedResponse("Just a joke about monitors.", 1);
  assert.strictEqual(g.status, "chat");
  assert.strictEqual(g.targets.length, 0);
});

check("parseGroundedResponse: camelCase candidatesConsidered", () => {
  const raw = JSON.stringify({
    status: "found",
    answer: "ok",
    candidatesConsidered: ["A"],
    targets: [{ screen: 0, x: 1, y: 2, label: "A", confidence: 0.8 }],
  });
  const g = nim.parseGroundedResponse(raw, 1);
  assert.deepStrictEqual(g.candidatesConsidered, ["A"]);
});

check("stripPointTags removes POINT and fences", () => {
  const s = nim.stripPointTags(
    "Hi [POINT:1,2:L:screen0] ```json\n{}\n``` bye"
  );
  assert.ok(!s.includes("[POINT:"));
  assert.ok(!s.includes("```"));
  assert.ok(s.includes("Hi"));
  assert.ok(s.includes("bye"));
});

// --- mapCursorToScreens ---
check("mapCursorToScreens: maps into image space", () => {
  const shots = [
    {
      data: "",
      displayIndex: 0,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      imageDimensions: { width: 960, height: 540 },
    },
    {
      data: "",
      displayIndex: 1,
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      imageDimensions: { width: 960, height: 540 },
    },
  ];
  // Cursor center of primary
  let m = screenshot.mapCursorToScreens({ x: 960, y: 540 }, shots);
  assert.strictEqual(m.length, 1);
  assert.strictEqual(m[0].screen, 0);
  assert.strictEqual(m[0].imageX, 480);
  assert.strictEqual(m[0].imageY, 270);
  assert.strictEqual(m[0].displayX, 960);
  assert.strictEqual(m[0].displayY, 540);

  // Cursor on secondary
  m = screenshot.mapCursorToScreens({ x: 1920 + 100, y: 50 }, shots);
  assert.strictEqual(m.length, 1);
  assert.strictEqual(m[0].screen, 1);
  assert.strictEqual(m[0].imageX, Math.round((100 / 1920) * 960));
  assert.strictEqual(m[0].imageY, Math.round((50 / 1080) * 540));
});

check("mapCursorToScreens: empty when cursor off all displays", () => {
  const shots = [
    {
      data: "",
      displayIndex: 0,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      imageDimensions: { width: 50, height: 50 },
    },
  ];
  const m = screenshot.mapCursorToScreens({ x: -10, y: 50 }, shots);
  assert.strictEqual(m.length, 0);
});

check("mapCursorToScreens: clamps to image bounds", () => {
  const shots = [
    {
      data: "",
      displayIndex: 0,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      imageDimensions: { width: 10, height: 10 },
    },
  ];
  // right edge: localX = 99 → almost imageWidth
  const m = screenshot.mapCursorToScreens({ x: 99, y: 99 }, shots);
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].imageX >= 0 && m[0].imageX <= 9);
  assert.ok(m[0].imageY >= 0 && m[0].imageY <= 9);
});

// --- wiring: companion only pulls nvidia ---
check("companion.js requires nvidia-nim only (no AI provider leftovers)", () => {
  const fs = require("fs");
  const src = fs.readFileSync(path.join(root, "dist", "main", "companion.js"), "utf8");
  assert.ok(src.includes('require("../services/nvidia-nim")'));
  assert.ok(!/require\(["'].*claude["']\)/.test(src));
  assert.ok(!/require\(["'].*openai-chat["']\)/.test(src));
  assert.ok(!/require\(["'].*openrouter["']\)/.test(src));
  assert.ok(src.includes("NvidiaNimService"));
  assert.ok(src.includes("mapCursorToScreens"));
  // Vision refine lives in vision-refine.ts (refineAndVerifyTargets), not inline refinePoint
  assert.ok(
    src.includes("refineAndVerifyTargets") || src.includes("refinePoint"),
    "companion wires vision refine"
  );
  assert.ok(
    src.includes("verifyTarget") ||
      src.includes("refineAndVerifyTargets") ||
      src.includes("uiaHit"),
    "companion has target verify/act path"
  );
});

check("settings isConfigured accepts NVIDIA or Groq without exposing keys", () => {
  const fs = require("fs");
  const src = fs.readFileSync(path.join(root, "src", "main", "settings.ts"), "utf8");
  assert.ok(src.includes("nvidiaNimApiKey"));
  assert.ok(src.includes("groqApiKey"));
  assert.ok(!src.includes("anthropicApiKey"));
  assert.ok(!src.includes("claudeModel"));
  assert.ok(!src.includes("openrouterApiKey"));
  assert.match(
    src,
    /isConfigured\(\): boolean \{[\s\S]*?nvidiaNimApiKey[\s\S]*?groqApiKey[\s\S]*?\}/
  );
  assert.ok(src.includes("Never expose raw keys to renderer"));
});

check("agent launcher does not use cmd.exe or shell mode", () => {
  const fs = require("fs");
  const src = fs.readFileSync(path.join(root, "src", "agents", "tools.ts"), "utf8");
  assert.ok(src.includes("spawn(cmd, [...prefixArgs, ...(arg ? [arg] : [])]"));
  assert.ok(!src.includes('execFile("cmd.exe"'));
  assert.ok(!/shell\s*:\s*true/.test(src));
});

check("source AI chat modules deleted", () => {
  const fs = require("fs");
  assert.ok(!fs.existsSync(path.join(root, "src", "services", "claude.ts")));
  assert.ok(!fs.existsSync(path.join(root, "src", "services", "openai-chat.ts")));
  assert.ok(!fs.existsSync(path.join(root, "src", "services", "openrouter-chat.ts")));
  assert.ok(fs.existsSync(path.join(root, "src", "services", "nvidia-nim.ts")));
});

console.log(`\n${passed} checks passed`);
if (process.exitCode) {
  console.error("Verification FAILED");
  process.exit(1);
}
console.log("Verification OK");
