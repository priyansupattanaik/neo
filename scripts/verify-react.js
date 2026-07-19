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
}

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
