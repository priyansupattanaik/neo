const assert = require("assert");
const fs = require("fs");
const path = require("path");

const { classifyIntent } = require("../dist/agents/intent.js");
const { planTaskHeuristic } = require("../dist/agents/planner.js");

const root = path.join(__dirname, "..");
const loops = Math.max(1, Number(process.env.NEO_VERIFY_LOOPS) || 25);
const screenQuestions = [
  "Answer this particular question, question number 13.",
  "Explain this question, number 13",
  "Solve question 7 on my screen",
  "Work out this aptitude problem, question #4",
  "Read and answer the quiz question visible here",
];
const directActions = [
  "Click North",
  "Select the South option",
  "Press Submit",
  "Close the calculator window",
];
const workflows = [
  "Open Notepad, then type hello",
  "Open Edge and then search for cats",
  "Open File Explorer, then go to C drive",
];

let assertions = 0;
for (let pass = 1; pass <= loops; pass++) {
  for (const query of screenQuestions) {
    const intent = classifyIntent(query);
    const plan = planTaskHeuristic(query);
    assert.strictEqual(intent.intent, "chat", query);
    assert.strictEqual(intent.wantsClick, false, query);
    assert.strictEqual(plan.useExecutor, false, query);
    assert.strictEqual(plan.multi, false, query);
    assertions += 4;
  }
  for (const query of directActions) {
    const intent = classifyIntent(query);
    const plan = planTaskHeuristic(query);
    assert.strictEqual(intent.intent, "click", query);
    assert.strictEqual(intent.wantsClick, true, query);
    assert.strictEqual(plan.useExecutor, false, query);
    assertions += 3;
  }
  for (const query of workflows) {
    const intent = classifyIntent(query);
    const plan = planTaskHeuristic(query);
    assert.strictEqual(intent.intent, "task", query);
    assert.strictEqual(plan.useExecutor, true, query);
    assertions += 2;
  }
  assert.strictEqual(classifyIntent("What is showing on my screen?").intent, "describe");
  assert.strictEqual(planTaskHeuristic("Tell me a joke, please").useExecutor, false);
  assertions += 2;
}

const nim = fs.readFileSync(path.join(root, "src/services/nvidia-nim.ts"), "utf8");
const circle = fs.readFileSync(path.join(root, "src/main/circle-explain.ts"), "utf8");
const buddy = fs.readFileSync(path.join(root, "src/renderer/companion-cursor/index.html"), "utf8");
const overlay = fs.readFileSync(path.join(root, "src/renderer/overlay/index.html"), "utf8");
const chat = fs.readFileSync(path.join(root, "src/renderer/chat/index.html"), "utf8");
const companion = fs.readFileSync(path.join(root, "src/main/companion.ts"), "utf8");

assert.ok(nim.includes("Your name is Neo"));
assert.ok(nim.includes("Cartesia") || nim.includes("NEO_COMPANION_PERSONA") || nim.includes("first person"));
assert.ok(nim.includes("Never invent UI") || nim.includes("anti-hallucination") || nim.includes("Never invent"));
assert.ok(circle.includes("Math.min(112"));
assert.ok(buddy.includes('filter id="neoGlow"'));
assert.ok(buddy.includes("neoBreathe"));
assert.ok(overlay.includes("overlayBreathe"));
assert.ok(buddy.includes('id="neo-accent"') && buddy.includes('fill="url(#neo-blue)"'));
assert.ok(chat.includes("NEO VOICE") || chat.includes("CARTESIA") || chat.includes("Cartesia"));
assert.ok(!chat.includes("ttsLabel.textContent = 'KATIE'"));
assert.ok(!chat.includes("onTTSPlay"), "dead Fish HTML5 TTS path must be gone");
assert.ok(companion.includes("I'm Neo — your desktop companion") || companion.includes("I'm Neo — your personal screen companion"));
assertions += 12;

console.log(`PASS interaction loop: ${loops} passes, ${assertions} assertions`);
