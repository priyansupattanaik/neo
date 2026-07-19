/**
 * Offline tests for intent router + grounded status/action parsing.
 */
const assert = require("assert");
const path = require("path");

// Compile path
const { classifyIntent } = require("../dist/agents/intent.js");
const { parseGroundedResponse } = require("../dist/services/nvidia-nim.js");

let passed = 0;
function ok(name, cond) {
  if (!cond) {
    console.error("FAIL", name);
    process.exit(1);
  }
  console.log("PASS ", name);
  passed++;
}

ok(
  "describe intent",
  classifyIntent("What is showing on my screen?").intent === "describe"
);
ok(
  "click intent close",
  classifyIntent("close the calculator window").intent === "click" &&
    classifyIntent("close the calculator window").wantsClick
);
ok(
  "find intent where",
  classifyIntent("Where is the save button?").intent === "find"
);
ok("chat intent joke", classifyIntent("tell me a joke").intent === "chat");

const describeJson = JSON.stringify({
  reasoning: "User asked what is on screen",
  status: "describe",
  action: "none",
  answer: "Chrome and Calculator are open.",
  candidates_considered: ["Chrome", "Calculator"],
  targets: [],
});
const d = parseGroundedResponse(describeJson, 1);
ok("parse describe status", d.status === "describe");
ok("parse describe no targets", d.targets.length === 0);
ok("parse describe action none", d.action === "none");

const clickJson = JSON.stringify({
  reasoning: "Close X on Calculator",
  status: "found",
  action: "click",
  answer: "Clicking close on Calculator.",
  candidates_considered: ["Close X"],
  targets: [
    {
      screen: 0,
      x: 100,
      y: 20,
      label: "Close",
      match_reason: "X",
      confidence: 0.9,
    },
  ],
});
const c = parseGroundedResponse(clickJson, 1);
ok("parse click action", c.action === "click");
ok("parse click target", c.targets.length === 1 && c.targets[0].x === 100);

console.log("\n" + passed + " agent checks passed");
console.log("Verification OK");
