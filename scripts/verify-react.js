/**
 * Offline verify: planner → ReAct tool conversion (no OS actions).
 * Run: node scripts/verify-react.js
 */
const path = require("path");
const fs = require("fs");
const os = require("os");
const root = path.join(__dirname, "..");

// Electron fails outside app — load only pure planner pieces via dist after tsc
const { planTaskHeuristic, isMultiStepCommand, resolveFolderRequest } = require(path.join(
  root,
  "dist/agents/planner.js"
));
const { planStepsToTools } = require(path.join(root, "dist/agents/react.js"));
const { neoConfig } = require(path.join(root, "dist/config/neo-config.js"));

let failed = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    failed++;
  } else {
    console.log("OK  ", msg);
  }
}

const samples = [
  {
    q: "Open the new Volume D disk and there is a folder called Migration open that.",
    expectClarification: /Migration/i,
  },
  {
    q: "open volume D",
    expectTools: ["open_path"],
    expectPath: /D:\\/i,
  },
  {
    q: "Open File Explorer and move to local disk",
    expectTools: ["open_app", "open_path"],
  },
  {
    q: "open notepad",
    expectTools: ["open_app"],
  },
  {
    q: "open chrome and search for cats",
    multi: true,
  },
  {
    q: "open notepad and type hello",
    multi: true,
    expectTools: ["open_app", "type_text"],
  },
  {
    q: "Open Notepad and type hello world then press enter",
    multi: true,
    expectTools: ["open_app", "type_text"],
  },
  {
    q: "open calculator and click 5 and click + and click 3",
    multi: true,
    expectTools: ["open_app", "click_uia"],
    minTools: 4,
  },
];

console.log("buildId=", neoConfig().buildId);
console.log("react=", JSON.stringify(neoConfig().react));
assert(neoConfig().buildId.includes("react") || neoConfig().react.enabled, "react config present");

for (const s of samples) {
  console.log("\n---", s.q);
  const plan = planTaskHeuristic(s.q);
  console.log("  plan reason:", plan.reason);
  console.log(
    "  steps:",
    plan.steps.map((x) => `${x.op}:${x.label}${x.arg ? "[" + x.arg + "]" : ""}`).join(" | ")
  );
  const tools = planStepsToTools(plan.steps);
  console.log(
    "  tools:",
    tools.map((t) => `${t.tool}${t.args?.path ? "[" + t.args.path + "]" : t.args?.app ? "[" + t.args.app + "]" : ""}`).join(" → ")
  );

  assert(plan.useExecutor || plan.steps.length > 0 || !!plan.clarification, `has plan or clarification for: ${s.q}`);
  if (s.expectClarification) assert(s.expectClarification.test(plan.clarification || ""), `clarifies safely: ${plan.clarification || "(none)"}`);
  if (s.expectTools) {
    for (const et of s.expectTools) {
      assert(
        tools.some((t) => t.tool === et),
        `expects tool ${et}`
      );
    }
  }
  if (s.expectPath) {
    const pathArg = tools.find((t) => t.tool === "open_path")?.args?.path || "";
    assert(s.expectPath.test(String(pathArg)), `path ${pathArg} matches ${s.expectPath}`);
  }
  if (s.multi) {
    assert(
      isMultiStepCommand(s.q) || plan.multi || plan.useExecutor,
      "multi-step detected"
    );
  }
  if (s.minTools) {
    assert(tools.length >= s.minTools, `expects at least ${s.minTools} tools (got ${tools.length})`);
  }
}

// Runtime invariants: soft-verify / unchanged-state must not define overall failure alone
const runtimeSrc = fs.readFileSync(path.join(root, "src/agents/agency/runtime.ts"), "utf8");
assert(
  runtimeSrc.includes("Never drop remaining planned tools") ||
    runtimeSrc.includes("queue.length === 0"),
  "agency runtime preserves remaining planned steps on unchanged UI"
);
assert(
  runtimeSrc.includes("softFail") || runtimeSrc.includes("verify soft-fail"),
  "agency runtime distinguishes soft verify fails"
);

// Teach/learn must not go through find/UIA; VS Code lesson is local
const { classifyIntent } = require(path.join(root, "dist/agents/intent.js"));
const {
  isTeachRequest,
  extractTeachTopic,
  buildLocalLesson,
} = require(path.join(root, "dist/agents/teach.js"));
const { resolveApp } = require(path.join(root, "dist/agents/catalog.js"));
for (const q of [
  "make me learn vs code how it is used",
  "teach me how to use visual studio code",
  "how do i use vs code",
  "show me how vscode works",
]) {
  assert(isTeachRequest(q), `teach detect: ${q}`);
  assert(classifyIntent(q).intent === "chat", `teach intent chat: ${q}`);
  assert(classifyIntent(q).reason.includes("teach") || classifyIntent(q).reason.includes("learn") || classifyIntent(q).reason.includes("show-me"), `teach reason: ${q}`);
}
assert(extractTeachTopic("teach me VS Code") === "vscode", "vscode topic");
assert(/Command Palette|Ctrl\+Shift\+P/i.test(buildLocalLesson("vscode") || ""), "vscode lesson content");
assert(!!resolveApp("vscode") || !!resolveApp("vs code") || !!resolveApp("code"), "vscode in app catalog");

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "neo-folder-resolution-"));
try {
  for (const name of ["Exact Folder", "My Creations", "Report", "Reports"]) fs.mkdirSync(path.join(fixture, name));
  assert(resolveFolderRequest(fixture, "exact folder").status === "exact", "exact folder match is case-insensitive");
  const close = resolveFolderRequest(fixture, "My Creation");
  assert(close.status === "single-close" && close.matches[0] === "My Creations", "single close folder match asks for confirmation");
  assert(resolveFolderRequest(fixture, "Repor").status === "multiple-close", "multiple close folder matches remain ambiguous");
  assert(resolveFolderRequest(fixture, "Absent").status === "not-found", "missing folder is reported");
  const required = planTaskHeuristic("Open Explorer, navigate to Local Disk D, and then open the My Creation folder.");
  assert(/My Creations/i.test(required.clarification || ""), "required D drive command proposes the one close match");
  assert(/D drive.*My Creations folder/i.test(required.resumeCommand || ""), "confirmation resumes with the verified folder command");
} finally { fs.rmSync(fixture, { recursive: true, force: true }); }

console.log("\n============================");
if (failed) {
  console.error(failed + " assertion(s) failed");
  process.exit(1);
}
console.log("All ReAct planning checks passed");
process.exit(0);
